import { execFileSync, spawnSync } from 'node:child_process';
import { hash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { hasExternalManager, read } from './managers.js';

const cli = 'node_modules/rulekite/dist/cli.mjs';

// Git shares this file across linked worktrees. Resolve the CLI at commit time
// and never fall back to a global binary or a package manager download.
const nativeHook = `#!/bin/sh
# Managed by RuleKite (pre-commit v1)
if [ ! -e package.json ]; then
  tracked=$(git ls-files -- package.json) || exit 2
  [ -n "$tracked" ] || exit 0
fi
command -v node >/dev/null 2>&1 || {
  echo "RuleKite: Node.js is not on the Git hook PATH." >&2
  exit 2
}
exec node --input-type=module - check --staged <<'RULEKITE'
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

function declaresRuleKite(json) {
  const pkg = JSON.parse(json);
  return pkg.devDependencies?.rulekite || pkg.dependencies?.rulekite;
}

try {
  const tracked = execFileSync('git', ['ls-files', '--', 'package.json']).length;
  const manifest = tracked && execFileSync('git', ['cat-file', 'blob', ':package.json']);
  // For an empty blob only, distinguish a real empty manifest from git add -N.
  if (manifest && !manifest.length) {
    const empty = execFileSync('git', ['hash-object', '-t', 'tree', '--stdin'], { input: '' }).toString().trim();
    const files = execFileSync('git', ['diff', '--cached', '--ita-invisible-in-index', '--name-only', empty, '--', 'package.json']);
    if (files.length) throw new Error('Empty package.json');
  }
  const staged = manifest && manifest.length && declaresRuleKite(manifest);
  if (!staged && !(existsSync('package.json') && declaresRuleKite(readFileSync('package.json')))) {
    process.exit(0);
  }
} catch {
  console.error('RuleKite: cannot read the Git index or package.json.');
  process.exit(2);
}
if (!existsSync('${cli}')) {
  console.error('RuleKite: install the development dependencies in this checkout before committing.');
  process.exit(2);
}
await import('./${cli}');
RULEKITE
`;

export function skippedReason(): string | undefined {
  const { CI, NODE_ENV, RULEKITE } = process.env;
  if (CI && !['false', '0'].includes(CI)) return 'CI environment';
  if (NODE_ENV === 'production') return 'production environment';
  if (RULEKITE === '0' || RULEKITE === 'false') return 'RULEKITE is disabled';
}

function git(...args: string[]): string {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

export function repoRoot(): string {
  // Git reports an empty prefix at the root, independent of Windows path aliases.
  if (lstatSync('.git', { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new Error('Cannot install hooks through a linked .git path.');
  }
  if (!existsSync('.git') || git('rev-parse', '--is-inside-work-tree', '--show-prefix') !== 'true') {
    throw new Error('Run this command at the root of a Git repository.');
  }
  // Shells and parent tools can export Git variables targeting another checkout.
  if (process.env.GIT_DIR || process.env.GIT_COMMON_DIR) {
    const env = { ...process.env };
    delete env.GIT_DIR;
    delete env.GIT_COMMON_DIR;
    const args = ['rev-parse', '--git-common-dir'];
    const local = execFileSync('git', args, { encoding: 'utf8', env }).trim();
    if (realpathSync(local) !== realpathSync(git(...args))) {
      throw new Error('Git environment points to a different repository.');
    }
  }
  return realpathSync('.');
}

export function preCommitPath(): string {
  return resolve(git('rev-parse', '--git-path', 'hooks/pre-commit'));
}

function configured(...args: string[]): boolean {
  const result = spawnSync('git', ['config', ...args], { stdio: 'ignore' });
  if (result.status === 1) return false;
  if (result.status !== 0) throw new Error('Cannot check the Git hook configuration.');
  return true;
}

export function configuredHookConflict(): string | undefined {
  if (configured('--get-regexp', '^hook\\..*\\.event$', '^pre-commit$')) {
    return 'Git already has a configured pre-commit event';
  }
}

interface HookStatus {
  state: 'ready' | 'missing' | 'conflict';
  message: string;
}

export function inspectNativeHook(): HookStatus {
  const conflict = (message: string): HookStatus => ({ state: 'conflict', message });
  const event = configuredHookConflict();
  if (event) return conflict(event);
  if (configured('--get', 'core.hooksPath')) return conflict('Git core.hooksPath is already configured');
  const path = preCommitPath();
  const hooks = lstatSync(dirname(path), { throwIfNoEntry: false });
  if (hooks && !hooks.isDirectory()) return conflict('Git hooks path is not a regular directory');
  const hook = lstatSync(path, { throwIfNoEntry: false });
  if (!hook) return { state: 'missing', message: 'Missing RuleKite pre-commit hook' };
  // Only accept an unchanged current script or the exact hook shipped with 0.4.0.
  const script = hook.isFile() && hook.size <= Buffer.byteLength(nativeHook) ? readFileSync(path) : undefined;
  const previous = script?.length === 1242 &&
    hash('sha256', script) === 'a01ad78069ad6025aba13debc2beb282fd9362cb74c5787c6b6aade31d58fbcd';
  if (!previous && !script?.equals(Buffer.from(nativeHook))) {
    return conflict('Found a custom or modified pre-commit hook');
  }
  if (process.platform !== 'win32' && !(hook.mode & 0o111)) {
    return conflict('The RuleKite pre-commit hook is not executable');
  }
  if (previous) {
    return { state: 'ready', message: 'Existing RuleKite hook preserved. Avoid git add -N for package.json with this hook' };
  }
  return { state: 'ready', message: 'RuleKite pre-commit hook is installed' };
}

export function installedCli(): string | undefined {
  const path = resolve('node_modules/rulekite/package.json');
  if (!existsSync(path)) return;
  const pkg = JSON.parse(readFileSync(path, 'utf8'));
  if (pkg.name !== 'rulekite' || typeof pkg.version !== 'string') {
    throw new Error('Unexpected package at ' + path);
  }
  const version = pkg.version as string;
  // Older packages have a CLI but ignore rulekite.jsonc.
  if (!lstatSync('node_modules/rulekite/schema.json', { throwIfNoEntry: false })?.isFile()) return;
  if (version && !/^0\.[0-3]\./.test(version) && lstatSync(cli, { throwIfNoEntry: false })?.isFile()) {
    return version;
  }
}

export function installHook(): void {
  repoRoot();
  const status = inspectNativeHook();
  if (status.state === 'conflict') throw new Error(status.message + '. Existing hooks were left in place.');
  const pkg = JSON.parse(read('package.json') ?? '{}');
  if (!pkg.devDependencies?.rulekite && !pkg.dependencies?.rulekite) {
    throw new Error('RuleKite is not declared in this project. Run rulekite init.');
  }
  if (!installedCli()) {
    throw new Error('Install the local rulekite development dependency first.');
  }
  if (status.state === 'ready') return;
  const path = preCommitPath();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, nativeHook, { flag: 'wx', mode: 0o755 });
  const installed = inspectNativeHook();
  if (installed.state !== 'ready') throw new Error(installed.message);
}

export function setup(): void {
  const reason = skippedReason();
  if (reason || !existsSync('.git')) {
    console.log('RuleKite: skipping hook setup (' + (reason ?? 'no Git checkout') + ').');
    return;
  }
  repoRoot();
  if (hasExternalManager()) {
    console.log('RuleKite: skipping hook setup (external hook manager).');
    return;
  }
  const status = inspectNativeHook();
  if (status.state === 'conflict') {
    console.warn('RuleKite: ' + status.message + '. Preserving existing hooks.');
    return;
  }
  installHook();
}
