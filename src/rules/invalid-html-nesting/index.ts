import { createFilter, isGenerated } from '../../config.js';
import { indexedFiles, readBlobs, type stagedChanges } from '../../git.js';
import type { FileRule } from '../engine.js';
import { analyze } from './analyze.js';
import { createGraph } from './graph.js';
import { isScript } from './graph/settings.js';

type Changes = ReturnType<typeof stagedChanges>;
const settingsFile = /(?:^|\/)(?:package|[tj]sconfig[^/]*)\.json$/i;

function snapshot(changes: Changes, exclude: string[]) {
  const relevant = createFilter(exclude, path => isScript(path) || settingsFile.test(path));
  const staged = changes.entries.filter(e => relevant(e.path));
  const replaced = changes.previous.filter(e => relevant(e.path));
  if (!staged.length && !replaced.length) return;
  const files = [...indexedFiles(changes.omitted)].filter(e => relevant(e.path));
  const current = new Map<string, string>();
  const load = (entries: typeof files, target: Map<string, string>) => {
    for (const { path, source } of readBlobs(entries, 1024)) {
      if (!isGenerated(source)) target.set(path, source.toString('utf8'));
    }
  };
  load(files, current);
  // Reconstruct the previous snapshot from the old side of Git's raw diff.
  // Both snapshots share unchanged blobs and ignore working tree edits.
  const before = new Map(current);
  for (const { path } of staged) before.delete(path);
  load(replaced, before);
  return { current, before, edited: new Set(staged.map(s => s.path)) };
}

export function checkNesting(
  current: ReadonlyMap<string, string>, before: ReadonlyMap<string, string>, edited: ReadonlySet<string>,
) {
  const now = createGraph(current);
  const checked = new Set<string>();
  const findings: { path: string; message: string }[] = [];
  if (![...current.keys()].some(path => now.isWeb(path))) return { checked, findings };
  const direct = new Set<string>();
  const indirect = new Map<string, { path: string; message: string }>();
  const previous = createGraph(before);
  const changed = now.retargeted(previous);
  for (const path of edited) if (isScript(path)) changed.add(path);
  for (const path of now.callers(changed)) {
    if (!now.isWeb(path)) continue;
    if (edited.has(path)) checked.add(path);
    const issues = analyze(now, path);
    if (!issues.size) continue;
    // Unchanged callers have stable positions. Compare each individual relationship,
    // so fixing an old violation cannot hide a new one elsewhere in the same file.
    const old = !edited.has(path) && previous.isWeb(path) ? analyze(previous, path) : undefined;
    for (const [key, issue] of issues) {
      if (old?.has(key)) continue;
      const finding = { path, message: issue.message };
      if (issue.indirect) indirect.set(issue.relationship, finding);
      else {
        direct.add(issue.relationship);
        findings.push(finding);
      }
    }
  }
  // The same component may be reachable through many pages. Prefer a
  // finding at the actual composition site over the downstream repetitions.
  for (const [id, finding] of indirect) if (!direct.has(id)) findings.push(finding);
  return { checked, findings };
}

export function invalidHtmlNesting(changes: Changes, level: FileRule['level'], exclude: string[]) {
  const inputs = snapshot(changes, exclude);
  if (!inputs) return;
  const { checked, findings } = checkNesting(inputs.current, inputs.before, inputs.edited);
  return {
    checked,
    rule: {
      name: 'invalid-html-nesting', level, findings,
      summary: 'invalid HTML nesting can change the parsed DOM or break interactive controls.',
      guidance: 'Fix the reported element relationships and stage the changes again.',
    },
  };
}
