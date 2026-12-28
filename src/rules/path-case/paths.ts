import { posix } from 'node:path';
import type { Reference } from './references.js';

function decodeSegment(raw: string) {
  try {
    const decoded = decodeURIComponent(raw);
    if (/[\/\\\0]/.test(decoded) || (raw !== decoded && (decoded === '.' || decoded === '..'))) return;
    return decoded;
  } catch {
    return;
  }
}

// Keep the original spelling of escapes, including encoded letters, when suggesting a fix.
function withCase(raw: string, decoded: string, actual: string) {
  if (actual === decoded) return raw;
  if (raw === decoded) return actual;
  const letters = Array.from(actual);
  if (letters.length !== Array.from(decoded).length) return encodeURIComponent(actual);
  let result = '';
  let offset = 0;
  let i = 0;
  for (const letter of decoded) {
    const replacement = letters[i++]!;
    const escaped = raw[offset] === '%';
    const size = escaped ? 3 * Buffer.byteLength(letter) : letter.length;
    if (letter === replacement) result += raw.slice(offset, offset + size);
    else if (!escaped) result += replacement;
    else result += Buffer.from(replacement).toString('hex').replace(/../g, '%$&').toUpperCase();
    offset += size;
  }
  return result;
}

interface PathOptions {
  aliases: Record<string, string>;
  publicDir?: string;
}

function origin(path: string, ref: Reference, options: PathOptions) {
  const { value, kind } = ref;
  if (/^(?:\/\/|[a-z][a-z0-9+.-]*:)|[\\\0]/i.test(value)) return;
  if (value.startsWith('/')) {
    if (kind !== 'import' && options.publicDir !== undefined) return { base: options.publicDir, prefix: '/', anchored: true };
    return;
  }
  if (kind === 'url') return;
  const alias = Object.keys(options.aliases)
    .filter(key => value.startsWith(key + '/'))
    .sort((a, b) => b.length - a.length)[0];
  if (alias) return { base: options.aliases[alias]!, prefix: alias + '/', anchored: true };
  if (kind === 'import' && !/^\.\.?\//.test(value)) return;
  if (kind === 'style' && /^[@~]/.test(value)) return;
  const directory = posix.dirname(path);
  return { base: directory === '.' ? '' : directory, prefix: '', anchored: false };
}

export function resolvePath(path: string, ref: Reference, options: PathOptions) {
  const from = origin(path, ref, options);
  if (!from) return;
  const { base, prefix, anchored } = from;
  const input = ref.value.slice(prefix.length);
  const suffix = ref.kind === 'import' ? '' : input.match(/[?#].*$/s)?.[0] ?? '';
  const parts = input.slice(0, input.length - suffix.length).split('/');
  // Keep the slash in the lookup and the fix so only directory entries can match.
  const trailingSlash = ref.kind === 'import' && input.endsWith('/') ? '/' : '';
  if (trailingSlash) parts.pop();
  // Remember the input segment for each Git path segment so "../" and aliases survive a fix.
  const stack = base ? base.split('/').map(name => ({ name, index: -1 })) : [];
  const floor = anchored ? stack.length : 0;
  for (const [index, raw] of parts.entries()) {
    const name = ref.kind === 'import' ? raw : decodeSegment(raw);
    if (!name) return;
    if (name === '.') continue;
    if (name === '..') {
      if (stack.length <= floor) return;
      stack.pop();
    } else {
      stack.push({ name, index });
    }
  }
  if (stack.at(-1)?.index !== parts.length - 1) return;
  const target = stack.map(item => item.name).join('/') + trailingSlash;

  function correction(actual: string) {
    const corrected = [...parts];
    const names = actual.split('/');
    for (const [position, { index, name }] of stack.entries()) {
      const real = names[position]!;
      if (index >= 0) corrected[index] = withCase(parts[index]!, name, real);
      else if (real !== name) return; // The mismatch is in the configured directory itself.
    }
    return prefix + corrected.join('/') + trailingSlash + suffix;
  }
  return { target, correction };
}

// Both rules consult the same snapshot. Build it only on the first local lookup.
export function createPathIndex(paths: () => Iterable<string>) {
  let index: Map<string, string[]> | undefined;
  return (target: string) => {
    if (!index) {
      index = new Map();
      for (const path of paths()) {
        const key = path.toLowerCase();
        const candidates = index.get(key);
        if (candidates) candidates.push(path);
        else index.set(key, [path]);
      }
    }
    return index.get(target.toLowerCase());
  };
}

export type PathIndex = ReturnType<typeof createPathIndex>;

export interface Candidate {
  path: string;
  // Project a Git path back to the path as written, e.g. Button/index.ts -> Button.
  spelling?: (actual: string) => string;
}

export function checkCase(
  index: PathIndex, ref: Reference, resolved: NonNullable<ReturnType<typeof resolvePath>>,
  candidates: Iterable<Candidate>,
): string | undefined {
  const matches = new Map<string, string>();
  for (const candidate of candidates) {
    const paths = index(candidate.path);
    if (!paths) continue;
    for (const path of paths) {
      const spelling = candidate.spelling?.(path) ?? path;
      if (spelling === resolved.target) return;
      matches.set(path, spelling);
    }
  }
  if (!matches.size) return;
  const location = ref.line + ':' + ref.column + ' ' + JSON.stringify(ref.value);
  if (matches.size > 1) {
    return location + ' matches multiple files ignoring case: ' + [...matches.keys()].map(p => JSON.stringify(p)).join(', ');
  }
  const [actual, spelling] = matches.entries().next().value!;
  const fix = resolved.correction(spelling);
  const hint = fix === undefined ? 'Check the configured directory' : 'Use ' + JSON.stringify(fix);
  return location + ' differs from ' + JSON.stringify(actual) + ' in Git. ' + hint + '.';
}
