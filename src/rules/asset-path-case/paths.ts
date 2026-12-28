import { posix } from 'node:path';
import type { AssetOptions } from '../../config.js';
import { checkCase, resolvePath, type PathIndex } from '../path-case/paths.js';
import type { Reference } from '../path-case/references.js';

export function createLookup(options: AssetOptions, index: PathIndex) {
  return (path: string, ref: Reference): string | undefined => {
    const resolved = resolvePath(path, ref, options);
    if (!resolved || !options.extensions.has(posix.extname(resolved.target).toLowerCase())) return;
    return checkCase(index, ref, resolved, [{ path: resolved.target }]);
  };
}
