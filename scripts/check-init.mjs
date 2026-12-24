import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

export function checkInit(archive, version, environment) {
  // Use the packed build for both dlx and the consumer, before publication.
  const cwd = join(dirname(archive), 'consumer');
  mkdirSync(cwd);
  const env = { ...environment, CI: '', LEFTHOOK: '', NODE_ENV: 'development' };
  const file = path => join(cwd, path);
  function run(cmd, args, input = '', status = 0) {
    const result = spawnSync(cmd, args, { cwd, env, input, encoding: 'utf8', timeout: 90000 });
    if (result.error) throw result.error;
    const output = result.stdout + result.stderr;
    assert.equal(result.status, status, output);
    return output;
  }

  run('git', ['init', '-q']);
  run('git', ['config', 'user.name', 'Test Author']);
  run('git', ['config', 'user.email', 'test@example.invalid']);
  const pkg = '{"name":"demo","private":true,"scripts":{"prepare":"echo previous-prepare"}}\n';
  writeFileSync(file('package.json'), pkg);
  writeFileSync(file('pnpm-workspace.yaml'),
    'overrides:\n  rulekite@' + version + ': file:../' + basename(archive) + '\n');
  writeFileSync(file('lefthook.yml'), 'pre-commit:\n  jobs:\n    - name: prior\n      run: echo prior-hook\n');
  const dlx = ['dlx', 'file:' + archive, 'init'];

  const rejected = run('pnpm', dlx, 'n\n');
  assert.match(rejected, /Cancelled/);
  assert.equal(readFileSync(file('package.json'), 'utf8'), pkg);
  assert.equal(existsSync(file('node_modules')), false);

  const approved = run('pnpm', dlx, 'yes\n');
  assert.match(approved, /RuleKite is ready/);
  const installed = JSON.parse(readFileSync(file('package.json'), 'utf8'));
  assert.equal(installed.devDependencies.rulekite, version);
  assert.ok(installed.devDependencies.lefthook);
  assert.match(installed.scripts.prepare, /^echo previous-prepare && /);
  assert.match(run('pnpm', dlx), /already configured/);
  assert.ok(existsSync(file('.git/hooks/pre-commit')));

  // Simulate a second checkout with a warm dependency cache.
  rmSync(file('node_modules'), { recursive: true, force: true });
  rmSync(file('.git/hooks/pre-commit'));
  const install = run('pnpm', ['install', '--frozen-lockfile']);
  assert.match(install, /previous-prepare/);
  assert.ok(existsSync(file('.git/hooks/pre-commit')));
  const hook = file('.git/hooks/pre-commit');
  const annotated = readFileSync(hook, 'utf8').replace('#!/bin/sh', '#!/bin/sh\n# preserve this comment');
  writeFileSync(hook, annotated);
  run('pnpm', ['exec', 'rulekite', 'setup']);
  assert.equal(readFileSync(hook, 'utf8'), annotated);
  run('pnpm', ['exec', 'lefthook', 'check-install']);

  writeFileSync(file('demo.ts'), '// ok\n'.repeat(500));
  run('git', ['add', 'demo.ts', 'package.json', 'lefthook.yml', 'pnpm-workspace.yaml', 'pnpm-lock.yaml']);
  const commit = run('git', ['commit', '-m', 'Initial files']);
  assert.match(commit, /prior-hook/);
  assert.match(commit, /No violations/);
  writeFileSync(file('demo.ts'), '// ok\n'.repeat(501));
  run('git', ['add', 'demo.ts']);
  assert.match(run('git', ['commit', '-m', 'Over limit'], '', 1), /RK001[\s\S]*501 lines/);
  console.log('Verified pnpm dlx preview, setup, reinstall and real pre-commit checks.');
}
