import { posix } from 'node:path';
import type { AssetOptions } from '../../config.js';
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

function origin(path: string, ref: Reference, options: AssetOptions) {
  const { value, kind } = ref;
  if (/^(?:\/\/|[a-z][a-z0-9+.-]*:)|[\\\0]/i.test(value)) return;
  if (value.startsWith('/')) {
    if (kind !== 'import') return { base: options.publicDir, prefix: '/', anchored: true };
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

function resolve(path: string, ref: Reference, options: AssetOptions) {
  const from = origin(path, ref, options);
  if (!from) return;
  const { base, prefix, anchored } = from;
  const input = ref.value.slice(prefix.length);
  const suffix = ref.kind === 'import' ? '' : input.match(/[?#].*$/s)?.[0] ?? '';
  const parts = input.slice(0, input.length - suffix.length).split('/');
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
  const target = stack.map(item => item.name).join('/');
  if (!options.extensions.has(posix.extname(target).toLowerCase())) return;

  function correction(actual: string) {
    const corrected = [...parts];
    const names = actual.split('/');
    for (const [position, { index, name }] of stack.entries()) {
      const real = names[position]!;
      if (index >= 0) corrected[index] = withCase(parts[index]!, name, real);
      else if (real !== name) return; // The mismatch is in the configured directory itself.
    }
    return prefix + corrected.join('/') + suffix;
  }
  return { target, correction };
}

function buildIndex(paths: Iterable<string>, extensions: Set<string>) {
  const index = new Map<string, string[]>();
  for (const path of paths) {
    if (!extensions.has(posix.extname(path).toLowerCase())) continue;
    const key = path.toLowerCase();
    const candidates = index.get(key);
    if (candidates) candidates.push(path);
    else index.set(key, [path]);
  }
  return index;
}

export function createLookup(options: AssetOptions, paths: () => Iterable<string>) {
  let index: Map<string, string[]> | undefined;
  return (path: string, ref: Reference): string | undefined => {
    const resolved = resolve(path, ref, options);
    if (!resolved) return;
    index ??= buildIndex(paths(), options.extensions);
    const candidates = index.get(resolved.target.toLowerCase());
    if (!candidates || candidates.includes(resolved.target)) return;

    const location = ref.line + ':' + ref.column + ' ' + JSON.stringify(ref.value);
    if (candidates.length > 1) {
      return location + ' matches multiple files ignoring case: ' + candidates.map(p => JSON.stringify(p)).join(', ');
    }
    const actual = candidates[0]!;
    const fix = resolved.correction(actual);
    const hint = fix === undefined ? 'Check the configured directory' : 'Use ' + JSON.stringify(fix);
    return location + ' differs from ' + JSON.stringify(actual) + ' in Git. ' + hint + '.';
  };
}
