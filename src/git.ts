import { execFileSync, spawnSync } from 'node:child_process';
import { assertConfigName, configPathspec } from './init/config.js';

export interface Entry {
  path: string;
  oid: string;
}

function git(args: string[], input?: string, maxBuffer = 128 * 1024 * 1024): Buffer {
  try {
    return execFileSync('git', args, {
      input,
      stdio: ['pipe', 'pipe', 'pipe'],
      maxBuffer,
      env: { ...process.env, LC_ALL: 'C', GIT_NO_REPLACE_OBJECTS: '1' },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error('Could not read the Git index. ' + message.trim());
  }
}

export function stagedSettings(omitted: ReadonlySet<string>, markerPatterns: readonly string[] = []) {
  const raw = git([
    'ls-files', '--stage', '--full-name', '-z', '--',
    ':(top,literal)package.json', configPathspec, ...markerPatterns,
  ]).toString();
  const entries: Entry[] = [];
  const markers: Entry[] = [];
  for (const record of raw.split('\0')) {
    if (!record) continue;
    const name = record.slice(record.indexOf('\t') + 1);
    if (omitted.has(name)) continue;
    assertConfigName(name);
    const match = /^100(?:644|755) ([a-f0-9]+) 0\t/.exec(record);
    if (name !== 'package.json' && name !== 'rulekite.jsonc') {
      if (match) markers.push({ oid: match[1]!, path: name });
      continue;
    }
    if (!match) throw new Error('Expected regular, resolved package.json and rulekite.jsonc files in the Git index.');
    entries.push({ oid: match[1]!, path: name });
  }
  const settings: { manifest?: string; config?: string } = {};
  for (const { path, source } of readBlobs(entries)) {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(source);
    if (path === 'package.json') settings.manifest = text;
    else settings.config = text;
  }
  return { ...settings, markers };
}

export interface StagedEntry extends Entry {
  added: boolean;
}

export function stagedChanges() {
  // Disabling rename detection turns a rename into a deletion and an addition.
  // The addition carries the destination path and its complete staged content.
  const diff = ['diff', '--cached', '--no-renames', '--no-ext-diff', '--no-relative', '-z'];
  // ls-files includes intent-to-add placeholders. Compare Git's two views of
  // additions so a real empty file with the same blob ID remains a valid target.
  const visible = git([...diff, '--ita-visible-in-index', '--diff-filter=A', '--name-only', '--']);
  const omitted = new Set(visible.toString('utf8').split('\0').filter(Boolean));
  const raw = git([...diff, '--ita-invisible-in-index', '--raw', '--no-abbrev', '--diff-filter=AMTD', '--']);
  const decode = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  const entries: StagedEntry[] = [];
  const previous: Entry[] = [];
  let offset = 0;
  while (offset < raw.length) {
    const headerEnd = raw.indexOf(0, offset);
    const pathEnd = raw.indexOf(0, headerEnd + 1);
    const [oldMode, mode, oldOid, oid, status] = raw.toString('ascii', offset, headerEnd).split(' ');
    if (!mode || !oid || !status || headerEnd < 0 || pathEnd <= headerEnd + 1) {
      throw new Error('Unexpected git diff output.');
    }
    const bytes = raw.subarray(headerEnd + 1, pathEnd);
    offset = pathEnd + 1;
    // Preserve the old side, including deletions, to reconstruct HEAD for caller checks.
    if ((oldMode === ':100644' || oldMode === ':100755') && oldOid) {
      previous.push({ path: bytes.toString('utf8'), oid: oldOid });
    }
    // A tracked path re-added with -N is a deletion. Deleted names never need
    // source checks, so tolerate legacy encodings just as ls-files does.
    if (status === 'D') {
      omitted.add(bytes.toString('utf8'));
      continue;
    }
    const path = decode.decode(bytes);
    if (status === 'A') omitted.delete(path);
    if (mode === '100644' || mode === '100755') entries.push({ path, oid, added: status === 'A' });
  }
  return { entries, omitted, previous };
}

export function headDirectories(): Set<string> {
  // An unborn branch has no tree. Resolve HEAD explicitly so other Git errors still fail the check.
  const head = git(['rev-list', '--no-walk', '--ignore-missing', 'HEAD', '--']).toString().trim();
  if (!head) return new Set();
  const paths = git(['ls-tree', '-r', '-d', '-z', '--full-tree', '--name-only', head]);
  return new Set(paths.toString('utf8').split('\0').filter(Boolean));
}

// Bound batches by uncompressed bytes, including the protocol header per object.
// An individual oversized object is read on its own with its measured size.
function* batches(entries: readonly Entry[]) {
  const ids = [...new Set(entries.map(entry => entry.oid))];
  const metadata = git(['cat-file', '--batch-check=%(objectsize)'], ids.join('\n') + '\n');
  const sizes = metadata.toString('ascii').trimEnd().split('\n');
  let bytes = 0;
  let batch = new Set<string>();
  let start = 0;
  const byId = new Map(ids.map((id, i) => [id, Number(sizes[i])] as const));
  for (const [index, entry] of entries.entries()) {
    if (batch.has(entry.oid)) continue;
    const size = byId.get(entry.oid);
    if (size === undefined || !Number.isSafeInteger(size) || size < 0) {
      throw new Error('Cannot size Git blob for ' + JSON.stringify(entry.path));
    }
    const cost = size + entry.oid.length + 32;
    if (batch.size && bytes + cost > 8 * 1024 * 1024) {
      yield { batch, bytes, start, end: index };
      batch = new Set();
      bytes = 0;
      start = index;
    }
    bytes += cost;
    batch.add(entry.oid);
  }
  yield { batch, bytes, start, end: entries.length };
}

export function* readBlobs(entries: readonly Entry[]) {
  if (!entries.length) return;
  // Use object IDs so paths with spaces, colons or newlines stay out of the protocol.
  for (const { batch, bytes, start, end } of batches(entries)) {
    // The child process buffer also covers Git diagnostics such as GIT_TRACE.
    const data = git(['cat-file', '--batch'], [...batch].join('\n') + '\n', bytes + 64 * 1024);
    const sources = new Map<string, Buffer>();
    let offset = 0;
    for (const expected of batch) {
      const newline = data.indexOf(10, offset);
      const [oid, type, length] = data.toString('ascii', offset, newline).split(' ');
      const size = Number(length);
      const next = newline + 1 + size;
      if (newline < 0 || oid !== expected || type !== 'blob' ||
          !Number.isSafeInteger(size) || size < 0 || data[next] !== 10) {
        throw new Error('Cannot read Git blob ' + expected);
      }
      sources.set(oid, data.subarray(newline + 1, next));
      offset = next + 1;
    }
    for (let index = start; index < end; index++) {
      const { path, oid } = entries[index]!;
      yield { path, source: sources.get(oid)! };
    }
  }
}

// An inconclusive prefilter must fall back to inspecting the actual blobs.
export function indexMayContain(literals: string[], patterns: string[]) {
  const result = spawnSync('git', [
    'grep', '--cached', '--quiet', '--no-textconv', '-a', '-F',
    ...literals.flatMap(literal => ['-e', literal]), '--', ...patterns,
  ], { stdio: 'ignore', env: { ...process.env, LC_ALL: 'C', GIT_NO_REPLACE_OBJECTS: '1' } });
  return result.status !== 1;
}

export function* indexedFiles(omitted: ReadonlySet<string>): Iterable<Entry> {
  const data = git(['ls-files', '--stage', '--full-name', '-z', '--', ':/']);
  for (const entry of data.toString('utf8').split('\0')) {
    const header = /^100(?:644|755) ([a-f0-9]+) 0\t/.exec(entry);
    if (!header) continue;
    const path = entry.slice(header[0].length);
    if (!omitted.has(path)) yield { path, oid: header[1]! };
  }
}
