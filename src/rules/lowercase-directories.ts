import { posix } from 'node:path';
import { createFilter } from '../config.js';
import { readBlobs, type Entry, type StagedEntry } from '../git.js';

function isDynamicSegment(name: string): boolean {
  return /^\[(?:\.\.\.)?[^.\[\]][^\[\]]*\]$/.test(name) || /^\[\[\.\.\.[^\[\]]+\]\]$/.test(name);
}

function isAppSegment(name: string): boolean {
  // Match interceptors before groups so (.)Photo(US) still has a static target.
  const marker = /^(?:\(\.\.\)\(\.\.\)|\(\.{1,3}\))/.exec(name);
  if (marker) return isDynamicSegment(name.slice(marker[0].length));
  return name.startsWith('_') || name.startsWith('@') || (name.startsWith('(') && name.endsWith(')'));
}

type Change = Pick<StagedEntry, 'path' | 'added'>;

// Request only marker metadata alongside the root settings, never a second full index.
export function projectMarkerPatterns(staged: readonly Change[]): string[] {
  const needed = staged.some(({ added, path }) => added && /(?:^|\/)(?:app|pages)\//.test(path) &&
    path.split('/').slice(0, -1).some(name => name !== name.toLowerCase() && !name.includes(' ') &&
      (isDynamicSegment(name) || isAppSegment(name))));
  return needed ? [':(top,glob)**/package.json', ':(top,glob)**/next.config.*'] : [];
}

function routeProject(path: string, name: string, roots: ReadonlyMap<string, Entry>): string | undefined {
  const dynamic = isDynamicSegment(name);
  if (!dynamic && !isAppSegment(name)) return;
  // A nested package owns its subtree even when it does not declare Next.js.
  let root = posix.dirname(path);
  while (root !== '.' && !roots.has(root)) root = posix.dirname(root);
  const local = root === '.' ? path : path.slice(root.length + 1);
  if (/^(?:src\/)?app\//.test(local) || (dynamic && /^(?:src\/)?pages\//.test(local))) return root;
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

function projectRoots(markers: readonly Entry[]) {
  const roots = new Map<string, Entry>();
  for (const entry of markers) {
    const root = posix.dirname(entry.path);
    // A config establishes Next.js without reading the package at the same root.
    if (/^next\.config\.(?:js|mjs|ts|mts)$/.test(posix.basename(entry.path)) ||
        (entry.path.endsWith('/package.json') && !roots.has(root))) roots.set(root, entry);
  }
  return roots;
}

export function lowercaseDirectories(
  staged: readonly Change[],
  exclude: string[],
  readHead: () => ReadonlySet<string>,
  markers: readonly Entry[],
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

  const roots = projectRoots(markers);
  const pending = [];
  const candidates = new Set<string>();
  for (const path of directories) {
    const name = posix.basename(path);
    const uppercase = name !== name.toLowerCase();
    const space = name.includes(' ');
    if (!uppercase && !space) continue;
    const root = space ? undefined : routeProject(path, name, roots);
    if (root !== undefined) candidates.add(root);
    const message = uppercase && space ? 'contains uppercase letters and spaces'
      : uppercase ? 'contains uppercase letters' : 'contains spaces';
    pending.push({ path, message, root });
  }

  const next = new Set<string>();
  const packages: Entry[] = [];
  for (const root of candidates) {
    const marker = roots.get(root);
    if (marker?.path.endsWith('/package.json')) packages.push(marker);
    else if (marker || (root === '.' && manifest && declaresNext(manifest))) next.add(root);
  }
  for (const { path, source } of readBlobs(packages)) {
    if (declaresNext(source.toString('utf8'))) next.add(posix.dirname(path));
  }

  let existing: ReadonlySet<string> | undefined;
  const findings = [];
  for (const { path, message, root } of pending) {
    if (root !== undefined && next.has(root)) continue;
    existing ??= readHead();
    if (!existing.has(path)) findings.push({ path, message });
  }
  return {
    name: 'lowercase-directories',
    summary: 'new or renamed directory names cannot contain uppercase letters or spaces.',
    guidance: 'Rename the listed directories, update their references and stage the changes again.',
    directoryPaths: directories.size,
    findings,
  };
}
