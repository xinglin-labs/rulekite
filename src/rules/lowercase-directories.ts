import { posix } from 'node:path';
import { createFilter } from '../config.js';
import { readBlobs, type Entry, type StagedEntry } from '../git.js';

function isNextSegment(name: string): boolean {
  return name.startsWith('_') || /^\([^()]+\)$/.test(name) ||
    /^\[[^\[\]]+\]$/.test(name) || /^\[\[\.\.\.[^\[\]]+\]\]$/.test(name);
}

// A nested app/ can belong to either <project>/app/ or <project>/src/app/.
function projectCandidates(path: string): string[] {
  const roots: string[] = [];
  for (const match of path.matchAll(/\/app(?=\/)/g)) {
    const parent = path.slice(0, match.index);
    roots.push(parent);
    if (parent.endsWith('/src')) roots.push(parent.slice(0, -4));
  }
  return roots;
}

function declaresNext(source: Buffer): boolean {
  try {
    const pkg = JSON.parse(source.toString('utf8').replace(/^\uFEFF/, ''));
    return ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']
      .some(key => typeof pkg?.[key]?.next === 'string');
  } catch {
    // An unreadable manifest is not evidence of a Next.js project.
    return false;
  }
}

function nextProjects(candidates: ReadonlySet<string>, files: readonly Entry[]) {
  const projects = new Set<string>();
  const manifests: Entry[] = [];
  for (const entry of files) {
    if (!/\/(?:package\.json|next\.config\.(?:js|mjs|ts|mts))$/.test(entry.path)) continue;
    const root = posix.dirname(entry.path);
    if (!candidates.has(root)) continue;
    if (entry.path.endsWith('/package.json')) manifests.push(entry);
    else projects.add(root);
  }
  // Read only candidate manifests that have no indexed Next.js config.
  const pending = manifests.filter(entry => !projects.has(posix.dirname(entry.path)));
  for (const { path, source } of readBlobs(pending)) {
    if (declaresNext(source)) projects.add(posix.dirname(path));
  }
  return projects;
}

export function lowercaseDirectories(
  staged: readonly Pick<StagedEntry, 'path' | 'added'>[],
  exclude: string[],
  readHead: () => ReadonlySet<string>,
  readIndex: () => readonly Entry[],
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
    const special = isNextSegment(name);
    if (special && (path.startsWith('app/') || path.startsWith('src/app/'))) continue;
    existing ??= readHead();
    if (existing.has(path)) continue;

    const roots = special ? projectCandidates(path) : [];
    for (const root of roots) candidates.add(root);
    const message = uppercase && space ? 'contains uppercase letters and spaces'
      : uppercase ? 'contains uppercase letters' : 'contains spaces';
    pending.push({ path, message, roots });
  }
  const projects = candidates.size ? nextProjects(candidates, readIndex()) : new Set<string>();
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
