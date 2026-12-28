import { createFilter, type AssetOptions } from '../../config.js';
import type { FileRule } from '../engine.js';
import { createLookup } from './paths.js';
import { decode, readReferences, type PathContext } from '../path-case/references.js';
import { scriptReferences } from './scripts.js';
import { styleReferences } from './styles.js';

export function assetPathCase(
  options: AssetOptions, level: FileRule['level'], exclude: string[], context: PathContext,
): FileRule {
  const lookup = createLookup(options, context.index);
  return {
    name: 'asset-path-case',
    level,
    summary: 'asset paths differ in case and may fail on case-sensitive hosts.',
    guidance: 'Match the exact paths in Git and stage the corrected references.',
    matches: createFilter(exclude),
    check(file) {
      const { path, source } = file;
      const refs = readReferences('asset-path-case', path, () => /\.s?css$/i.test(path)
        ? styleReferences(path, decode(source))
        : scriptReferences(context.script(file), path));
      const findings: string[] = [];
      for (const ref of refs) {
        const message = lookup(path, ref);
        if (message) findings.push(message);
      }
      return findings;
    },
  };
}
