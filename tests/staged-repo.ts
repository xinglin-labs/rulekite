import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach } from 'vitest';

const bin = fileURLToPath(new URL('../dist/cli.mjs', import.meta.url));

export function useStagedRepo() {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  env.GIT_CONFIG_NOSYSTEM = '1';
  let cwd: string;

  function git(...args: string[]) {
    return execFileSync('git', args, { cwd, env, encoding: 'utf8' });
  }

  // Write names directly to the index so the same tests work on case-insensitive file systems.
  function stage(path: string, contents = '', mode = '100644') {
    const oid = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd, env, input: contents, encoding: 'utf8' });
    git('update-index', '--add', '--cacheinfo', mode + ',' + oid.trim() + ',' + path);
  }

  function check(traceFile?: string) {
    const result = spawnSync(process.execPath, [bin, 'check', '--staged'], {
      cwd: join(cwd, 'src'), encoding: 'utf8',
      env: traceFile ? { ...env, GIT_TRACE2_EVENT: traceFile } : env,
    });
    if (result.error) throw result.error;
    return { status: result.status, output: result.stdout + result.stderr };
  }

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'rulekite staged '));
    env.GIT_CONFIG_GLOBAL = join(cwd, 'empty.gitconfig');
    git('init', '-q');
    git('config', 'user.name', 'Test Author');
    git('config', 'user.email', 'test@example.invalid');
    git('config', 'core.ignorecase', 'false');
    mkdirSync(join(cwd, 'src'));
  });

  afterEach(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }));

  return { git, stage, check, path: (name: string) => join(cwd, name) };
}
