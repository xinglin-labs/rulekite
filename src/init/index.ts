import { execFileSync, spawnSync } from 'node:child_process';
import { unlinkSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { createTwoFilesPatch } from 'diff';
import { readConfig } from '../config.js';
import { readWorkingConfig } from './config.js';
import { externalPlan, localCommandReady } from './external.js';
import { integration, read } from './managers.js';
import { managers, updateConfig, updateManifest, type Manager } from './manifest.js';
import { configurePnpm, pnpmVersion } from './pnpm.js';
import { inspectNativeHook, installedCli, installHook, preCommitPath, repoRoot, skippedReason } from './setup.js';

interface Edit {
  path: string;
  before?: string;
  after: string;
}

function plan(version: string, migrate: boolean) {
  const root = repoRoot();
  const manifest = read('package.json');
  if (manifest === undefined) throw new Error('A package.json is required at the repository root.');
  const config = readWorkingConfig();
  const { autoInstall } = readConfig(config).hooks;
  const mode = integration(manifest, autoInstall);
  const { text, manager, dependenciesChanged, packageManager, automatic } =
    updateManifest(manifest, version, migrate, mode, autoInstall);
  const native = mode === 'native' ? inspectNativeHook() : undefined;
  if (native?.state === 'conflict') {
    throw new Error(native.message + '. Keep your hook and add "' + managers[manager].check + '" manually.');
  }
  const files: Edit[] = [
    { path: 'package.json', before: manifest, after: text },
    { path: 'rulekite.jsonc', before: config, after: updateConfig(config, automatic) },
  ];
  const external = mode === 'native' ? undefined : externalPlan(mode);
  if (external) files.push(external.edit);
  if (manager === 'pnpm') {
    const path = 'pnpm-workspace.yaml';
    const before = read(path);
    const after = configurePnpm(before ?? '', packageManager, automatic, migrate);
    if (after || before !== undefined) files.push({ path, before, after });
  }
  const lock = managers[manager].lock;
  const hook = native ? preCommitPath() : undefined;
  const install = dependenciesChanged || !installedCli() || (!!external && !localCommandReady());
  const globalCacheChange = automatic && !pnpmVersion(packageManager).selectiveCache &&
    files.some(edit => edit.path === 'pnpm-workspace.yaml' && edit.before !== edit.after);
  return {
    root, manager, automatic, globalCacheChange, files, install, lock,
    lockBefore: read(lock), hook, native, mode, issue: external?.issue,
  };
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

export async function init(version: string, preview: boolean, migrate = false): Promise<void> {
  const proposed = plan(version, migrate);
  const { files, install, manager, lock, hook, lockBefore, mode, issue } = proposed;
  const edits = files.filter(file => file.before !== file.after);
  console.log('RuleKite init · ' + proposed.root + ' (' + manager + ')');
  console.log('Pre-commit manager: ' + mode);
  if (hook) console.log('Hook installation: ' + (proposed.automatic ? 'RuleKite postinstall' : 'project prepare'));
  if (issue) console.log('Action required: ' + issue);
  // check-ignore skips tracked files and works before the config has been created.
  const ignored = spawnSync('git', ['check-ignore', '-q', '--', 'rulekite.jsonc'], { stdio: 'ignore' }).status === 0;
  if (ignored) {
    const impact = proposed.automatic
      ? 'Fresh clones will skip automatic hook installation.'
      : 'Staged checks will use the default settings.';
    console.warn('Warning: Git ignores rulekite.jsonc. ' + impact + ' Review it, then run git add -f rulekite.jsonc and commit it.');
  }
  if (proposed.globalCacheChange) {
    console.log('This pnpm version requires disabling the side-effects cache for the entire project.');
  }
  if (!edits.length && !install && proposed.native?.state !== 'missing') {
    if (!issue && !ignored) console.log('RuleKite is already configured. No changes needed.');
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
  if (hook) console.log('Install and verify the local RuleKite pre-commit hook at ' + hook);
  else console.log('Keep the existing ' + mode + ' installer and Git hook.');
  console.log('Staged check: ' + managers[manager].check);
  if (preview) return;
  const reason = skippedReason();
  if (reason) throw new Error('Cannot initialize hooks in this environment: ' + reason);
  if (!(await confirm())) {
    console.log('Cancelled. No changes made.');
    return;
  }

  if (JSON.stringify(plan(version, migrate)) !== JSON.stringify(proposed)) {
    throw new Error('The project changed during review. Run rulekite init again.');
  }
  const written: Edit[] = [];
  let installing = false;
  try {
    for (const edit of edits) {
      writeFileSync(edit.path, edit.after, { flag: edit.before === undefined ? 'wx' : 'w' });
      written.push(edit);
    }
    if (install) {
      installing = true;
      // Windows package managers usually resolve to .cmd shims. The command
      // and every argument come from the closed lists above.
      if (process.platform === 'win32') {
        execFileSync('cmd.exe', ['/d', '/c', manager, ...args], { stdio: 'inherit' });
      } else {
        execFileSync(manager, args, { stdio: 'inherit' });
      }
    }
    if (!installedCli()) throw new Error('Install a local RuleKite release with rulekite.jsonc support before running init.');
    const { autoInstall } = readConfig(readWorkingConfig()).hooks;
    if ((autoInstall === true) !== proposed.automatic) throw new Error('RuleKite installer changed during installation.');
    if (integration(read('package.json') ?? '', autoInstall) !== mode) {
      throw new Error('Hook manager changed during installation.');
    }
    if (mode === 'native') installHook();
    else {
      if (!localCommandReady()) throw new Error('The local RuleKite command is missing. Reinstall dependencies.');
      const { edit } = externalPlan(mode);
      if (edit.before !== edit.after) throw new Error('The hook configuration changed during installation.');
    }
  } catch (error) {
    if (installing) restore(lock, lockBefore, () => true);
    for (const file of written.reverse()) {
      restore(file.path, file.before, current => current === file.after);
    }
    if (installing) console.error('Check node_modules and rerun your usual install if needed.');
    throw error;
  }
  if (issue) {
    console.log('RuleKite configured. ' + issue + ' Then run rulekite doctor.');
    return;
  }
  console.log('RuleKite is ready. Stage your changes, then run ' + managers[manager].check + '.');
}
