import { existsSync, lstatSync } from 'node:fs';
import { isMap, isScalar, isSeq, parseDocument, stringify, visit, type Document, type YAMLMap, type YAMLSeq } from 'yaml';

export function configPath() {
  const names = ['lefthook', '.lefthook', '.config/lefthook'];
  const files = names.flatMap(name => ['yml', 'yaml', 'json', 'jsonc', 'toml']
    .map(ext => name + '.' + ext)).filter(existsSync);
  if (files.length > 1 || (files[0] && !/\.ya?ml$/.test(files[0]))) {
    throw new Error('Expected a single YAML Lefthook config. Found: ' + files.join(', '));
  }
  if (files[0]?.startsWith('.config/') && lstatSync('.config').isSymbolicLink()) {
    throw new Error('Cannot edit a linked .config directory.');
  }
  return files[0] ?? 'lefthook.yml';
}

function conflict(reason: string): never {
  throw new Error('Lefthook: ' + reason + ' Review the configuration before running init again.');
}

const stagedCheck = /^(?:(?:pnpm|yarn)(?: exec| run)? |npm exec (?:--offline )?(?:-- )?|npx (?:--no-install )?)?rulekite check --staged$/;

function conditional(node: YAMLMap): boolean {
  return ['skip', 'only', 'glob', 'exclude', 'root', 'files', 'file_types'].some(key => node.has(key));
}

function hasCheck(hook: YAMLMap, command: string): boolean {
  if (conditional(hook)) conflict('The pre-commit hook has filters that could skip RuleKite.');
  visit(hook, {
    Alias() {
      conflict('Cannot safely edit a pre-commit alias.');
    },
    Collection(_, node) {
      if (node.anchor || (isMap(node) && node.has('<<'))) {
        conflict('Cannot edit a shared pre-commit collection.');
      }
    },
  });

  let found = false;
  let restages = false;
  let parallelCheck = false;
  function inspect(job: unknown, filtered: boolean, parallel: boolean, name?: unknown) {
    if (!isMap(job)) conflict('Expected a job mapping in pre-commit.');
    if (job.get('stage_fixed') === true) restages = true;
    const run = job.get('run');
    const text = typeof run === 'string' ? run.trim().replace(/[ \t]+/g, ' ') : '';
    if (text === command || stagedCheck.test(text)) {
      if (found || filtered || conditional(job)) {
        conflict('Duplicate or conditional RuleKite check in pre-commit.');
      }
      found = true;
      parallelCheck = parallel;
    } else if (name === 'rulekite' || job.get('name') === 'rulekite' || /\brulekite\s+check\b/.test(text)) {
      conflict('A different RuleKite job already exists in pre-commit.');
    }
    if (job.has('group')) inspectGroup(job.get('group'), filtered || conditional(job), parallel);
  }

  function inspectGroup(group: unknown, filtered = false, parallel = false) {
    if (!isMap(group)) conflict('Expected pre-commit to be a mapping.');
    filtered ||= conditional(group);
    parallel ||= group.get('parallel') === true;
    if (group.has('jobs') && group.has('commands')) {
      conflict('Both jobs and commands exist under pre-commit.');
    }
    if (group.has('jobs')) {
      const jobs = group.get('jobs');
      if (!isSeq(jobs)) conflict('Expected pre-commit.jobs to be a list.');
      for (const job of jobs.items) inspect(job, filtered, parallel);
    }
    if (group.has('commands')) {
      const commands = group.get('commands');
      if (!isMap(commands)) conflict('Expected pre-commit.commands to be a mapping.');
      for (const { key, value } of commands.items) {
        if (!isScalar(key)) conflict('Invalid pre-commit command name.');
        inspect(value, filtered, parallel, key.value);
      }
    }
  }
  inspectGroup(hook);
  if (restages && (parallelCheck || hook.get('parallel') === true)) {
    conflict('Run RuleKite after jobs that stage fixed files. Disable parallel execution first.');
  }
  return found;
}

export function mergeLefthook(source: string, command: string): string {
  const doc: Document = parseDocument(source, { prettyErrors: false });
  if (doc.errors.length || doc.warnings.length) conflict('Invalid or unsupported YAML.');
  if (!doc.contents) doc.contents = doc.createNode({});
  if (!isMap(doc.contents) || doc.has('<<')) conflict('Expected a top-level YAML mapping.');

  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  function append(target: YAMLMap | YAMLSeq, additions: Record<string, unknown> | unknown[]) {
    // Splice only the new block so the diff leaves other jobs and comments untouched.
    if (target.range && !target.flow) {
      const [start, end] = target.range;
      const indent = source.slice(source.lastIndexOf('\n', start - 1) + 1, start);
      if (/^ *$/.test(indent)) {
        const lines = stringify(additions, { lineWidth: 0 }).trimEnd().split('\n');
        const block = lines.map(line => indent + line).join(eol);
        const before = source.slice(0, end);
        return before + (before.endsWith('\n') ? '' : eol) + block + eol + source.slice(end);
      }
    }

    // Flow-style collections need the YAML serializer to place commas and brackets.
    if (isSeq(target) && Array.isArray(additions)) {
      for (const item of additions) target.add(doc.createNode(item));
    } else if (isMap(target)) {
      for (const [key, value] of Object.entries(additions)) target.set(key, doc.createNode(value));
    }
    return doc.toString({ lineWidth: 0 }).replaceAll('\n', eol);
  }

  const job = { name: 'rulekite', run: command };
  if (!doc.has('pre-commit')) return append(doc.contents, { 'pre-commit': { jobs: [job] } });
  const hook = doc.get('pre-commit');
  if (!isMap(hook)) conflict('Expected pre-commit to be a mapping.');

  if (hasCheck(hook, command)) return source;

  const jobs = hook.get('jobs');
  const commands = hook.get('commands');
  if (isSeq(jobs)) return append(jobs, [job]);
  if (isMap(commands)) return append(commands, { rulekite: { run: command } });
  if (hook.has('scripts')) return append(hook, { commands: { rulekite: { run: command } } });
  return append(hook, { jobs: [job] });
}
