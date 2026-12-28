import { createFilter } from '../config.js';
import type { StagedEntry } from '../git.js';

function isNextSegment(path: string, name: string): boolean {
  if (!path.startsWith('app/') && !path.startsWith('src/app/')) return false;
  return name.startsWith('_') || /^\([^()]+\)$/.test(name) ||
    /^\[[^\[\]]+\]$/.test(name) || /^\[\[\.\.\.[^\[\]]+\]\]$/.test(name);
}

function violation(path: string): string | undefined {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const uppercase = name !== name.toLowerCase();
  const space = name.includes(' ');
  if ((!uppercase && !space) || isNextSegment(path, name)) return;
  if (uppercase && space) return 'contains uppercase letters and spaces';
  return uppercase ? 'contains uppercase letters' : 'contains spaces';
}

export function lowercaseDirectories(
  staged: readonly Pick<StagedEntry, 'path' | 'added'>[],
  exclude: string[],
  readHead: () => ReadonlySet<string>,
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

  const findings = [];
  let existing: ReadonlySet<string> | undefined;
  for (const path of directories) {
    const message = violation(path);
    if (!message) continue;
    // Only a potential violation needs the previous tree, even on large commits.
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
