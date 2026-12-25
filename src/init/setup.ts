import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export function skippedReason(): string | undefined {
  const { CI, NODE_ENV, LEFTHOOK } = process.env;
  if (CI && !['false', '0'].includes(CI)) return 'CI environment';
  if (NODE_ENV === 'production') return 'production environment';
  if (LEFTHOOK === '0' || LEFTHOOK === 'false') return 'LEFTHOOK is disabled';
}

function git(...args: string[]): string {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

export function repoRoot(): string {
  // Git reports an empty prefix at the root, independent of Windows path aliases.
  if (!existsSync('.git') || git('rev-parse', '--is-inside-work-tree', '--show-prefix') !== 'true') {
    throw new Error('Run this command at the root of a Git repository.');
  }
  return realpathSync('.');
}

export function preCommitPath(): string {
  return resolve(git('rev-parse', '--git-path', 'hooks/pre-commit'));
}

export function hookConflict(): string | undefined {
  const config = spawnSync('git', ['config', '--get', 'core.hooksPath'], { encoding: 'utf8' });
  if (config.status === 0) return 'Git core.hooksPath is already configured';
  if (config.status !== 1) throw new Error('Cannot check core.hooksPath.');
  const path = preCommitPath();
  if (lstatSync(dirname(path), { throwIfNoEntry: false })?.isSymbolicLink()) {
    return 'Git hooks directory is a symbolic link';
  }
  const hook = lstatSync(path, { throwIfNoEntry: false });
  if (!hook) return;
  if (!hook.isFile()) return 'Found a custom pre-commit hook';
  const script = readFileSync(path, 'utf8').replaceAll('\r\n', '\n').trimEnd();
  if (!script.startsWith('#!/bin/sh\n') || !script.includes('\ncall_lefthook()\n') ||
      !script.endsWith('\ncall_lefthook run "pre-commit" "$@"')) {
    return 'Found a custom pre-commit hook';
  }
  if (process.platform !== 'win32' && !(hook.mode & 0o111)) return 'The pre-commit hook is not executable';
}

export function localPackage(name: 'rulekite' | 'lefthook') {
  const path = resolve('node_modules', name, 'package.json');
  if (!existsSync(path)) return;
  const pkg = JSON.parse(readFileSync(path, 'utf8'));
  if (pkg.name !== name || typeof pkg.version !== 'string') {
    throw new Error('Unexpected package at ' + path);
  }
  return pkg.version as string;
}

export function installHook(): void {
  const conflict = hookConflict();
  if (conflict) throw new Error(conflict + '. Existing hooks were left in place.');
  const version = localPackage('lefthook');
  if (!version || !localPackage('rulekite')) {
    throw new Error('Install the local rulekite and lefthook development dependencies first.');
  }
  const bin = join(process.cwd(), 'node_modules/lefthook/bin/index.js');
  if (!lstatSync(dirname(bin)).isDirectory() || !lstatSync(bin).isFile()) {
    throw new Error('Expected a regular Lefthook executable at ' + bin);
  }
  const run = (...args: string[]) => execFileSync(process.execPath, [bin, ...args], { stdio: 'inherit' });
  run('validate');
  if (!existsSync(preCommitPath())) run('install', 'pre-commit');
  run('check-install');
  if (!existsSync(preCommitPath())) throw new Error('Lefthook did not install the pre-commit hook.');
  const issue = hookConflict();
  if (issue) throw new Error(issue);
}

export function setup(): void {
  const reason = skippedReason();
  if (reason || !existsSync('.git')) {
    console.log('RuleKite: skipping hook setup (' + (reason ?? 'no Git checkout') + ').');
    return;
  }
  repoRoot();
  const conflict = hookConflict();
  if (conflict) {
    console.warn('RuleKite: ' + conflict + '. Preserving existing hooks.');
    return;
  }
  installHook();
}
