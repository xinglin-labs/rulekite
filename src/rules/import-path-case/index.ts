import { posix } from 'node:path';
import { createFilter } from '../../config.js';
import type { FileRule } from '../engine.js';
import { checkCase, resolvePath, type Candidate } from '../path-case/paths.js';
import { readReferences, type PathContext } from '../path-case/references.js';
import { isTypeScript } from '../path-case/scripts.js';
import { moduleReferences } from './references.js';

const extensions = ['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.mts', '.cts'];
const typescriptTargets = [...extensions, '.d.ts', '.d.mts', '.d.cts'];
const substitutions = new Map([
  ['.js', ['.ts', '.tsx', '.d.ts']],
  ['.mjs', ['.mts', '.d.mts']],
  ['.cjs', ['.cts', '.d.cts']],
]);

function* targets(target: string, typescript: boolean): Generator<Candidate> {
  const extension = posix.extname(target).toLowerCase();
  if (extensions.includes(extension)) {
    yield { path: target };
    if (typescript) {
      const stem = target.slice(0, -extension.length);
      for (const suffix of substitutions.get(extension) ?? []) {
        yield { path: stem + suffix, spelling: actual => actual.slice(0, -suffix.length) + extension };
      }
    }
    return;
  }

  // A module name can contain dots (e.g. workspace.types). Only remove inferred suffixes.
  for (const suffix of typescript ? typescriptTargets : extensions) {
    for (const ending of [suffix, '/index' + suffix]) {
      yield { path: target + ending, spelling: actual => actual.slice(0, -ending.length) };
    }
  }
}

export function importPathCase(
  aliases: Record<string, string>, level: FileRule['level'], exclude: string[], context: PathContext,
): FileRule {
  return {
    name: 'import-path-case',
    level,
    summary: 'module paths differ in case and may fail on case-sensitive hosts.',
    guidance: 'Match the exact paths in Git and stage the corrected imports.',
    matches: createFilter(exclude, path => extensions.includes(posix.extname(path).toLowerCase())),
    check(file) {
      const refs = readReferences('import-path-case', file.path, () => moduleReferences(context.script(file)));
      const typescript = isTypeScript(file.path);
      const findings: string[] = [];
      for (const ref of refs) {
        const resolved = resolvePath(file.path, ref, { aliases });
        if (!resolved) continue;
        const message = checkCase(context.index, ref, resolved, targets(resolved.target, typescript));
        if (message) findings.push(message);
      }
      return findings;
    },
  };
}
