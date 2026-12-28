import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { configurePnpm } from '../src/init/pnpm.js';

const bin = fileURLToPath(new URL('../dist/cli.mjs', import.meta.url));
const base = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
const env = { ...base, GIT_CONFIG_GLOBAL: '', GIT_CONFIG_NOSYSTEM: '1',
  CI: '', NODE_ENV: 'development', RULEKITE: '', npm_config_user_agent: 'pnpm/11.9.0' };
let cwd: string;
const file = (path: string) => join(cwd, path);
const text = (path: string) => readFileSync(file(path), 'utf8');
const write = (path: string, value: string) => writeFileSync(file(path), value);
const git = (...args: string[]) => execFileSync('git', args, { cwd, env });
const original = '{"name":"demo","scripts":{"prepare":"echo before"}}\n';

function run(args = ['init'], input = '', options = {}) {
  const result = spawnSync(process.execPath, [bin, ...args], {
    cwd, input, env: { ...env, ...options }, encoding: 'utf8', timeout: 10000,
  });
  if (result.error) throw result.error;
  return { status: result.status, output: result.stdout + result.stderr };
}

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'rulekite-init-'));
  env.GIT_CONFIG_GLOBAL = file('empty.gitconfig');
  git('init', '-q');
  write('package.json', original);
});

afterEach(() => rmSync(cwd, { recursive: true, force: true }));

describe('init preview and confirmation', () => {
  it('warns before setup and on repeat runs until the ignored config is tracked', () => {
    write('.gitignore', '*.jsonc\n');
    write('package.json', '{"packageManager":"pnpm@12.29.0","devDependencies":{"rulekite":"1.0.0"}}\n');
    mkdirSync(file('node_modules'));
    symlinkSync(fileURLToPath(new URL('../', import.meta.url)), file('node_modules/rulekite'), 'junction');
    const warning = /Git ignores rulekite\.jsonc.*hook.*git add -f rulekite\.jsonc/i;
    const preview = run(['init', '--dry-run']);
    expect(preview).toMatchObject({ status: 0, output: expect.stringMatching(warning) });
    expect(existsSync(file('rulekite.jsonc'))).toBe(false);
    expect(run(['init'], 'yes\n')).toMatchObject({ status: 0, output: expect.stringMatching(warning) });
    expect(JSON.parse(text('rulekite.jsonc')).hooks.autoInstall).toBe(true);
    expect(text('.gitignore')).toBe('*.jsonc\n');
    expect(git('ls-files', '--', 'rulekite.jsonc').toString()).toBe('');
    expect(run().output).toMatch(warning);
    git('add', '-f', 'rulekite.jsonc');
    const tracked = run();
    expect(tracked.status).toBe(0);
    expect(tracked.output).toContain('already configured');
    expect(tracked.output).not.toContain('Git ignores');
  });

  it.each(['', 'n\n', '\n', 'maybe\n'])('does not write on rejection or EOF %#', input => {
    const { status, output } = run(['init'], input);
    expect(status).toBe(0);
    expect(output).toContain('+++ b/package.json');
    expect(output).toContain('+++ b/rulekite.jsonc');
    expect(output).toContain('./node_modules/rulekite/schema.json');
    expect(output).not.toContain('autoInstall');
    expect(output).not.toMatch(/lefthook/i);
    expect(output).toContain('Pre-commit manager: native');
    expect(output).toContain('+++ b/pnpm-workspace.yaml');
    expect(output).toContain('pnpm-lock.yaml');
    expect(output).toContain('echo before &&');
    expect(output.indexOf('Apply these changes?')).toBeGreaterThan(output.indexOf('+++ b/pnpm-workspace.yaml'));
    expect(output).toContain('Cancelled');
    expect(text('package.json')).toBe(original);
    expect(git('status', '--porcelain').toString()).toBe('?? package.json\n');
    expect(existsSync(file('.git/hooks/pre-commit'))).toBe(false);
  });

  it('hints at manual migration without rewriting the legacy manifest', () => {
    const legacy = '{"rulekite":{"autoInstall":true}}';
    write('package.json', legacy);
    expect(run(['init'], 'yes\n')).toMatchObject({
      status: 2, output: expect.stringMatching(/package\.json.*rulekite\.jsonc/),
    });
    expect(text('package.json')).toBe(legacy);
    expect(existsSync(file('rulekite.jsonc'))).toBe(false);
  });

  it('leaves an existing JSONC config untouched when installation settings do not change', () => {
    const source = '{\n  // Team limits\n  "rules": {"max-file-lines": {"options": {"max": 350}}},\n}\n';
    write('rulekite.jsonc', source);
    const result = run(['init', '--dry-run']);
    expect(result.status).toBe(0);
    expect(result.output).not.toContain('+++ b/rulekite.jsonc');
    expect(text('rulekite.jsonc')).toBe(source);
  });

  it('refuses invalid configuration before offering to edit any files', () => {
    write('rulekite.jsonc', '{"hooks":{"autoInstall":4}}');
    const result = run(['init'], 'yes\n');
    expect(result.status).toBe(2);
    expect(result.output).not.toContain('Apply these changes?');
    expect(text('package.json')).toBe(original);
    expect(text('rulekite.jsonc')).toBe('{"hooks":{"autoInstall":4}}');
  });

  it('supports a non-interactive preview without writing files', () => {
    const result = run(['init', '--dry-run'], 'yes\n', { CI: 'true' });
    expect(result.status).toBe(0);
    expect(result.output).toContain('+++ b/rulekite.jsonc');
    expect(result.output).not.toContain('Apply these changes?');
    expect(text('package.json')).toBe(original);
    expect(existsSync(file('rulekite.jsonc'))).toBe(false);
  });

  it.each([
    ['pnpm-lock.yaml', 'pnpm exec rulekite check --staged'],
    ['package-lock.json', 'npm exec --offline -- rulekite check --staged'],
    ['yarn.lock', 'yarn rulekite check --staged'],
  ])('detects %s', (lock, check) => {
    write(lock, '');
    expect(run(['init', '--dry-run']).output).toContain(check);
  });

  it('preserves unrelated dependencies when upgrading an old CLI', () => {
    const scripts = { prepare: 'rulekite setup' };
    const source = JSON.stringify({ devDependencies: { typescript: '5.9.3', rulekite: '0.1.0' }, scripts }) + '\n';
    write('package.json', source);
    const result = run(['init', '--dry-run']);
    const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    expect(result.status).toBe(0);
    expect(result.output).toContain('+' + JSON.stringify({ devDependencies: { typescript: '5.9.3', rulekite: version }, scripts }));
    expect(text('package.json')).toBe(source);
  });

  it('requires another review when a file changes while waiting for confirmation', async () => {
    const child = spawn(process.execPath, [bin, 'init'], { cwd, env, timeout: 4000 });
    const changed = '{"name":"edited"}\n';
    let output = '';
    child.stdout.on('data', chunk => {
      output += chunk;
      if (output.includes('Apply these changes?') && !child.stdin.writableEnded) {
        write('package.json', changed);
        child.stdin.end('yes\n');
      }
    });
    child.stderr.on('data', chunk => { output += chunk; });
    const [status] = await once(child, 'close');
    expect(status).toBe(2);
    expect(output).toContain('project changed');
    expect(text('package.json')).toBe(changed);
    expect(existsSync(file('rulekite.jsonc'))).toBe(false);
  });

  it('restores the files and lock after a failed installation', () => {
    const lock = 'existing lock\n';
    write('pnpm-lock.yaml', lock);
    if (process.platform === 'win32') {
      write('pnpm.cmd', '@echo changed > pnpm-lock.yaml\r\n@exit /b 1\r\n');
    } else {
      write('pnpm', '#!/bin/sh\necho changed > pnpm-lock.yaml\nexit 1\n');
      chmodSync(file('pnpm'), 0o755);
    }
    const result = run(['init'], 'yes\n', { PATH: cwd + delimiter + process.env.PATH });
    expect(result.status).toBe(2);
    expect(result.output).toContain('Check node_modules');
    expect(text('package.json')).toBe(original);
    expect(text('pnpm-lock.yaml')).toBe(lock);
    expect(existsSync(file('rulekite.jsonc'))).toBe(false);
    expect(existsSync(file('pnpm-workspace.yaml'))).toBe(false);
  });

  it('rolls back after concurrent edits while preserving user changes', () => {
    const config = 'allowBuilds:\n  sharp: true\n';
    write('pnpm-workspace.yaml', config);
    if (process.platform === 'win32') {
      write('pnpm.cmd', '@echo # edited>pnpm-workspace.yaml\r\n@exit /b 1\r\n');
    } else {
      write('pnpm', '#!/bin/sh\necho "# edited" > pnpm-workspace.yaml\nexit 1\n');
      chmodSync(file('pnpm'), 0o755);
    }
    const result = run(['init'], 'yes\n', { PATH: cwd + delimiter + process.env.PATH });
    expect(result.status).toBe(2);
    expect(result.output).toContain('Review pnpm-workspace.yaml manually');
    expect(text('package.json')).toBe(original);
    expect(text('pnpm-workspace.yaml').trim()).toBe('# edited');
    expect(existsSync(file('rulekite.jsonc'))).toBe(false);
    expect(existsSync(file('.git/hooks/pre-commit'))).toBe(false);
  });
});

describe('conflict handling and hook protection', () => {
  it.each(['echo done;', 'echo run # later', 'echo before\necho after', 'echo run &', 'rulekite setup && echo after'])(
    'leaves ambiguous prepare scripts intact in case %#', prepare => {
      const source = JSON.stringify({ scripts: { prepare } });
      write('package.json', source);
      const result = run(['init', '--dry-run']);
      expect(result.status).toBe(2);
      expect(result.output).toContain('scripts.prepare');
      expect(text('package.json')).toBe(source);
    },
  );

  it.each(['lefthook.yml', '.lefthook.yaml', '.config/lefthook.json'])('leaves %s for manual integration', path => {
    mkdirSync(file('.config'));
    const content = '{}\n';
    write(path, content);
    const result = run(['init'], 'yes\n');
    expect(result).toMatchObject({ status: 2, output: expect.stringMatching(/rulekite check --staged.*manually/) });
    expect(result.output).not.toContain('Apply these changes?');
    expect(text(path)).toBe(content);
    expect(text('package.json')).toBe(original);
    expect(existsSync(file('.git/hooks/pre-commit'))).toBe(false);
    expect(existsSync(file('rulekite.jsonc'))).toBe(false);
  });

  it.each(process.platform === 'win32' ? ['modified'] : ['modified', 'non-executable'])('preserves a %s hook with a Lefthook marker', kind => {
    const path = '.git/hooks/pre-commit';
    const script = '#!/bin/sh\ncall_lefthook()\n{\n  echo test\n}\ncall_lefthook run "pre-commit" "$@"\n';
    const source = kind === 'modified' ? script + 'echo custom\n' : script;
    write(path, source);
    chmodSync(file(path), kind === 'modified' ? 0o755 : 0o644);
    expect(run(['init', '--dry-run']).status).toBe(2);
    expect(run(['setup']).output).toContain('Preserving existing hooks');
    expect(text(path)).toBe(source);
  });

  it.each(['.husky', 'both', 'custom', 'hooksPath', 'symlink', 'invalid', 'duplicate', 'locks', 'toml'])(
    'does not overwrite %s', scenario => {
      if (scenario === '.husky') mkdirSync(file('.husky'));
      if (scenario === 'both') {
        mkdirSync(file('.husky'));
        write('lefthook.yml', '{}');
      }
      if (scenario === 'custom') write('.git/hooks/pre-commit', '#!/bin/sh\necho keep\n');
      if (scenario === 'hooksPath') git('config', 'core.hooksPath', '.my-hooks');
      if (scenario === 'symlink') {
        mkdirSync(file('linked'));
        symlinkSync(file('linked'), file('lefthook.yml'), 'junction');
      }
      if (scenario === 'invalid') write('lefthook.yml', 'pre-commit: [');
      if (scenario === 'duplicate') {
        write('lefthook.yaml', '{}');
        write('lefthook.yml', '{}');
      }
      if (scenario === 'locks') {
        write('pnpm-lock.yaml', '');
        write('package-lock.json', '{}');
      }
      if (scenario === 'toml') write('lefthook.toml', '');
      const before = git('status', '--porcelain').toString();
      const { output, status } = run(['init'], 'yes\n');
      expect(status).toBe(2);
      expect(output).not.toContain('Apply these changes?');
      expect(git('status', '--porcelain').toString()).toBe(before);
      expect(text('package.json')).toBe(original);
      if (scenario === 'custom') {
        expect(run(['setup']).status).toBe(0);
        expect(text('.git/hooks/pre-commit')).toContain('echo keep');
      }
    },
  );

  it.each([{ CI: 'true' }, { NODE_ENV: 'production' }, { RULEKITE: '0' }])(
    'skips installation in excluded environment %#', options => {
      const result = run(['setup'], '', options);
      expect(result.status).toBe(0);
      expect(result.output).toContain('skipping');
      expect(existsSync(file('.git/hooks/pre-commit'))).toBe(false);
    },
  );

  it('accepts a root with spaces and rejects a subdirectory even with a worktree override', () => {
    const nested = file('nested project');
    mkdirSync(nested);
    execFileSync('git', ['init', '-q'], { cwd: nested, env });
    write('nested project/package.json', original);
    const preview = (options: NodeJS.ProcessEnv) => spawnSync(process.execPath, [bin, 'init', '--dry-run'], {
      cwd: nested, env: { ...env, ...options }, encoding: 'utf8',
    });
    expect(preview({}).status).toBe(0);
    const outside = preview({ GIT_DIR: file('.git'), GIT_WORK_TREE: cwd });
    expect(outside.status).toBe(2);
    expect(outside.stderr).toContain('root of a Git repository');
  });

  it('requires a project at the Git root and skips setup in an archive', () => {
    rmSync(file('.git'), { recursive: true });
    expect(run(['init']).status).toBe(2);
    expect(run(['setup']).status).toBe(0);
  });

  it('preserves explicit build decisions and adds no second policy', () => {
    const legacy = 'onlyBuiltDependencies: [sharp]\n';
    expect(configurePnpm(legacy)).toBe(legacy);
    const existing = configurePnpm('allowBuilds:\n  lefthook: true\n');
    expect(existing).toContain('lefthook: true');
    expect(existing).toContain('rulekite: false');
    const policy = configurePnpm('allowBuilds:\n  sharp: true\n');
    expect(policy).toContain('sharp: true');
    expect(policy).not.toContain('lefthook:');
    expect(configurePnpm(policy)).toBe(policy);
  });
});
