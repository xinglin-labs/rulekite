import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { createTwoFilesPatch } from 'diff';
import { mergeLefthook } from './lefthook.js';
import { managers, updateManifest, type Manager } from './manifest.js';
import { configurePnpm } from './pnpm.js';
import { hookConflict, installHook, localPackage, preCommitPath, repoRoot, skippedReason } from './setup.js';

interface Edit {
  path: string;
  before?: string;
  after: string;
}

function read(path: string): string | undefined {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return;
  if (!stat.isFile()) throw new Error('Expected a regular file at ' + path);
  return readFileSync(path, 'utf8');
}

function configPath() {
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

function plan(version: string) {
  const root = repoRoot();
  const manifest = read('package.json');
  if (manifest === undefined) throw new Error('A package.json is required at the repository root.');
  const { text, manager, dependenciesChanged, packageManager } = updateManifest(manifest, version);
  const command = managers[manager].check;
  const conflict = hookConflict();
  if (conflict) throw new Error(conflict + '. Keep your hook and add "' + command + '" manually.');
  const yaml = configPath();
  const config = read(yaml);
  const files: Edit[] = [
    { path: 'package.json', before: manifest, after: text },
    { path: yaml, before: config, after: mergeLefthook(config ?? '', command) },
  ];
  if (manager === 'pnpm') {
    const path = 'pnpm-workspace.yaml';
    const before = read(path);
    const after = configurePnpm(before ?? '', packageManager);
    if (after || before !== undefined) files.push({ path, before, after });
  }
  const lock = managers[manager].lock;
  const hook = preCommitPath();
  const installed = localPackage('rulekite');
  const install = dependenciesChanged || !installed || !localPackage('lefthook') || /^0\.1\./.test(installed);
  return { root, manager, files, install, lock, lockBefore: read(lock), hook, hookBefore: read(hook) };
}

function installArgs(manager: Manager): string[] {
  const args = ['install', '--ignore-scripts'];
  if (manager === 'pnpm') args.push('--no-frozen-lockfile');
  if (manager === 'npm') args.push('--no-audit', '--no-fund');
  return args;
}

function restore(path: string, previous: string | undefined, owned: (current?: string) => boolean) {
  try {
    const current = read(path);
    if (current === previous) return;
    if (!owned(current)) {
      console.error('Another change was detected. Review ' + path + ' manually.');
      return;
    }
    if (previous === undefined) unlinkSync(path);
    else writeFileSync(path, previous);
  } catch {
    console.error('Could not restore ' + path + '. Review this file manually.');
  }
}

async function confirm(): Promise<boolean> {
  const input = createInterface({ input: process.stdin, output: process.stdout });
  try {
    process.stdout.write('Apply these changes? [y/N] ');
    for await (const line of input) return /^(yes|y)$/i.test(line.trim());
    return false;
  } finally {
    input.close();
  }
}

export async function init(version: string, preview: boolean): Promise<void> {
  const proposed = plan(version);
  const { files, install, manager, lock, hook, hookBefore, lockBefore } = proposed;
  const edits = files.filter(file => file.before !== file.after);
  console.log('RuleKite init · ' + proposed.root + ' (' + manager + ')');
  if (!edits.length && !install && hookBefore) {
    console.log('RuleKite is already configured. No changes needed.');
    return;
  }
  for (const { path, before, after } of edits) {
    console.log(createTwoFilesPatch(before === undefined ? '/dev/null' : 'a/' + path,
      'b/' + path, before ?? '', after, '', '', { context: 1 }));
  }
  const args = installArgs(manager);
  if (install) {
    console.log('Run: ' + [manager, ...args].join(' '));
    console.log('The package manager will update node_modules/ and may regenerate ' + lock + '.');
  }
  console.log('Install and verify the local Lefthook pre-commit hook at ' + hook);
  if (preview) return;
  const reason = skippedReason();
  if (reason) throw new Error('Cannot initialize hooks in this environment: ' + reason);
  if (!(await confirm())) {
    console.log('Cancelled. No changes made.');
    return;
  }

  if (JSON.stringify(plan(version)) !== JSON.stringify(proposed)) {
    throw new Error('The project changed during review. Run rulekite init again.');
  }
  const written: Edit[] = [];
  let installing = false;
  let installingHook = false;
  try {
    for (const edit of edits) {
      writeFileSync(edit.path, edit.after, { flag: edit.before === undefined ? 'wx' : 'w' });
      written.push(edit);
    }
    if (install) {
      installing = true;
      execFileSync(manager, args, { stdio: 'inherit' });
    }
    const installed = localPackage('rulekite');
    if (!installed || /^0\.[01]\./.test(installed)) {
      throw new Error('The installed version of RuleKite must support setup (0.2.0 or later).');
    }
    installingHook = true;
    installHook();
  } catch (error) {
    if (installingHook && hookBefore === undefined) restore(hook, hookBefore, () => !hookConflict());
    if (installing) restore(lock, lockBefore, () => true);
    for (const file of written.reverse()) {
      restore(file.path, file.before, current => current === file.after);
    }
    if (installing) console.error('Check node_modules and rerun your usual install if needed.');
    throw error;
  }
  console.log('RuleKite is ready. Stage your changes, then run ' + managers[manager].check + '.');
}
