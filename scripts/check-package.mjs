import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { promisify } from 'node:util';
import { checkInit, withRegistry } from './check-init.mjs';
import { checkManagers } from './check-hooks.mjs';

const execute = promisify(execFile);
const cwd = mkdtempSync(join(realpathSync(tmpdir()), 'rulekite-package-'));
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !/^PATH$|^GIT_|^npm_(execpath|config_user_agent|lifecycle_event)$/i.test(key)));
env.PATH = process.env.PATH;
env.GIT_CONFIG_GLOBAL = join(cwd, 'empty.gitconfig');
env.GIT_CONFIG_NOSYSTEM = '1';

async function run(command, args, { input = '', status = 0, ...options } = {}) {
  // On Windows npm, pnpm and the installed bin use .cmd shims. Keep paths in cwd/env.
  if (process.platform === 'win32' && command !== 'git') {
    assert.ok([command, ...args].every(value => /^[a-zA-Z0-9@./_=-]+$/.test(value)));
    args = ['/d', '/c', command, ...args];
    command = 'cmd.exe';
  }
  const result = execute(command, args, { cwd, env, timeout: 120000, ...options });
  // Git can exit before a zero-byte write completes on Linux.
  result.child.stdin.end(input || undefined);
  const { stdout, stderr, code = 0 } = await result.catch(error => {
    if (typeof error.code !== 'number') throw error;
    return error;
  });
  assert.equal(code, status, [command, ...args].join(' ') + '\n' + stdout + stderr);
  return { stdout, output: stdout + stderr };
}

async function checkStagedFile(lines, status, pattern) {
  writeFileSync(join(cwd, 'example.ts'), '// line\n'.repeat(lines));
  await run('git', ['add', 'example.ts']);
  await checkIndex(status, pattern);
}

async function checkIndex(status, pattern) {
  const bin = process.platform === 'win32' ? 'rulekite' : './node_modules/.bin/rulekite';
  const { output } = await run(bin, ['check', '--staged'], {
    status, env: { ...env, PATH: join(cwd, 'node_modules/.bin') + delimiter + env.PATH },
  });
  assert.match(output, pattern);
}

async function consumerEnvironment(version) {
  assert.match(version, /^\d+\.\d+\.\d+$/);
  const tool = join(cwd, 'tool-' + version);
  mkdirSync(tool);
  writeFileSync(join(tool, 'package.json'), '{"private":true,"allowScripts":{"pnpm":true}}\n');
  await run('npm', ['install', '--no-fund', '--no-audit', 'pnpm@' + version], { cwd: tool });
  return { ...env, PATH: join(tool, 'node_modules/.bin') + delimiter + env.PATH };
}

try {
  const { stdout } = await run('npm', ['pack', '--json', '--foreground-scripts=false'], {
    cwd: process.cwd(), env: { ...process.env, npm_config_pack_destination: cwd },
  });
  const [pkg] = JSON.parse(stdout);
  const files = pkg.files.map(file => file.path).sort();
  assert.deepEqual(files, ['LICENSE', 'README.md', 'dist/cli.mjs', 'dist/install.mjs', 'dist/prepare.mjs', 'package.json', 'schema.json']);

  writeFileSync(join(cwd, 'package.json'), '{"name":"package-test","private":true}\n');
  await run('npm', ['install', '--ignore-scripts', '--no-fund', '--no-audit', '--no-save', './' + pkg.filename]);
  const installed = join(cwd, 'node_modules/rulekite');
  const manifest = JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8'));
  assert.equal(manifest.name, 'rulekite');
  assert.equal(manifest.version, pkg.version);
  assert.equal(manifest.license, 'MIT');
  for (const key of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
    assert.equal(manifest[key]?.lefthook, undefined);
    assert.equal(manifest[key]?.husky, undefined);
  }
  assert.equal(manifest.bin.rulekite, 'dist/cli.mjs');
  assert.equal(readFileSync(join(installed, 'LICENSE'), 'utf8'), readFileSync('LICENSE', 'utf8'));

  assert.equal(readFileSync(join(installed, 'schema.json'), 'utf8'), readFileSync('schema.json', 'utf8'));
  await run('git', ['init', '-q']);
  await checkStagedFile(500, 0, /1 staged file checked/);
  await checkStagedFile(501, 1, /RuleKite \[error\] max-file-lines[\s\S]*501 lines/);
  const config = join(cwd, 'rulekite.jsonc');
  writeFileSync(config, '{"rules":{"max-file-lines":{"level":"warn","options":{"max":1}}}}');
  await run('git', ['add', 'rulekite.jsonc']);
  writeFileSync(config, '{}');
  await checkStagedFile(3, 0, /RuleKite \[warn\] max-file-lines[\s\S]*3 lines \(\+2\)/);
  writeFileSync(join(cwd, 'card.tsx'), 'export default <button><button /></button>;');
  await run('git', ['add', 'card.tsx']);
  await checkIndex(1, /RuleKite \[error\] invalid-html-nesting[\s\S]*<button> inside <button>/);
  console.log('Verified ' + pkg.id + ' contents, installation and staged checks.');
  await checkManagers(run, cwd, env, pkg.filename);
  await withRegistry(join(cwd, pkg.filename), manifest, async registry => {
    await checkInit(run, cwd, manifest, env, registry);
    for (const version of process.argv.slice(2)) {
      await checkInit(run, cwd, manifest, await consumerEnvironment(version), registry, version);
    }
  });
} finally {
  rmSync(cwd, { recursive: true, force: true, maxRetries: 4 });
}
