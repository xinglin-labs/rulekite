import type { Entry } from '../../git.js';
import { parseScript } from '../path-case/scripts.js';
import type { FileRule } from '../engine.js';
import { createAnalyzer } from './analyze.js';
import { createGraph } from './graph.js';
import { isScript } from './graph/settings.js';
import { StagedScripts, type Changes } from './snapshot.js';

export { StagedScripts };

export function checkNesting(
  current: ReadonlyMap<string, string>, before: ReadonlyMap<string, string>, edited: ReadonlySet<string>,
  parse = parseScript,
) {
  const now = createGraph(current, parse);
  const checked = new Set<string>();
  const findings: { path: string; message: string }[] = [];
  if (![...current.keys()].some(path => now.isWeb(path))) return { checked, findings };
  const direct = new Set<string>();
  const indirect = new Map<string, { path: string; message: string }>();
  const previous = createGraph(before, (path, source) =>
    current.get(path) === source ? now.program(path) : parseScript(path, source));
  const inspect = createAnalyzer(now);
  const historical = createAnalyzer(previous);
  const changed = now.retargeted(previous);
  for (const path of edited) if (isScript(path)) changed.add(path);
  const possible = now.possibleChanges(changed, previous);
  for (const path of now.callers(changed)) {
    if (!now.isWeb(path)) continue;
    // Every caller is still visited. Skip the two identical renders only
    // when neither its inputs nor its JSX/factory eligibility could differ.
    if (!possible.has(path) && previous.isWeb(path) &&
        now.mayUseFactory(path) === previous.mayUseFactory(path)) continue;
    if (edited.has(path)) checked.add(path);
    const occurrences = inspect.raw(path);
    if (!occurrences.size) continue;
    // Compare the actual occurrences before deduplicating the output. An
    // unrelated use in the definition file can appear or disappear without
    // changing the caller. Only a reported issue can hide a new occurrence.
    const compare = !edited.has(path) && previous.isWeb(path);
    const issues = compare ? new Map(occurrences) : inspect.withoutDefinitionDuplicates(path);
    // Remove exact matches first. A relocated definition can consume one
    // remaining match at the same caller, never all siblings at that site.
    if (compare) {
      const remaining = new Map<string, number>();
      for (const [id, old] of historical.raw(path)) {
        if (!issues.delete(id)) remaining.set(old.key, (remaining.get(old.key) ?? 0) + 1);
      }
      for (const [id, issue] of issues) {
        const count = remaining.get(issue.key) ?? 0;
        if (count > 0) {
          issues.delete(id);
          remaining.set(issue.key, count - 1);
        }
      }
    }
    for (const issue of issues.values()) {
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

export function invalidHtmlNesting(
  changes: Changes, level: FileRule['level'], scripts: StagedScripts, index: () => readonly Entry[],
) {
  const inputs = scripts.snapshot(changes, index);
  if (!inputs) return;
  const { checked, findings } = checkNesting(inputs.current, inputs.before, inputs.edited, scripts.parse);
  return {
    checked,
    rule: {
      name: 'invalid-html-nesting', level, findings,
      summary: 'invalid HTML nesting can change the parsed DOM or break interactive controls.',
      guidance: 'Fix the reported element relationships and stage the changes again.',
    },
  };
}
