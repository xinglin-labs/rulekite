import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const author = ['-c', 'user.name=Test Author', '-c', 'user.email=test@example.invalid'];

export async function checkCommits(git, cwd, managed = false) {
  const file = join(cwd, 'demo.ts');
  const mode = join(cwd, 'prior-mode');
  const stage = async count => {
    writeFileSync(file, '// test\n'.repeat(count));
    await git(cwd, ['add', 'demo.ts']);
  };
  const commit = (message, status = 0) => git(cwd, [...author, 'commit', '-m', message], { status });
  await stage(500);
  assert.match(await commit('At limit'), /No violations/);
  await stage(501);
  assert.match(await commit('Over limit', 1), /RuleKite \[error\] max-file-lines[\s\S]*501 lines/);
  await stage(499);
  writeFileSync(file, '// unstaged\n'.repeat(503));
  assert.match(await commit('Partial staging'), /No violations/);
  assert.equal((await git(cwd, ['show', 'HEAD:demo.ts'])).replaceAll('\r\n', '\n'), '// test\n'.repeat(499));
  assert.equal(readFileSync(file, 'utf8'), '// unstaged\n'.repeat(503));

  mkdirSync(join(cwd, 'Bad Folder'));
  writeFileSync(join(cwd, 'Bad Folder', 'My Logo.svg'), '<svg/>');
  await git(cwd, ['add', 'Bad Folder']);
  const invalid = await commit('Add invalid directory', 1);
  assert.match(invalid, /RuleKite \[error\] lowercase-directories[\s\S]*"Bad Folder":/);
  await git(cwd, ['mv', 'Bad Folder', 'good_folder']);
  assert.match(await commit('Fix directory only'), /No violations/);

  if (managed) {
    await stage(500);
    writeFileSync(mode, 'reject');
    assert.match(await commit('Previous check failed', 1), /prior-hook-rejected/);
    writeFileSync(mode, 'restage');
    assert.match(await commit('Prior job changed the index', 1), /RuleKite \[error\] max-file-lines[\s\S]*501 lines/);
  }
}

export async function checkManagers(run, base, environment, archive) {
  const env = {
    ...environment, CI: '', LEFTHOOK: '', HUSKY: '', RULEKITE: '', NODE_ENV: 'development',
    XDG_CONFIG_HOME: join(base, 'config'),
  };
  const exec = async (cwd, command, args, options) => (await run(command, args, { cwd, env, ...options })).output;
  const git = (cwd, args, options) => exec(cwd, 'git', args, options);
  for (const [manager, version] of [['husky', '9.1.7'], ['lefthook', '2.3.3']]) {
    const husky = manager === 'husky';
    const cwd = join(base, 'existing ' + manager);
    const config = join(cwd, husky ? '.husky/pre-commit' : 'lefthook.yml');
    const dispatcher = join(cwd, husky ? '.husky/_/pre-commit' : '.git/hooks/pre-commit');
    const file = join(cwd, 'package.json');
    const pkg = {
      name: 'existing-' + manager, private: true,
      scripts: { prepare: husky ? 'husky' : 'lefthook install' },
      devDependencies: { [manager]: version, rulekite: 'file:../' + archive },
    };
    const prior = husky ? 'node prior.cjs\n' : 'pre-commit:\n  jobs:\n    - name: prior\n      run: node prior.cjs\n';
    mkdirSync(cwd);
    await git(cwd, ['init', '-q']);
    writeFileSync(file, JSON.stringify(pkg) + '\n');
    if (husky) mkdirSync(join(cwd, '.husky'));
    writeFileSync(config, prior);
    writeFileSync(join(cwd, 'prior.cjs'), [
      "const fs = require('node:fs');",
      "if (!fs.existsSync('prior-mode')) process.exit(0);",
      "if (fs.readFileSync('prior-mode', 'utf8') === 'reject') {",
      "  console.error('prior-hook-rejected');",
      '  process.exit(1);',
      '}',
      "fs.appendFileSync('demo.ts', '// added by prior job\\n');",
      "require('node:child_process').execFileSync('git', ['add', 'demo.ts']);",
    ].join('\n'));

    await exec(cwd, 'npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund']);
    await exec(cwd, 'npm', ['run', 'prepare']);
    const original = readFileSync(dispatcher, 'utf8');
    const cli = (args, options) => exec(cwd, 'node', ['node_modules/rulekite/dist/cli.mjs', ...args], options);
    await cli(['init', '--dry-run']);
    assert.equal(readFileSync(config, 'utf8'), prior);
    await cli(['init'], { input: 'yes\n' });
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), pkg);
    const merged = readFileSync(config, 'utf8');
    assert.ok(merged.startsWith(prior));
    assert.match(merged, /rulekite check --staged/);
    await cli(['init']);
    assert.equal(readFileSync(config, 'utf8'), merged);
    await cli(['setup']);
    await cli(['doctor']);
    await cli(['doctor', '--fix']);
    assert.equal(readFileSync(dispatcher, 'utf8'), original);
    if (husky) assert.ok(!existsSync(join(cwd, '.git/hooks/pre-commit')));
    await checkCommits(git, cwd, true);

    unlinkSync(dispatcher);
    await cli(['doctor', '--fix'], { status: 1 });
    assert.ok(!existsSync(dispatcher));
    assert.equal(readFileSync(config, 'utf8'), merged);
    console.log('Verified ' + manager + '@' + version + ' with existing commands and real Git commits.');
  }
}
