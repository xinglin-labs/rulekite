import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../', import.meta.url));
const cli = join(root, 'dist/cli.mjs');
const base = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
const env = {
  ...base, GIT_CONFIG_GLOBAL: '', GIT_CONFIG_NOSYSTEM: '1', CI: '', NODE_ENV: 'development',
  HUSKY: '', RULEKITE: '',
};
let cwd: string;
const path = (name: string) => join(cwd, name);
const hook = '.git/hooks/pre-commit';
const husky = '.husky/pre-commit';
const command = './node_modules/.bin/rulekite check --staged';
const version: string = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
const local = { devDependencies: { rulekite: version }, packageManager: 'npm@11.0.0' };
const write = (name: string, source: string) => writeFileSync(path(name), source);
const read = (name: string) => readFileSync(path(name), 'utf8');
const manifest = (pkg: object) => write('package.json', JSON.stringify(pkg));
const git = (...args: string[]) => execFileSync('git', args, { cwd, env });

function run(args: string[], options = {}) {
  const result = spawnSync(process.execPath, [cli, ...args], {
    env: { ...env, ...options }, cwd, input: 'yes\n', encoding: 'utf8', timeout: 10000,
  });
  if (result.error) throw result.error;
  return { status: result.status, output: result.stdout + result.stderr };
}

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'rulekite doctor '));
  env.GIT_CONFIG_GLOBAL = path('no-gitconfig');
  git('init', '-q');
  manifest(local);
  mkdirSync(path('node_modules/.bin'), { recursive: true });
  writeFileSync(path('node_modules/.bin/rulekite'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  symlinkSync(root, path('node_modules/rulekite'), 'junction');
});

afterEach(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }));

describe('doctor', () => {
  it('only repairs a missing native hook when asked, without changing the project', () => {
    const before = git('status', '--porcelain');
    expect(run(['doctor'])).toMatchObject({ status: 1, output: expect.stringContaining('doctor --fix') });
    expect(existsSync(path(hook))).toBe(false);
    expect(run(['doctor', '--fix']).status).toBe(0);
    expect(read(hook)).toContain('Managed by RuleKite');
    expect(run(['doctor']).status).toBe(0);
    expect(git('status', '--porcelain')).toEqual(before);
    expect(read('package.json')).toBe(JSON.stringify(local));
  });

  it('rejects a misspelled working copy without applying it to staged checks', () => {
    const name = 'RuleKite.jsonc';
    const source = '{"rules":{"max-file-lines":{"options":{"max":1}}}}';
    write(name, source);
    const output = expect.stringMatching(/RuleKite\.jsonc.*exactly rulekite\.jsonc/);
    expect(run(['init'])).toMatchObject({ status: 2, output });
    expect(run(['doctor', '--fix'])).toMatchObject({ status: 1, output });
    expect(existsSync(path(hook))).toBe(false);
    expect(read(name)).toBe(source);
    expect(run(['check', '--staged']).status).toBe(0);
    git('add', '-N', name);
    expect(run(['check', '--staged']).status).toBe(0);
  });

  it('checks the exact Git spelling even if the working copy has been corrected', () => {
    git('config', 'core.ignorecase', 'false');
    write('rulekite.jsonc', '{"rules":{"max-file-lines":{"options":{"max":1}}}}');
    write('index.ts', 'const a = 1;\nconst b = 2;\n');
    git('add', 'index.ts');
    const oid = git('hash-object', '-w', 'rulekite.jsonc').toString().trim();
    git('update-index', '--add', '--cacheinfo', '100644,' + oid + ',RULEKITE.JSONC');
    const output = expect.stringMatching(/RULEKITE\.JSONC.*exactly rulekite\.jsonc/);
    expect(run(['init', '--dry-run'])).toMatchObject({ status: 2, output });
    expect(run(['doctor', '--fix'])).toMatchObject({ status: 1, output });
    expect(run(['check', '--staged'])).toMatchObject({ status: 2, output });
    git('update-index', '--add', '--cacheinfo', '100644,' + oid + ',rulekite.jsonc');
    expect(run(['check', '--staged'])).toMatchObject({ status: 2, output });
    git('update-index', '--force-remove', 'RULEKITE.JSONC');
    expect(run(['check', '--staged'])).toMatchObject({
      status: 1, output: expect.stringContaining('max-file-lines'),
    });
  });

  it('checks the working copy of rulekite.jsonc even when a different config is staged', () => {
    write('rulekite.jsonc', '{}');
    git('add', 'rulekite.jsonc');
    const invalid = '{"rules":{"max-file-lines":{"options":{"max":0}}}}';
    write('rulekite.jsonc', invalid);
    expect(run(['doctor', '--fix']).status).toBe(1);
    expect(existsSync(path(hook))).toBe(false);
    expect(read('rulekite.jsonc')).toBe(invalid);
    write('rulekite.jsonc', '{"rules":{"max-file-lines":{"options":{"max":50}}}}');
    expect(run(['doctor', '--fix']).status).toBe(0);
  });

  it('diagnoses invalid globs consistently before installing a hook or checking files', () => {
    write('rulekite.jsonc', '{"rules":{"max-file-lines":{"exclude":["ok/", "src/{ui,lib/**"]}}}');
    git('add', 'rulekite.jsonc');
    const output = expect.stringContaining('rules.max-file-lines.exclude[1]');
    expect(run(['doctor', '--fix'])).toMatchObject({ status: 1, output });
    expect(run(['init', '--dry-run'])).toMatchObject({ status: 2, output });
    expect(run(['check', '--staged'])).toMatchObject({ status: 2, output });
    expect(existsSync(path(hook))).toBe(false);
  });

  it('refuses legacy root configuration without migrating it', () => {
    const pkg = { ...local, rulekite: { exclude: ['generated/'] } };
    manifest(pkg);
    expect(run(['doctor', '--fix'])).toMatchObject({
      status: 1, output: expect.stringMatching(/package\.json.*rulekite\.jsonc/),
    });
    expect(read('package.json')).toBe(JSON.stringify(pkg));
    expect(existsSync(path('rulekite.jsonc'))).toBe(false);
    expect(existsSync(path(hook))).toBe(false);
  });

  it.each([['init', '--fix'], ['doctor', '--staged'], ['check', '--staged', '--fix'],
    ['doctor', '--auto-install'], ['doctor', '--dry-run'], ['setup', '--fix']])(
    'rejects invalid CLI combinations %#', (...args) => {
      expect(run(args).status).toBe(2);
      expect(existsSync(path(hook))).toBe(false);
    },
  );

  it.each(['custom', 'path', 'event', 'invalid', 'undeclared', 'missing', 'disabled', 'ci'])(
    'does not repair an unsafe project (%s)', scenario => {
      if (scenario === 'custom') write(hook, 'echo custom\n');
      if (scenario === 'path') git('config', 'core.hooksPath', '.custom');
      if (scenario === 'event') git('config', 'hook.other.event', 'pre-commit');
      if (scenario === 'invalid') write('rulekite.jsonc', '{"files":{"exclude":["../"]}}');
      if (scenario === 'undeclared') manifest({});
      if (scenario === 'missing') rmSync(path('node_modules/rulekite'), { recursive: true });
      const options = scenario === 'disabled' ? { RULEKITE: '0' } : scenario === 'ci' ? { CI: 'true' } : {};
      expect(run(['doctor', '--fix'], options).status).toBe(1);
      expect(existsSync(path('.custom/pre-commit'))).toBe(false);
      if (scenario === 'custom') expect(read(hook)).toBe('echo custom\n');
      else expect(existsSync(path(hook))).toBe(false);
    },
  );
});

describe('existing pre-commit managers', () => {
  it('appends once to a simple Husky file, preserving prior commands and CRLF', () => {
    const pkg = { ...local, scripts: { prepare: 'husky' } };
    manifest(pkg);
    mkdirSync(path('.husky'));
    const before = '# Keep this\r\nnpm test\r\nnpx lint-staged';
    write(husky, before);
    expect(run(['init', '--dry-run']).status).toBe(0);
    expect(read(husky)).toBe(before);
    expect(run(['doctor', '--fix']).status).toBe(1);
    expect(read(husky)).toBe(before);
    expect(run(['init']).output).toContain('Run the project Husky installer');
    expect(run(['init']).status).toBe(0);
    expect(read(husky)).toBe(before + '\r\n' + command + '\r\n');
    expect(read('package.json')).toBe(JSON.stringify(pkg));
    expect(run(['doctor', '--fix']).status).toBe(1);
    expect(existsSync(path(hook))).toBe(false);
  });

  it.each(['exit 0', 'exec npm test', 'if true; then\nnpm test\nfi', 'npm test || true',
    command + '\ngit add .', command + '\n' + command, 'cd src', 'set +e', 'npm run test \\'])(
    'leaves ambiguous Husky scripts untouched %#', script => {
      mkdirSync(path('.husky'));
      write(husky, script);
      expect(run(['init']).status).toBe(2);
      expect(read(husky)).toBe(script);
      expect(existsSync(path(hook))).toBe(false);
    },
  );

  it.each(['.husky', husky])('refuses a linked %s', name => {
    mkdirSync(path('target'));
    if (name === husky) mkdirSync(path('.husky'));
    symlinkSync(path('target'), path(name), 'junction');
    expect(run(['init']).status).toBe(2);
    expect(existsSync(path('target/pre-commit'))).toBe(false);
  });

  it.each([
    { ...local, scripts: { prepare: 'lefthook install' } },
    { ...local, scripts: { postinstall: 'pnpm exec lefthook install' } },
    { ...local, devDependencies: { ...local.devDependencies, lefthook: '2' } },
    { ...local, dependencies: { '@evilmartians/lefthook': '1' } },
  ])('leaves hook setup to the existing installer without a config file %#', pkg => {
    manifest(pkg);
    const output = expect.stringMatching(/rulekite check --staged.*manually/);
    expect(run(['init'])).toMatchObject({ status: 2, output });
    expect(run(['doctor', '--fix'])).toMatchObject({ status: 1, output });
    expect(run(['setup'])).toMatchObject({ status: 0, output: expect.stringContaining('skipping') });
    expect(read('package.json')).toBe(JSON.stringify(pkg));
    expect(existsSync(path('lefthook.yml'))).toBe(false);
    expect(existsSync(path('rulekite.jsonc'))).toBe(false);
    expect(existsSync(path(hook))).toBe(false);
    expect(run(['check', '--staged']).status).toBe(0);
  });

  it('rejects competing automatic installation in the working config before editing a Husky hook', () => {
    manifest({ ...local, scripts: { prepare: 'husky' } });
    mkdirSync(path('.husky'));
    write('rulekite.jsonc', '{"hooks":{"autoInstall":true}}');
    expect(run(['init']).status).toBe(2);
    expect(run(['doctor', '--fix']).status).toBe(1);
    expect(existsSync(path(husky))).toBe(false);
    expect(existsSync(path(hook))).toBe(false);
  });

  it('never enables a second installer when using an external manager', () => {
    manifest({ ...local, packageManager: 'pnpm@12.14.0', scripts: { prepare: 'husky' } });
    mkdirSync(path('.husky'));
    expect(run(['init', '--auto-install']).status).toBe(2);
    expect(existsSync(path(husky))).toBe(false);
    expect(run(['init']).status).toBe(0);
    expect(read(husky)).toBe(command + '\n');
    expect(read('package.json')).not.toContain('autoInstall');
    expect(JSON.parse(read('rulekite.jsonc'))).toEqual({ $schema: './node_modules/rulekite/schema.json' });
    expect(read('pnpm-workspace.yaml')).toBe('allowBuilds:\n  rulekite: false\n');
  });
});
