import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { author, checkCommits } from './check-hooks.mjs';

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
    ...environment, CI: '', RULEKITE: '', NODE_ENV: 'development',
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
  const config = join(seed, 'rulekite.jsonc');
  const schema = './node_modules/rulekite/schema.json';
  writeFileSync(pkg, source);
  writeFileSync(join(seed, 'pnpm-workspace.yaml'), 'storeDir: ../store\n');
  assert.match(await pnpm(seed, dlx, { input: 'n\n' }), /Cancelled/);
  assert.equal(readFileSync(pkg, 'utf8'), source);
  assert.ok(!existsSync(config));
  assert.ok(!existsSync(join(seed, 'node_modules')));
  assert.ok(!existsSync(hook(seed)));

  assert.match(await pnpm(seed, dlx, { input: 'yes\n' }), /RuleKite is ready/);
  const installed = JSON.parse(readFileSync(pkg, 'utf8'));
  assert.deepEqual(installed.devDependencies, { rulekite: manifest.version });
  assert.ok(!Object.hasOwn(installed, 'rulekite'));
  assert.ok(existsSync(join(seed, schema)));
  assert.ok(!existsSync(join(seed, 'lefthook.yml')));
  assert.doesNotMatch(readFileSync(join(seed, 'pnpm-workspace.yaml'), 'utf8'), /lefthook/i);
  if (auto) {
    assert.deepEqual(installed.scripts, scripts);
    assert.deepEqual(JSON.parse(readFileSync(config, 'utf8')), { $schema: schema, hooks: { autoInstall: true } });
  } else {
    assert.ok(installed.scripts.prepare.startsWith(scripts.prepare + ' && '));
    assert.deepEqual(JSON.parse(readFileSync(config, 'utf8')), { $schema: schema });
  }
  assert.match(await pnpm(seed, dlx), /already configured/);
  assert.ok(existsSync(hook(seed)));
  await git(seed, ['add', 'package.json', 'rulekite.jsonc', 'pnpm-workspace.yaml', 'pnpm-lock.yaml']);
  await git(seed, [...author, 'commit', '-q', '-m', 'Configure hooks']);

  const cwd = await clone('second checkout');
  await pnpm(cwd, lock);
  assert.match(readFileSync(join(cwd, 'prepare.txt'), 'utf8'), /previous-prepare/);
  assert.match(readFileSync(join(cwd, 'postinstall.txt'), 'utf8'), /previous-postinstall/);
  assert.ok(existsSync(hook(cwd)));
  const cli = (args, status = 0) => pnpm(cwd, ['exec', 'rulekite', ...args], { status });
  const original = readFileSync(hook(cwd), 'utf8');
  await cli(['doctor']);
  unlinkSync(hook(cwd));
  await cli(['doctor'], 1);
  assert.ok(!existsSync(hook(cwd)));
  await cli(['doctor', '--fix']);
  assert.equal(readFileSync(hook(cwd), 'utf8'), original);
  await cli(['doctor']);
  await checkCommits(git, cwd);

  const settings = join(cwd, 'rulekite.jsonc');
  const customize = level => writeFileSync(settings, JSON.stringify({
    ...JSON.parse(readFileSync(config, 'utf8')),
    rules: { 'max-file-lines': { level, options: { max: 2 } } },
  }));
  customize('error');
  writeFileSync(join(cwd, 'demo.ts'), '// line\n'.repeat(3));
  await git(cwd, ['add', 'rulekite.jsonc', 'demo.ts']);
  customize('warn');
  assert.match(await git(cwd, [...author, 'commit', '-m', 'Over custom limit'], { status: 1 }), /2-line limit/);
  await git(cwd, ['add', 'rulekite.jsonc']);
  customize('error');
  assert.match(await git(cwd, [...author, 'commit', '-m', 'Warn above custom limit']), /\[warn\]/);

  // An unstaged correction must not disguise a broken staged reference.
  const icons = join(cwd, 'public/icons');
  mkdirSync(icons, { recursive: true });
  writeFileSync(join(icons, 'Logo.svg'), '<svg/>');
  writeFileSync(join(cwd, 'demo.ts'), 'const logo = "/icons/logo.svg";\n');
  await git(cwd, ['add', 'demo.ts', 'public/icons/Logo.svg']);
  writeFileSync(join(cwd, 'demo.ts'), 'const logo = "/icons/Logo.svg";\n');
  const mismatch = await git(cwd, [...author, 'commit', '-m', 'Wrong asset case'], { status: 1 });
  assert.match(mismatch, /RuleKite \[error\] asset-path-case[\s\S]*\/icons\/Logo\.svg/);
  await git(cwd, ['add', 'demo.ts']);
  assert.match(await git(cwd, [...author, 'commit', '-m', 'Match asset case']), /No violations/);

  writeFileSync(join(cwd, 'Card.tsx'), 'export const Card = 1;\n');
  writeFileSync(join(cwd, 'demo.ts'), 'export { Card } from "./card";\n');
  await git(cwd, ['add', 'Card.tsx', 'demo.ts']);
  writeFileSync(join(cwd, 'demo.ts'), 'export { Card } from "./Card";\n');
  const wrongImport = await git(cwd, [...author, 'commit', '-m', 'Wrong import case'], { status: 1 });
  assert.match(wrongImport, /RuleKite \[error\] import-path-case[\s\S]*Use "\.\/Card"/);
  await git(cwd, ['add', 'demo.ts']);
  assert.match(await git(cwd, [...author, 'commit', '-m', 'Match import case']), /No violations/);

  const annotated = original + '# preserve this comment\n';
  writeFileSync(hook(cwd), annotated);
  await cli(['setup']);
  assert.equal(readFileSync(hook(cwd), 'utf8'), annotated);
  await cli(['doctor', '--fix'], 1);
  assert.equal(readFileSync(hook(cwd), 'utf8'), annotated);

  const prod = await clone('production');
  await pnpm(prod, [...lock, '--prod']);
  assert.ok(!existsSync(join(prod, 'node_modules/rulekite')));
  assert.ok(!existsSync(hook(prod)));
  if (!auto) {
    assert.match(await pnpm(seed, [...dlx, '--auto-install'], { input: 'yes\n' }), /RuleKite is ready/);
    const migrated = JSON.parse(readFileSync(pkg, 'utf8'));
    assert.deepEqual(migrated.scripts, scripts);
    assert.ok(!Object.hasOwn(migrated, 'rulekite'));
    assert.deepEqual(JSON.parse(readFileSync(config, 'utf8')), { $schema: schema, hooks: { autoInstall: true } });
    await git(seed, [...author, 'commit', '-am', 'Migrate to automatic installation']);
    const copy = await clone('migrated');
    await pnpm(copy, lock);
    assert.ok(existsSync(hook(copy)));
  } else {
    const broken = await clone('invalid');
    mkdirSync(join(broken, '.git/hooks'), { recursive: true });
    writeFileSync(hook(broken), 'custom hook');
    assert.match(await pnpm(broken, lock, { status: 1 }), /pre-commit|custom hook/i);
    assert.equal(readFileSync(hook(broken), 'utf8'), 'custom hook');
    unlinkSync(hook(broken));
    await pnpm(broken, lock);
    assert.ok(existsSync(hook(broken)));
  }
  console.log('Verified pnpm dlx preview, setup, doctor, fresh clone, production and real pre-commit checks.');
}
