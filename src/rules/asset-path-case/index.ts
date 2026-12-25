import { createFilter, type AssetOptions } from '../../config.js';
import { indexedPaths } from '../../git.js';
import type { FileRule } from '../engine.js';
import { createLookup } from './paths.js';
import { references } from './references.js';

export function assetPathCase(options: AssetOptions, level: FileRule['level'], exclude: string[]): FileRule {
  const lookup = createLookup(options, indexedPaths);
  return {
    id: 'RK002',
    name: 'asset-path-case',
    level,
    summary: 'asset paths differ in case and may fail on case-sensitive hosts.',
    guidance: 'Match the exact paths in Git and stage the corrected references.',
    matches: createFilter(exclude),
    check({ path, source }) {
      const findings: string[] = [];
      for (const ref of references(path, source)) {
        const message = lookup(path, ref);
        if (message) findings.push(message);
      }
      return findings;
    },
  };
}
