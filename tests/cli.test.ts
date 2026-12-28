import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readConfig } from '../src/config.js';

const bin = fileURLToPath(new URL('../dist/cli.mjs', import.meta.url));
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
env.GIT_CONFIG_NOSYSTEM = '1';

let cwd: string;

function git(...args: string[]) {
  return execFileSync('git', args, { cwd, env, encoding: 'utf8' });
}

function write(path: string, content: string | number) {
  mkdirSync(dirname(join(cwd, path)), { recursive: true });
  writeFileSync(join(cwd, path), typeof content === 'number' ? 'x\n'.repeat(content) : content);
}

function run(args = ['check', '--staged'], root = cwd) {
  const result = spawnSync(process.execPath, [bin, ...args], { cwd: root, env, encoding: 'utf8' });
  if (result.error) throw result.error;
  return { status: result.status, output: result.stdout + result.stderr };
}

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'rulekite-test-'));
  env.GIT_CONFIG_GLOBAL = join(cwd, 'empty.gitconfig');
});

afterEach(() => {
  rmSync(cwd, { recursive: true, force: true });
});

it('lists the same rules in the default configuration, schema and CLI help', () => {
  const schema = JSON.parse(readFileSync(new URL('../schema.json', import.meta.url), 'utf8'));
  const names = Object.keys(readConfig().rules).sort();
  const help = run(['--help']);
  expect(help.status).toBe(0);
  const listed = Array.from(help.output.matchAll(/^([a-z][a-z0-9-]+) /gm), match => match[1]);
  expect(listed.sort()).toEqual(names);
  expect(Object.keys(schema.properties.rules.properties).sort()).toEqual(names);
});

it('prints help and reports invalid usage and Git errors', () => {
  const help = run(['--help']);
  expect(help).toMatchObject({ status: 0, output: expect.stringContaining('--staged') });
  expect(help.output).toMatch(/^max-file-lines checks /m);
  expect(help.output).toMatch(/^asset-path-case compares /m);
  expect(help.output).toMatch(/^import-path-case compares /m);
  expect(help.output).toMatch(/^lowercase-directories checks /m);
  expect(run(['check'])).toMatchObject({ status: 2, output: expect.stringContaining('Usage:') });
  expect(run()).toMatchObject({ status: 2, output: expect.stringContaining('Git index') });
});

describe('check --staged', () => {
  beforeEach(() => {
    git('init', '-q');
    git('config', 'user.name', 'Test Author');
    git('config', 'user.email', 'test@example.invalid');
  });

  it('omits intent-to-add settings but still validates a genuinely staged empty config', () => {
    write('package.json', '{}');
    write('rulekite.jsonc', '{}');
    git('add', '-N', 'package.json', 'rulekite.jsonc');
    write('src/app.ts', 1);
    git('add', 'src/app.ts');
    expect(run(undefined, join(cwd, 'src'))).toMatchObject({ status: 0, output: expect.stringContaining('1 staged') });
    write('rulekite.jsonc', '');
    git('add', 'rulekite.jsonc');
    expect(run()).toMatchObject({ status: 2, output: expect.stringContaining('Invalid rulekite.jsonc') });
  });

  it('keeps empty targets but ignores placeholders, even after removing a tracked path', () => {
    write('public/Logo.svg', '');
    write('Button.tsx', '');
    git('add', '.');
    git('commit', '-qm', 'Track empty targets');
    write('src/page.ts', "import '../button'; const icon = '/logo.svg';");
    git('add', 'src/page.ts');
    write('button.ts', '');
    git('add', '-N', 'button.ts');
    git('rm', '--cached', 'public/Logo.svg');
    git('add', '-N', 'public/Logo.svg');
    const result = run(undefined, join(cwd, 'src'));
    expect(result.status).toBe(1);
    expect(result.output).toContain('Button.tsx');
    expect(result.output).not.toContain('asset-path-case');
    git('rm', '--cached', 'Button.tsx');
    expect(run().status).toBe(0);
  });

  it('still ignores deletions of paths that cannot be decoded as UTF-8', () => {
    const name = Buffer.from([0x61, 0xff, 0]);
    const oid = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd, env, input: '', encoding: 'utf8' }).trim();
    const input = Buffer.concat([Buffer.from('100644 ' + oid + '\t'), name]);
    execFileSync('git', ['update-index', '-z', '--index-info'], { cwd, env, input });
    const tree = git('write-tree').trim();
    git('update-ref', 'HEAD', git('commit-tree', tree, '-m', 'Add a legacy path').trim());
    git('read-tree', '--empty');
    expect(run()).toMatchObject({ status: 0, output: expect.stringContaining('0 staged') });
  });

  it('passes an empty index and applies the limit per file', () => {
    expect(run().status).toBe(0);
    write('a.ts', 500);
    write('b.tsx', 500);
    git('add', '.');
    expect(run()).toMatchObject({ status: 0, output: expect.stringContaining('2 staged') });
  });

  it('reads only staged content and preserves both the index and working tree', () => {
    write('src/example file.tsx', 500);
    git('add', '.');
    write('src/example file.tsx', 501);
    expect(run().status).toBe(0);
    git('add', '.');
    write('src/example file.tsx', 499);
    const before = git('ls-files', '--stage');
    const result = run(undefined, join(cwd, 'src'));
    expect(result.status).toBe(1);
    expect(result.output).toContain('"src/example file.tsx": 501 lines (+1)');
    expect(git('ls-files', '--stage')).toBe(before);
    expect(readFileSync(join(cwd, 'src/example file.tsx'), 'utf8')).toBe('x\n'.repeat(499));
  });

  it('reports all violations across batches and escapes control characters in paths', () => {
    for (let i = 0; i < 65; i++) write('file' + i + '.ts', i);
    git('add', '.');
    // Stage the names directly. Windows cannot create such files on disk.
    for (const [name, lines] of [['a\tfile.ts', 628], ['z\nname.scss', 501]] as const) {
      const oid = execFileSync('git', ['hash-object', '-w', '--stdin'], {
        cwd, env, input: '/* line */\n'.repeat(lines), encoding: 'utf8',
      }).trim();
      execFileSync('git', ['-c', 'core.protectNTFS=false', 'update-index', '-z', '--index-info'], {
        cwd, env, input: '100644 ' + oid + '\t' + name + '\0',
      });
    }
    const result = run();
    expect(result.status).toBe(1);
    expect(result.output).toContain('RuleKite [error] max-file-lines');
    expect(result.output).toContain('"a\\tfile.ts": 628 lines (+128)');
    expect(result.output).toContain('"z\\nname.scss": 501 lines (+1)');
  });

  it('blocks an existing oversized file even after a reduction, ignoring untouched files', () => {
    write('old.ts', 800);
    write('other.ts', 900);
    git('add', '.');
    git('commit', '-qm', 'Initial files');
    write('old.ts', 750);
    git('add', '.');
    const result = run();
    expect(result.status).toBe(1);
    expect(result.output).toContain('750 lines');
    expect(result.output).not.toContain('other.ts');
  });

  it('checks the destination of a rename and ignores deletions and symlinks', () => {
    write('deleted.ts', 600);
    write('old.txt', 550);
    git('add', '.');
    git('commit', '-qm', 'Initial files');
    git('rm', '-q', 'deleted.ts');
    git('mv', 'old.txt', 'new.ts');
    const target = execFileSync('git', ['hash-object', '-w', '--stdin'], {
      cwd, env, input: 'new.ts', encoding: 'utf8',
    }).trim();
    git('update-index', '--add', '--cacheinfo', '120000,' + target + ',link.ts');
    const result = run();
    expect(result.status).toBe(1);
    expect(result.output).toContain('new.ts');
    expect(result.output).not.toContain('deleted.ts');
    git('mv', 'new.ts', 'new.txt');
    expect(run()).toMatchObject({ status: 0, output: expect.stringContaining('0 staged') });
  });

  it('combines built-in, global and rule exclusions from the staged root file', () => {
    write('src/legacy/old.ts', 701);
    write('src/main.ts', 600);
    write('client.ts', '// @generated\n' + 'x\n'.repeat(600));
    write('vendor/library.js', 750);
    const config = `{
      // Keep generated files out of the check.
      "files": { "exclude": ["src/legacy/"] },
      "rules": {
        "max-file-lines": { "exclude": ["src/main.ts"] },
        "asset-path-case": { "exclude": ["src/main.ts"] },
        "import-path-case": { "exclude": ["src/main.ts"] },
        "lowercase-directories": { "exclude": ["src/main.ts"] }
      },
    }`;
    write('rulekite.jsonc', config);
    git('add', '.');
    write('rulekite.jsonc', '{}');
    expect(run(undefined, join(cwd, 'src'))).toMatchObject({
      status: 0, output: expect.stringContaining('0 staged'),
    });
    git('add', 'rulekite.jsonc');
    write('rulekite.jsonc', config);
    expect(run().status).toBe(1);
  });

  it('honors an unchanged tracked configuration and ignores local and nested overrides', () => {
    write('rulekite.jsonc', '{"rules":{"max-file-lines":{"options":{"max":2}}}}');
    git('add', '.');
    git('commit', '-qm', 'Configure the limit');
    write('src/rulekite.jsonc', '{}');
    write('src/small.ts', 2);
    write('src/large.js', 3);
    git('add', 'src');
    write('rulekite.jsonc', '{}');
    const result = run(undefined, join(cwd, 'src'));
    expect(result.status).toBe(1);
    expect(result.output).toContain('RuleKite [error] max-file-lines');
    expect(result.output).toContain('2-line limit');
    expect(result.output).toContain('"src/large.js": 3 lines (+1)');
    expect(result.output).not.toContain('src/small.ts');
    git('rm', '--cached', '-q', 'rulekite.jsonc');
    write('rulekite.jsonc', 'broken');
    expect(run().status).toBe(0);
  });

  it('supports a higher limit, warnings and disabling the rule', () => {
    write('main.ts', 601);
    const check = (max: number, level: string, paths = 'error') => {
      write('rulekite.jsonc', JSON.stringify({
        rules: {
          'max-file-lines': { level, options: { max } },
          'asset-path-case': { level: paths },
          'import-path-case': { level: paths },
        },
      }));
      git('add', '.');
      return run();
    };
    expect(check(601, 'error').status).toBe(0);
    const warning = check(600, 'warn');
    expect(warning.status).toBe(0);
    expect(warning.output).toContain('RuleKite [warn] max-file-lines');
    expect(warning.output).toContain('601 lines (+1)');
    expect(warning.output).not.toMatch(/Commit blocked|No violations/);
    expect(check(1, 'off')).toMatchObject({ status: 0, output: expect.stringContaining('1 staged file') });
    const off = check(1, 'off', 'off');
    expect(off).toMatchObject({ status: 0, output: expect.stringContaining('0 staged') });
    expect(off.output).not.toContain('max-file-lines');
  });

  it('reports staged configuration errors even when there are no source files', () => {
    write('rulekite.jsonc', '{"rules":{"max-file-lines":{"options":{"max":0}}}}');
    git('add', '.');
    write('rulekite.jsonc', '{}');
    expect(run()).toMatchObject({ status: 2, output: expect.stringMatching(/rulekite.jsonc.*max-file-lines.options.max/) });
  });

  it('rejects symlinks in the index instead of following a local configuration file', () => {
    const oid = execFileSync('git', ['hash-object', '-w', '--stdin'], {
      cwd, env, input: 'config.json', encoding: 'utf8',
    }).trim();
    git('update-index', '--add', '--cacheinfo', '120000,' + oid + ',rulekite.jsonc');
    expect(run()).toMatchObject({ status: 2, output: expect.stringContaining('rulekite.jsonc') });
  });

  it('requests manual migration of staged legacy settings even if a new config exists', () => {
    write('package.json', '{"rulekite":{"exclude":["src/"]}}');
    write('rulekite.jsonc', '{}');
    git('add', '.');
    write('package.json', '{}');
    expect(run()).toMatchObject({ status: 2, output: expect.stringMatching(/package.json.*rulekite.jsonc/) });
    git('add', 'package.json');
    write('package.json', '{"rulekite":{"autoInstall":true}}');
    expect(run().status).toBe(0);
  });

  it.each(['{', '{"rulekite":{"exclude":false}}', '{"rulekite":{"limit":999}}'])(
    'fails on invalid staged configuration: %s', config => {
      write('package.json', config);
      git('add', '.');
      expect(run().status).toBe(2);
    },
  );
});
