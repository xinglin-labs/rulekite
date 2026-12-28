import { execFileSync } from 'node:child_process';

interface Entry {
  path: string;
  oid: string;
}

function git(args: string[], input?: string): Buffer {
  try {
    return execFileSync('git', args, {
      input,
      stdio: ['pipe', 'pipe', 'pipe'],
      maxBuffer: 128 * 1024 * 1024,
      env: { ...process.env, LC_ALL: 'C', GIT_NO_REPLACE_OBJECTS: '1' },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error('Could not read the Git index. ' + message.trim());
  }
}

export function stagedSettings(omitted: ReadonlySet<string>) {
  const raw = git([
    'ls-files', '--stage', '--full-name', '-z', '--',
    ':(top,literal)package.json', ':(top,literal)rulekite.jsonc',
  ]).toString();
  const entries: Entry[] = [];
  for (const record of raw.split('\0')) {
    if (!record) continue;
    if (omitted.has(record.slice(record.indexOf('\t') + 1))) continue;
    const match = /^100(?:644|755) ([a-f0-9]+) 0\t(package\.json|rulekite\.jsonc)$/.exec(record);
    if (!match) throw new Error('Expected regular, resolved package.json and rulekite.jsonc files in the Git index.');
    entries.push({ oid: match[1]!, path: match[2]! });
  }
  const settings: { manifest?: string; config?: string } = {};
  for (const { path, source } of readBlobs(entries)) {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(source);
    if (path === 'package.json') settings.manifest = text;
    else settings.config = text;
  }
  return settings;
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

export function* readBlobs(entries: Entry[], batchSize = 64) {
  // Use object IDs so paths with spaces, colons or newlines stay out of the protocol.
  for (let start = 0; start < entries.length; start += batchSize) {
    const batch = entries.slice(start, start + batchSize);
    const input = batch.map(entry => entry.oid).join('\n') + '\n';
    const data = git(['cat-file', '--batch'], input);
    let offset = 0;
    for (const entry of batch) {
      const end = data.indexOf(10, offset);
      const [oid, type, length] = data.toString('ascii', offset, end).split(' ');
      const size = Number(length);
      const next = end + 1 + size;
      if (end < 0 || oid !== entry.oid || type !== 'blob' ||
          !Number.isSafeInteger(size) || size < 0 || data[next] !== 10) {
        throw new Error('Cannot read staged blob for ' + JSON.stringify(entry.path));
      }
      yield { path: entry.path, source: data.subarray(end + 1, next) };
      offset = next + 1;
    }
  }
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

// Include unchanged and excluded targets. Only their indexed names are needed.
export function* indexedPaths(omitted: ReadonlySet<string>): Iterable<string> {
  for (const { path } of indexedFiles(omitted)) yield path;
}
