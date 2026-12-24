import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { devNull, tmpdir } from 'node:os';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkInit } from './check-init.mjs';

const cwd = mkdtempSync(join(tmpdir(), 'rulekite-package-'));
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
env.GIT_CONFIG_GLOBAL = devNull;
env.GIT_CONFIG_NOSYSTEM = '1';

function checkStagedFile(lines, expectedStatus, expectedOutput) {
  writeFileSync(join(cwd, 'example.ts'), '// line\n'.repeat(lines));
  execFileSync('git', ['add', 'example.ts'], { cwd, env });
  const result = spawnSync(join(cwd, 'node_modules/.bin/rulekite'), ['check', '--staged'], {
    cwd, env, encoding: 'utf8',
  });
  if (result.error) throw result.error;
  const output = result.stdout + result.stderr;
  assert.equal(result.status, expectedStatus, output);
  assert.match(output, expectedOutput);
}

try {
  // Exercise the actual prepack build and the installed executable in isolation.
  const result = execFileSync('npm', ['pack', '--json', '--foreground-scripts=false', '--pack-destination', cwd], {
    encoding: 'utf8',
  });
  const [pkg] = JSON.parse(result);
  const files = pkg.files.map(file => file.path).sort();
  assert.deepEqual(files, ['LICENSE', 'README.md', 'dist/cli.mjs', 'dist/prepare.mjs', 'package.json']);

  writeFileSync(join(cwd, 'package.json'), '{"name":"package-test","private":true}\n');
  execFileSync('npm', [
    'install', '--ignore-scripts', '--no-fund', '--no-audit', '--no-save', join(cwd, pkg.filename),
  ], { cwd, env, stdio: 'inherit' });

  const installed = join(cwd, 'node_modules/rulekite');
  const manifest = JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8'));
  assert.equal(manifest.name, 'rulekite');
  assert.equal(manifest.version, pkg.version);
  assert.equal(manifest.license, 'MIT');
  assert.equal(manifest.bin.rulekite, 'dist/cli.mjs');
  assert.equal(readFileSync(join(installed, 'LICENSE'), 'utf8'), readFileSync('LICENSE', 'utf8'));

  execFileSync('git', ['init', '-q'], { cwd, env });
  checkStagedFile(500, 0, /1 staged file checked/);
  checkStagedFile(501, 1, /RK001[\s\S]*501 lines/);
  console.log('Verified ' + pkg.id + ' contents, installation and staged checks.');
  checkInit(join(cwd, pkg.filename), pkg.version, env);
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
