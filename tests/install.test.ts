import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../', import.meta.url));
const installer = join(root, 'dist/install.mjs');
const base = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
const config = 'pre-commit:\n  jobs:\n    - run: pnpm exec rulekite check --staged\n';
const hook = '.git/hooks/pre-commit';
const manifest = {
  devDependencies: { rulekite: '0.4.0' },
  rulekite: { autoInstall: true },
};
let repo: string;
const file = (path: string) => join(repo, path);
const read = (path: string) => readFileSync(file(path), 'utf8');
const write = (path: string, source: string) => writeFileSync(file(path), source);
const env = () => ({
  ...base, GIT_CONFIG_GLOBAL: file('global.gitconfig'), GIT_CONFIG_NOSYSTEM: '1',
  CI: '', RULEKITE: '', NODE_ENV: 'development', INIT_CWD: repo,
});
const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, env: env() });

function run(options = {}) {
  const result = spawnSync(process.execPath, [installer], {
    cwd: root, env: { ...env(), ...options }, encoding: 'utf8', timeout: 15000,
  });
  if (result.error) throw result.error;
  return { status: result.status, output: result.stdout + result.stderr };
}

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'rulekite consumer-'));
  git('init', '-q');
  write('package.json', JSON.stringify(manifest));
  mkdirSync(file('node_modules'));
  symlinkSync(root, file('node_modules/rulekite'), 'junction');
});

afterEach(() => rmSync(repo, { recursive: true, force: true, maxRetries: 3 }));

describe('automatic installation scope', () => {
  it.each([
    { CI: 'true' }, { NODE_ENV: 'production' }, { RULEKITE: '0' }, { INIT_CWD: '' }, { INIT_CWD: '.' },
  ])('skips excluded environments %#', options => {
    expect(run(options).status).toBe(0);
    expect(existsSync(file(hook))).toBe(false);
  });

  it.each([
    { devDependencies: manifest.devDependencies },
    { ...manifest, rulekite: { autoInstall: false } },
    { ...manifest, rulekite: { autoInstall: 'true' } },
    { ...manifest, devDependencies: { lefthook: '2.3.3' } },
  ])('requires explicit opt-in and direct development dependency %#', pkg => {
    write('package.json', JSON.stringify(pkg));
    expect(run().status).toBe(0);
    expect(existsSync(file(hook))).toBe(false);
  });

  it('skips a temporary CLI even if the invoking project has opted in', () => {
    rmSync(file('node_modules/rulekite'), { recursive: true });
    mkdirSync(file('node_modules/rulekite'));
    write('node_modules/rulekite/package.json', '{"name":"rulekite","version":"0.3.0"}');
    expect(run().status).toBe(0);
    expect(existsSync(file(hook))).toBe(false);
  });

  it('does not install in archives', () => {
    rmSync(file('.git'), { recursive: true });
    expect(run().status).toBe(0);
    expect(existsSync(file(hook))).toBe(false);
  });
});

describe('strict installation', () => {
  it('installs only the native hook, verifies it on repeat installs and leaves all inputs untouched', () => {
    expect(run()).toEqual({ status: 0, output: '' });
    const initial = read(hook);
    expect(initial).toContain('Managed by RuleKite');
    expect(run().status).toBe(0);
    expect(read(hook)).toBe(initial);
    expect(existsSync(file('lefthook.yml'))).toBe(false);
    expect(read('package.json')).toBe(JSON.stringify(manifest));
  });

  it.each(['lefthook.yml', '.lefthook.yaml', '.husky'])('refuses a competing installer with %s', path => {
    if (path === '.husky') mkdirSync(file(path));
    else write(path, config);
    expect(run().status).toBe(2);
    if (path !== '.husky') expect(read(path)).toBe(config);
    expect(existsSync(file(hook))).toBe(false);
  });

  it('fails when the local CLI is missing', () => {
    const incomplete = join(repo, 'node_modules/incomplete');
    mkdirSync(join(incomplete, 'dist'), { recursive: true });
    write('node_modules/incomplete/package.json', '{"name":"rulekite","version":"0.4.0","type":"module"}');
    rmSync(file('node_modules/rulekite'), { recursive: true });
    renameSync(incomplete, file('node_modules/rulekite'));
    const script = file('node_modules/rulekite/dist/install.mjs');
    writeFileSync(script, readFileSync(installer));
    const result = spawnSync(process.execPath, [script], { cwd: repo, env: env(), encoding: 'utf8' });
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/local rulekite/i);
    expect(existsSync(file(hook))).toBe(false);
  });

  it('reports a custom hook instead of replacing it', () => {
    write(hook, 'custom');
    expect(run().status).toBe(2);
    expect(read(hook)).toBe('custom');
  });

  it('respects a configured hooks path', () => {
    git('config', 'core.hooksPath', '.custom');
    expect(run().status).toBe(2);
    expect(existsSync(file(hook))).toBe(false);
  });

  it.each(['.git/hooks', '.config'])('rejects redirected %s', path => {
    if (path === '.config') {
      mkdirSync(file('linked'));
      write('linked/lefthook.yml', config);
    } else {
      renameSync(file(path), file('linked'));
    }
    symlinkSync(file('linked'), file(path), 'junction');
    expect(run().status).toBe(2);
    expect(existsSync(file(hook))).toBe(false);
  });
});
