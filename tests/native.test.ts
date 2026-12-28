import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { inspectNativeHook, installHook, preCommitPath, setup } from '../src/init/setup.js';

const original = process.cwd();
const version: string = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const pkg = JSON.stringify({ name: 'rulekite', version });
const adopted = JSON.stringify({ devDependencies: { rulekite: version } });
const hook = '.git/hooks/pre-commit';
let root: string;

function git(...args: string[]) {
  return execFileSync('git', args, { encoding: 'utf8' });
}

function commit() {
  const result = spawnSync('git', ['commit', '-qm', 'Test', '--allow-empty'], { encoding: 'utf8' });
  if (result.error) throw result.error;
  return { status: result.status, output: result.stdout + result.stderr };
}

function addPackage(message = 'local') {
  const path = 'node_modules/rulekite';
  mkdirSync(join(path, 'dist'), { recursive: true });
  writeFileSync(join(path, 'package.json'), pkg);
  writeFileSync(join(path, 'schema.json'), '{}');
  writeFileSync(join(path, 'dist/cli.mjs'), [
    "if (process.argv.slice(2).join(' ') !== 'check --staged') process.exit(99);",
    'console.log(' + JSON.stringify(message) + ');',
    'process.exitCode = 1;',
  ].join('\n'));
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'rulekite hook '));
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('GIT_')) vi.stubEnv(key, undefined);
  }
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(root, 'no-global-config'));
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  vi.stubEnv('CI', 'false');
  vi.stubEnv('NODE_ENV', 'development');
  vi.stubEnv('RULEKITE', '');
  process.chdir(root);
  git('init', '-q', 'first');
  process.chdir('first');
  git('config', 'user.name', 'Test Author');
  git('config', 'user.email', 'test@example.invalid');
  writeFileSync('package.json', adopted);
  addPackage();
});

afterEach(() => {
  process.chdir(original);
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

describe('native hook ownership', () => {
  it('creates a missing hooks directory and verifies the exact script without rewriting it', () => {
    rmSync('.git/hooks', { recursive: true, force: true });
    expect(inspectNativeHook().state).toBe('missing');
    installHook();
    expect(inspectNativeHook().state).toBe('ready');
    const time = lstatSync(hook).mtimeMs;
    installHook();
    expect(lstatSync(hook).mtimeMs).toBe(time);
    expect(readFileSync(hook, 'utf8')).toContain('# Managed by RuleKite (pre-commit v1)');
  });

  it.each(['appended', 'replaced'])('never overwrites a marked script with %s content', kind => {
    installHook();
    const original = readFileSync(hook, 'utf8');
    const edited = kind === 'appended' ? original + 'echo custom\n' : original.replace('check --staged', 'check --broken');
    expect(edited).not.toBe(original);
    writeFileSync(hook, edited);
    expect(inspectNativeHook().state).toBe('conflict');
    expect(() => installHook()).toThrow(/modified/);
    expect(readFileSync(hook, 'utf8')).toBe(edited);
  });

  it.skipIf(process.platform === 'win32')('reports a non-executable owned script', () => {
    installHook();
    chmodSync(hook, 0o644);
    expect(() => installHook()).toThrow(/not executable/);
    expect(lstatSync(hook).mode & 0o111).toBe(0);
  });

  it.each(['.git/hooks', hook])('refuses redirected %s', path => {
    mkdirSync('other');
    rmSync(path, { recursive: true, force: true });
    symlinkSync(join(process.cwd(), 'other'), path, 'junction');
    expect(() => installHook()).toThrow(/regular directory|custom/);
    expect(lstatSync(path).isSymbolicLink()).toBe(true);
    expect(existsSync('other/pre-commit')).toBe(false);
  });

  it('avoids the default hook path when Git redirects hooks', () => {
    git('config', 'core.hooksPath', '.custom');
    expect(() => installHook()).toThrow(/hooksPath/);
    expect(existsSync(hook)).toBe(false);
    expect(existsSync('.custom/pre-commit')).toBe(false);
  });

  it('honors a pre-commit event in a multi-event Git configuration', () => {
    git('config', '--add', 'hook.custom.event', 'pre-commit');
    git('config', '--add', 'hook.custom.event', 'pre-push');
    expect(() => installHook()).toThrow(/pre-commit event/);
    expect(existsSync(hook)).toBe(false);
    git('config', '--unset', 'hook.custom.event', 'pre-commit');
    installHook();
    expect(existsSync(hook)).toBe(true);
  });

  it.each(['husky', 'lefthook'])('defers setup to the existing %s manager', manager => {
    writeFileSync('package.json', JSON.stringify({ devDependencies: { [manager]: '1' } }));
    setup();
    expect(existsSync(hook)).toBe(false);
  });

  it('rejects overrides that would install into another repository', () => {
    git('init', '-q', '../other');
    vi.stubEnv('GIT_DIR', join(root, 'other/.git'));
    vi.stubEnv('GIT_WORK_TREE', process.cwd());
    expect(() => installHook()).toThrow(/different repository/);
    expect(existsSync(join(root, 'other', hook))).toBe(false);
  });

  it('rejects a stale CLI when the project does not declare RuleKite', () => {
    writeFileSync('package.json', '{}');
    expect(() => setup()).toThrow(/not declared/);
    expect(existsSync(hook)).toBe(false);
  });

  it('does not install a hook backed by a CLI that ignores rulekite.jsonc', () => {
    rmSync('node_modules/rulekite/schema.json');
    expect(() => installHook()).toThrow(/local rulekite/);
    expect(existsSync(hook)).toBe(false);
  });

  it('does not install when the local CLI is incomplete', () => {
    rmSync('node_modules/rulekite/dist/cli.mjs');
    expect(() => installHook()).toThrow(/local rulekite/);
    expect(existsSync(hook)).toBe(false);
  });
});

describe('native Git dispatch', () => {
  it('runs the local CLI even before package.json is first staged', () => {
    installHook();
    expect(commit()).toEqual({ status: 1, output: expect.stringContaining('local') });
  });

  it('dispatches from the working manifest for intent-to-add but rejects a staged empty manifest', () => {
    installHook();
    git('add', '-N', 'package.json');
    expect(commit()).toEqual({ status: 1, output: expect.stringContaining('local') });
    writeFileSync('package.json', '');
    git('add', 'package.json');
    writeFileSync('package.json', adopted);
    expect(commit()).toEqual({ status: 1, output: expect.stringContaining('cannot read') });
  });

  it('uses the index when the working manifest no longer declares RuleKite', () => {
    installHook();
    git('add', 'package.json');
    writeFileSync('package.json', '{}');
    expect(commit()).toEqual({ status: 1, output: expect.stringContaining('local') });
  });

  it('shares the hook without borrowing dependencies across worktrees', () => {
    writeFileSync('package.json', '{}');
    git('add', 'package.json');
    expect(commit().status).toBe(0);
    git('worktree', 'add', '-q', '--detach', '../linked project');
    process.chdir('../linked project');
    writeFileSync('package.json', adopted);
    git('add', 'package.json');
    addPackage('linked');
    installHook();
    // Windows can expose the same directory via an 8.3 alias and its long name.
    const shared = statSync(join(root, 'first', hook), { bigint: true });
    const linked = statSync(preCommitPath(), { bigint: true });
    expect([linked.dev, linked.ino]).toEqual([shared.dev, shared.ino]);
    expect(commit()).toEqual({ status: 1, output: expect.stringContaining('linked') });
    rmSync('node_modules', { recursive: true });
    expect(commit()).toEqual({ status: 1, output: expect.stringContaining('install the development dependencies') });
    process.chdir('../first');
    expect(commit().status).toBe(0);
  });
});
