import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';

// Test the unpublished package with registry build permissions. pnpm treats file: overrides differently.
export async function withRegistry(archive, manifest, verify) {
  const body = readFileSync(archive);
  const integrity = 'sha512-' + createHash('sha512').update(body).digest('base64');
  const { version } = manifest;
  const server = createServer((request, response) => {
    if (request.url === '/rulekite') {
      const dist = { tarball: registry + 'rulekite/-/rulekite.tgz', integrity };
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({
        name: 'rulekite', 'dist-tags': { latest: version },
        time: { [version]: '2025-01-01T00:00:00.000Z' },
        versions: { [version]: { ...manifest, dist } },
      }));
    } else if (request.url === '/rulekite/-/rulekite.tgz') {
      response.setHeader('content-type', 'application/octet-stream');
      response.end(body);
    } else {
      response.writeHead(302, { location: 'https://registry.npmjs.org' + request.url });
      response.end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const registry = 'http://127.0.0.1:' + server.address().port + '/';
  try {
    await verify(registry);
  } finally {
    server.close();
  }
}

export async function checkInit(run, base, manifest, environment, registry, requested) {
  const root = join(base, 'pnpm-' + (requested ?? 'default'));
  const seed = join(root, 'seed');
  mkdirSync(seed, { recursive: true });
  const env = {
    ...environment, CI: '', LEFTHOOK: '', NODE_ENV: 'development',
    npm_config_registry: registry, pnpm_config_registry: registry,
    XDG_CACHE_HOME: join(root, 'cache'), pnpm_config_cache_dir: join(root, 'cache'),
    pnpm_config_store_dir: join(root, 'store'),
  };
  const exec = async (cwd, command, args, options) =>
    (await run(command, args, { cwd, env, ...options })).output;
  const pnpm = (cwd, args, options) => exec(cwd, 'pnpm', args, options);
  const git = (cwd, args, options) => exec(cwd, 'git', args, options);
  const version = (await run('pnpm', ['--version'], { cwd: seed, env })).stdout.trim();
  if (requested) assert.equal(version, requested);
  const [major, minor] = version.split('.').map(Number);
  const auto = major > 12 || (major === 12 && minor >= 14);
  const scripts = {
    prepare: 'echo previous-prepare > prepare.txt',
    postinstall: 'echo previous-postinstall > postinstall.txt',
  };
  const source = JSON.stringify({ name: 'demo', private: true, packageManager: 'pnpm@' + version, scripts }) + '\n';
  const dlx = ['dlx', 'rulekite@' + manifest.version, 'init'];
  const hook = dir => join(dir, '.git/hooks/pre-commit');
  const lock = ['install', '--frozen-lockfile'];
  async function clone(name) {
    await git(root, ['clone', '-q', 'seed', name]);
    const copy = join(root, name);
    assert.ok(!existsSync(hook(copy)));
    return copy;
  }

  console.log('Testing pnpm ' + version + ' with ' + (auto ? 'automatic' : 'prepare') + ' installation.');
  await git(seed, ['init', '-q']);
  const pkg = join(seed, 'package.json');
  writeFileSync(pkg, source);
  writeFileSync(join(seed, 'pnpm-workspace.yaml'), 'storeDir: ../store\n');
  writeFileSync(join(seed, 'lefthook.yml'), 'pre-commit:\n  jobs:\n    - name: prior\n      run: echo prior-hook\n');
  assert.match(await pnpm(seed, dlx, { input: 'n\n' }), /Cancelled/);
  assert.equal(readFileSync(pkg, 'utf8'), source);
  assert.ok(!existsSync(join(seed, 'node_modules')));
  assert.ok(!existsSync(hook(seed)));

  assert.match(await pnpm(seed, dlx, { input: 'yes\n' }), /RuleKite is ready/);
  const installed = JSON.parse(readFileSync(pkg, 'utf8'));
  assert.equal(installed.devDependencies.rulekite, manifest.version);
  assert.ok(installed.devDependencies.lefthook);
  if (auto) {
    assert.deepEqual(installed.scripts, scripts);
    assert.equal(installed.rulekite.autoInstall, true);
  } else {
    assert.ok(installed.scripts.prepare.startsWith(scripts.prepare + ' && '));
  }
  assert.match(await pnpm(seed, dlx), /already configured/);
  assert.ok(existsSync(hook(seed)));
  const author = ['-c', 'user.name=Test Author', '-c', 'user.email=test@example.invalid'];
  await git(seed, ['add', 'package.json', 'lefthook.yml', 'pnpm-workspace.yaml', 'pnpm-lock.yaml']);
  await git(seed, [...author, 'commit', '-q', '-m', 'Configure hooks']);

  const cwd = await clone('second checkout');
  await pnpm(cwd, lock);
  assert.match(readFileSync(join(cwd, 'prepare.txt'), 'utf8'), /previous-prepare/);
  assert.match(readFileSync(join(cwd, 'postinstall.txt'), 'utf8'), /previous-postinstall/);
  assert.ok(existsSync(hook(cwd)));
  const annotated = readFileSync(hook(cwd), 'utf8').replace('#!/bin/sh', '#!/bin/sh\n# preserve this comment');
  writeFileSync(hook(cwd), annotated);
  await pnpm(cwd, ['exec', 'rulekite', 'setup']);
  assert.equal(readFileSync(hook(cwd), 'utf8'), annotated);
  await pnpm(cwd, ['exec', 'lefthook', 'check-install']);

  writeFileSync(join(cwd, 'demo.ts'), '// ok\n'.repeat(500));
  await git(cwd, ['add', 'demo.ts']);
  const commit = await git(cwd, [...author, 'commit', '-m', 'Initial files']);
  assert.match(commit, /prior-hook/);
  assert.match(commit, /No violations/);
  writeFileSync(join(cwd, 'demo.ts'), '// ok\n'.repeat(501));
  await git(cwd, ['add', 'demo.ts']);
  assert.match(await git(cwd, [...author, 'commit', '-m', 'Over limit'], { status: 1 }), /RK001[\s\S]*501 lines/);

  const prod = await clone('production');
  await pnpm(prod, [...lock, '--prod']);
  assert.ok(!existsSync(join(prod, 'node_modules/rulekite')));
  assert.ok(!existsSync(hook(prod)));
  if (!auto) {
    assert.match(await pnpm(seed, [...dlx, '--auto-install'], { input: 'yes\n' }), /RuleKite is ready/);
    const migrated = JSON.parse(readFileSync(pkg, 'utf8'));
    assert.deepEqual(migrated.scripts, scripts);
    assert.equal(migrated.rulekite.autoInstall, true);
    await git(seed, [...author, 'commit', '-am', 'Migrate to automatic installation']);
    const copy = await clone('migrated');
    await pnpm(copy, lock);
    assert.ok(existsSync(hook(copy)));
  } else {
    const broken = await clone('invalid');
    writeFileSync(join(broken, 'lefthook.yml'), 'pre-commit: [broken');
    assert.match(await pnpm(broken, lock, { status: 1 }), /YAML|validate/i);
    assert.ok(!existsSync(hook(broken)));
    await git(broken, ['restore', 'lefthook.yml']);
    await pnpm(broken, lock);
    assert.ok(existsSync(hook(broken)));
  }
  console.log('Verified pnpm dlx preview, setup, fresh clone, production and real pre-commit checks.');
}
