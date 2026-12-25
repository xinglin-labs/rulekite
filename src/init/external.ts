import { spawnSync } from 'node:child_process';
import { lstatSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { mergeLefthook, stagedCheck } from './lefthook.js';
import { configPath, read, type Integration } from './managers.js';
import { configuredHookConflict, preCommitPath } from './setup.js';

type External = Exclude<Integration, 'native'>;
const command = './node_modules/.bin/rulekite check --staged';

// Husky 9 runs the file with sh -e. Append only after simple commands where
// control flow is clear. Never attempt to rewrite arbitrary shell programs.
function mergeHusky(source: string): string {
  const lines = source.split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#'));
  let found = false;
  for (const line of lines) {
    if (found) throw new Error('Run the RuleKite check exactly once, last in .husky/pre-commit.');
    if (stagedCheck.test(line)) {
      found = true;
      continue;
    }
    if (!/^[\w./-]+(?:[ \t]+[\w@%+:.,/=-]+)*$/.test(line) ||
        /^(?:exit|exec|return|cd|set|if|then|else|fi|case|esac|do|done|for|while|until|trap|eval|source|\.)(?:\s|$)/.test(line) ||
        /\brulekite\b/.test(line)) {
      throw new Error('Cannot safely append to .husky/pre-commit. Review the script and add "' + command + '" manually.');
    }
  }
  if (found) return source;
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  return source + (source && !source.endsWith('\n') ? eol : '') + command + eol;
}

function hooksPath(): string | undefined {
  const result = spawnSync('git', ['config', '--path', '--get', 'core.hooksPath'], { encoding: 'utf8' });
  if (result.status === 1) return;
  if (result.status !== 0) throw new Error('Cannot check core.hooksPath.');
  return resolve(result.stdout.trim());
}

function executable(path: string) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  return info?.isFile() && (process.platform === 'win32' || !!(info.mode & 0o111));
}

export function localCommandReady(): boolean {
  const bin = statSync('node_modules/.bin/rulekite', { throwIfNoEntry: false });
  return !!bin?.isFile() && (process.platform === 'win32' || !!(bin.mode & 0o111));
}

function dispatcher(mode: External): string | undefined {
  const event = configuredHookConflict();
  if (event) throw new Error(event + '. Review the existing Git configuration.');
  const configured = hooksPath();
  const path = preCommitPath();
  if (mode === 'Husky') {
    if (configured && configured !== resolve('.husky/_')) {
      throw new Error('Expected Husky 9 with core.hooksPath pointing to .husky/_. Review the hook manually.');
    }
    if (!configured) {
      if (lstatSync(path, { throwIfNoEntry: false })) throw new Error('Found a competing pre-commit hook.');
      return 'Run the project Husky installer to activate .husky/_.';
    }
    if (lstatSync('.husky/_', { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error('Cannot verify a linked Husky hooks directory.');
    }
    const entry = read(path);
    if (entry !== undefined && !entry.includes('/h"')) {
      throw new Error('Unexpected Husky dispatcher. Review .husky/_/pre-commit manually.');
    }
    if (!executable(path) || !read('.husky/_/h')?.includes('sh -e')) {
      return 'Run the project Husky installer to restore its pre-commit dispatcher.';
    }
  } else {
    if (configured) throw new Error('Review core.hooksPath before configuring Lefthook.');
    if (lstatSync(dirname(path), { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error('Cannot verify a linked Git hooks directory.');
    }
    const script = read(path)?.replaceAll('\r\n', '\n').trimEnd();
    if (script !== undefined && (!script.includes('\ncall_lefthook()\n') ||
        !script.endsWith('\ncall_lefthook run "pre-commit" "$@"'))) {
      throw new Error('Found a custom or modified pre-commit hook. Review the Lefthook installation.');
    }
    if (!executable(path)) return 'Run lefthook install pre-commit to activate the Lefthook check.';
  }
}

export function externalPlan(mode: External) {
  if (mode === 'Husky' && !lstatSync('.husky', { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error('Initialize Husky 9 in .husky before adding RuleKite.');
  }
  const path = mode === 'Husky' ? '.husky/pre-commit' : configPath();
  const before = read(path);
  const after = mode === 'Husky' ? mergeHusky(before ?? '') : mergeLefthook(before ?? '', command);
  return { edit: { path, before, after }, issue: dispatcher(mode) };
}
