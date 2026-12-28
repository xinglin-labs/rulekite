import { posix } from 'node:path';
import { createFilter } from '../config.js';
import { readBlobs, type Entry, type StagedEntry } from '../git.js';

function isDynamicSegment(name: string): boolean {
  return /^\[(?:\.\.\.)?[^.\[\]][^\[\]]*\]$/.test(name) || /^\[\[\.\.\.[^\[\]]+\]\]$/.test(name);
}

function isAppSegment(name: string): boolean {
  if (name.startsWith('_') || name.startsWith('@') || /^\([^()]+\)$/.test(name)) return true;
  // An interception marker does not exempt a static target such as (.)UserProfile.
  const marker = /^(?:\(\.\.\)\(\.\.\)|\(\.{1,3}\))/.exec(name);
  return !!marker && isDynamicSegment(name.slice(marker[0].length));
}

function projectCandidates(path: string, name: string): string[] {
  const dynamic = isDynamicSegment(name);
  if (!dynamic && !isAppSegment(name)) return [];

  const roots: string[] = [];
  for (const match of path.matchAll(/(?:^|\/)(app|pages)(?=\/)/g)) {
    if (match[1] === 'pages' && !dynamic) continue;
    const parent = path.slice(0, match.index) || '.';
    roots.push(parent);
    if (posix.basename(parent) === 'src') roots.push(posix.dirname(parent));
  }
  return roots;
}

function declaresNext(source: string): boolean {
  try {
    const pkg = JSON.parse(source.replace(/^\uFEFF/, ''));
    return ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']
      .some(key => typeof pkg?.[key]?.next === 'string');
  } catch {
    // An unreadable manifest is not evidence of a Next.js project.
    return false;
  }
}

function nextProjects(
  candidates: ReadonlySet<string>,
  readIndex: () => readonly Entry[],
  manifest?: string,
) {
  const projects = new Set<string>();
  // The engine has already read the root manifest from the index.
  if (candidates.has('.') && manifest && declaresNext(manifest)) projects.add('.');
  if (projects.size === candidates.size) return projects;

  const manifests: Entry[] = [];
  for (const entry of readIndex()) {
    if (!/(?:^|\/)(?:package\.json|next\.config\.(?:js|mjs|ts|mts))$/.test(entry.path)) continue;
    const root = posix.dirname(entry.path);
    if (!candidates.has(root) || entry.path === 'package.json') continue;
    if (entry.path.endsWith('/package.json')) manifests.push(entry);
    else projects.add(root);
  }
  // Read only candidate manifests that have no indexed Next.js config.
  const pending = manifests.filter(entry => !projects.has(posix.dirname(entry.path)));
  for (const { path, source } of readBlobs(pending)) {
    if (declaresNext(source.toString('utf8'))) projects.add(posix.dirname(path));
  }
  return projects;
}

export function lowercaseDirectories(
  staged: readonly Pick<StagedEntry, 'path' | 'added'>[],
  exclude: string[],
  readHead: () => ReadonlySet<string>,
  readIndex: () => readonly Entry[],
  manifest?: string,
) {
  const included = createFilter(exclude, path => path.includes('/'));
  const directories = new Set<string>();
  for (const { added, path } of staged) {
    if (!added || !included(path)) continue;
    // Each previously visited parent already contributed all its ancestors.
    let parent = path.slice(0, path.lastIndexOf('/'));
    while (!directories.has(parent)) {
      directories.add(parent);
      const slash = parent.lastIndexOf('/');
      if (slash < 0) break;
      parent = parent.slice(0, slash);
    }
  }

  const pending = [];
  const candidates = new Set<string>();
  let existing: ReadonlySet<string> | undefined;
  for (const path of directories) {
    const name = posix.basename(path);
    const uppercase = name !== name.toLowerCase();
    const space = name.includes(' ');
    if (!uppercase && !space) continue;
    existing ??= readHead();
    if (existing.has(path)) continue;

    const roots = space ? [] : projectCandidates(path, name);
    for (const root of roots) candidates.add(root);
    const message = uppercase && space ? 'contains uppercase letters and spaces'
      : uppercase ? 'contains uppercase letters' : 'contains spaces';
    pending.push({ path, message, roots });
  }
  const projects = nextProjects(candidates, readIndex, manifest);
  const findings = pending.filter(item => !item.roots.some(root => projects.has(root)))
    .map(({ path, message }) => ({ path, message }));
  return {
    name: 'lowercase-directories',
    summary: 'new or renamed directory names cannot contain uppercase letters or spaces.',
    guidance: 'Rename the listed directories, update their references and stage the changes again.',
    directoryPaths: directories.size,
    findings,
  };
}
