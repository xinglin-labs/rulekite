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
const version: string = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
const manifest = {
  devDependencies: { rulekite: version },
};
const optIn = '{\n  // Enable the native hook\n  "hooks": { "autoInstall": true },\n}\n';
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
  write('rulekite.jsonc', optIn);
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

  it.each([undefined, '{}', '{"hooks":{"autoInstall":false}}'])('requires explicit opt-in %#', value => {
    if (value === undefined) rmSync(file('rulekite.jsonc'));
    else write('rulekite.jsonc', value);
    expect(run()).toEqual({ status: 0, output: '' });
    expect(existsSync(file(hook))).toBe(false);
  });

  it('warns and skips automatic setup when the tracked config name uses the wrong case', () => {
    const oid = git('hash-object', '-w', 'rulekite.jsonc').toString().trim();
    git('update-index', '--add', '--cacheinfo', '100644,' + oid + ',RuleKite.jsonc');
    expect(run()).toMatchObject({
      status: 0, output: expect.stringMatching(/skipping automatic setup.*RuleKite\.jsonc.*exactly rulekite\.jsonc/),
    });
    expect(existsSync(file(hook))).toBe(false);
  });

  it('requires a direct development dependency', () => {
    write('package.json', JSON.stringify({ devDependencies: { lefthook: '2.3.3' } }));
    expect(run().status).toBe(0);
    expect(existsSync(file(hook))).toBe(false);
  });

  it.each([
    '{', '{"hooks":{"autoInstall":"true"}}',
    '{"hooks":{"autoInstall":true},"files":{"exclude":["src/{ui,lib/**"]}}',
  ])('warns without installing on invalid config %#', value => {
    write('rulekite.jsonc', value);
    expect(run()).toMatchObject({ status: 0, output: expect.stringContaining('skipping automatic setup') });
    expect(existsSync(file(hook))).toBe(false);
  });

  it('requests manual migration without applying legacy settings or breaking dependency installation', () => {
    const pkg = JSON.stringify({ ...manifest, rulekite: { autoInstall: true } });
    write('package.json', pkg);
    rmSync(file('rulekite.jsonc'));
    expect(run()).toMatchObject({ status: 0, output: expect.stringMatching(/package\.json.*rulekite\.jsonc/) });
    expect(read('package.json')).toBe(pkg);
    expect(existsSync(file('rulekite.jsonc'))).toBe(false);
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
    expect(read('rulekite.jsonc')).toBe(optIn);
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
    write('node_modules/incomplete/schema.json', '{}');
    write('node_modules/incomplete/package.json', JSON.stringify({ name: 'rulekite', version, type: 'module' }));
    rmSync(file('node_modules/rulekite'), { recursive: true });
    renameSync(incomplete, file('node_modules/rulekite'));
    const script = file('node_modules/rulekite/dist/install.mjs');
    writeFileSync(script, readFileSync(installer));
    symlinkSync(join(root, 'node_modules'), file('node_modules/rulekite/node_modules'), 'junction');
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
