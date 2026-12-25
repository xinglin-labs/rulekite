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
  devDependencies: { rulekite: '0.3.0', lefthook: '2.3.3' },
  rulekite: { autoInstall: true },
};
let repo: string;
const file = (path: string) => join(repo, path);
const read = (path: string) => readFileSync(file(path), 'utf8');
const write = (path: string, source: string) => writeFileSync(file(path), source);
const env = () => ({
  ...base, GIT_CONFIG_GLOBAL: file('global.gitconfig'), GIT_CONFIG_NOSYSTEM: '1',
  CI: '', LEFTHOOK: '', NODE_ENV: 'development', INIT_CWD: repo,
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
  write('lefthook.yml', config);
  mkdirSync(file('node_modules/lefthook/bin'), { recursive: true });
  symlinkSync(root, file('node_modules/rulekite'), 'junction');
  write('node_modules/lefthook/package.json', '{"name":"lefthook","version":"2.3.3"}');
  // Record lifecycle ordering without depending on a platform-specific Lefthook binary.
  write('node_modules/lefthook/bin/index.js', [
    "const fs = require('node:fs');",
    "fs.appendFileSync('calls', process.argv.slice(2).join(' ') + '\\n');",
    'if (process.argv[2] === process.env.FAIL_AT) process.exit(1);',
    'if (process.argv[2] === "install" && !process.env.NO_HOOK) {',
    '  const hook = ' + JSON.stringify('#!/bin/sh\ncall_lefthook()\n{\n  :\n}\ncall_lefthook run "pre-commit" "$@"\n') + ';',
    '  fs.writeFileSync(".git/hooks/pre-commit", hook, { mode: 0o755 });',
    '}',
  ].join('\n'));
});

afterEach(() => rmSync(repo, { recursive: true, force: true, maxRetries: 3 }));

describe('automatic installation scope', () => {
  it.each([
    { CI: 'true' }, { NODE_ENV: 'production' }, { LEFTHOOK: '0' }, { INIT_CWD: '' }, { INIT_CWD: '.' },
  ])('skips excluded environments %#', options => {
    expect(run(options).status).toBe(0);
    expect(existsSync(file('calls'))).toBe(false);
  });

  it.each([
    { devDependencies: manifest.devDependencies },
    { ...manifest, rulekite: { autoInstall: false } },
    { ...manifest, rulekite: { autoInstall: 'true' } },
    { ...manifest, devDependencies: { lefthook: '2.3.3' } },
  ])('requires explicit opt-in and direct development dependency %#', pkg => {
    write('package.json', JSON.stringify(pkg));
    expect(run().status).toBe(0);
    expect(existsSync(file('calls'))).toBe(false);
  });

  it('skips a temporary CLI even if the invoking project has opted in', () => {
    rmSync(file('node_modules/rulekite'), { recursive: true });
    mkdirSync(file('node_modules/rulekite'));
    write('node_modules/rulekite/package.json', '{"name":"rulekite","version":"0.3.0"}');
    expect(run().status).toBe(0);
    expect(existsSync(file('calls'))).toBe(false);
  });

  it('does not install in archives', () => {
    rmSync(file('.git'), { recursive: true });
    expect(run().status).toBe(0);
    expect(existsSync(file('calls'))).toBe(false);
  });
});

describe('strict installation', () => {
  it('validates and installs once, then verifies the existing hook', () => {
    renameSync(file('lefthook.yml'), file('.lefthook.yaml'));
    expect(run()).toEqual({ status: 0, output: '' });
    expect(run().status).toBe(0);
    expect(read('calls')).toBe('validate\ninstall pre-commit\ncheck-install\nvalidate\ncheck-install\n');
    expect(read('.lefthook.yaml')).toBe(config);
    expect(read('package.json')).toBe(JSON.stringify(manifest));
  });

  it.each(['validate', 'install', 'check-install'])('propagates %s failures', command => {
    const result = run({ FAIL_AT: command });
    expect(result.status).toBe(2);
    expect(result.output).toContain(command);
  });

  it('detects a missing hook even when the installer returns success', () => {
    expect(run({ NO_HOOK: '1' }).status).toBe(2);
    expect(existsSync(file(hook))).toBe(false);
  });

  it.each(['pre-commit: [broken', 'pre-commit: { jobs: [] }', config + '      skip: true\n'])(
    'rejects invalid or missing checks without editing the config %#', source => {
      write('lefthook.yml', source);
      expect(run().status).toBe(2);
      expect(read('lefthook.yml')).toBe(source);
      expect(existsSync(file('calls'))).toBe(false);
    },
  );

  it('requires a directly declared Lefthook on opted-in installs', () => {
    write('package.json', JSON.stringify({ ...manifest, devDependencies: { rulekite: '0.3.0' } }));
    expect(run().status).toBe(2);
    expect(existsSync(file('calls'))).toBe(false);
  });

  it('reports a custom hook instead of replacing it', () => {
    write(hook, 'custom');
    expect(run().status).toBe(2);
    expect(read(hook)).toBe('custom');
    expect(existsSync(file('calls'))).toBe(false);
  });

  it('respects a configured hooks path', () => {
    git('config', 'core.hooksPath', '.custom');
    expect(run().status).toBe(2);
    expect(existsSync(file('calls'))).toBe(false);
  });

  it.each(['.git/hooks', 'node_modules/lefthook/bin', '.config'])('rejects redirected %s', path => {
    if (path === '.config') {
      mkdirSync(file('linked'));
      renameSync(file('lefthook.yml'), file('linked/lefthook.yml'));
    } else {
      renameSync(file(path), file('linked'));
    }
    symlinkSync(file('linked'), file(path), 'junction');
    expect(run().status).toBe(2);
    expect(existsSync(file('calls'))).toBe(false);
  });
});
