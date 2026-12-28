import { posix } from 'node:path';
import { createFilter } from '../../config.js';
import type { FileRule } from '../engine.js';
import { checkCase, resolvePath, type Candidate, type PathIndex } from '../path-case/paths.js';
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

function* targets(target: string, typescript: boolean, index: PathIndex): Generator<Candidate> {
  const directoryOnly = target.endsWith('/');
  const extension = directoryOnly ? '' : posix.extname(target).toLowerCase();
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

  // An existing non-script file (e.g. logo.svg) takes precedence over its declaration file.
  if (extension && index(target)) return;

  // A module name can contain dots (e.g. workspace.types). Only remove inferred suffixes.
  for (const suffix of typescript ? typescriptTargets : extensions) {
    const endings = directoryOnly ? ['index' + suffix] : [suffix, '/index' + suffix];
    for (const ending of endings) {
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
        const message = checkCase(context.index, ref, resolved, targets(resolved.target, typescript, context.index));
        if (message) findings.push(message);
      }
      return findings;
    },
  };
}
