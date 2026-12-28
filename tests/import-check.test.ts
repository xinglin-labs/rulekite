import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const bin = fileURLToPath(new URL('../dist/cli.mjs', import.meta.url));
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
env.GIT_CONFIG_NOSYSTEM = '1';
let cwd: string;

function git(...args: string[]) {
  return execFileSync('git', args, { cwd, env, encoding: 'utf8' });
}

// Stage case-only changes independently of the host file system.
function stage(path: string, contents = '') {
  const oid = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd, env, input: contents, encoding: 'utf8' });
  git('update-index', '--add', '--cacheinfo', '100644,' + oid.trim() + ',' + path);
}

function check() {
  const result = spawnSync(process.execPath, [bin, 'check', '--staged'], {
    cwd: join(cwd, 'src'), env, encoding: 'utf8',
  });
  if (result.error) throw result.error;
  return { status: result.status, output: result.stdout + result.stderr };
}

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'rulekite imports '));
  env.GIT_CONFIG_GLOBAL = join(cwd, 'empty.gitconfig');
  git('init', '-q');
  git('config', 'user.name', 'Test Author');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'core.ignorecase', 'false');
  mkdirSync(join(cwd, 'src'));
});

afterEach(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }));

describe('import-path-case staged checks', () => {
  it('checks a stale import only when its file changes, using complete staged content and indexed paths', () => {
    const original = "import Header from './Header';";
    const fixed = "import Header from './header';";
    stage('src/Header.tsx');
    stage('src/Page.tsx', original);
    git('commit', '-qm', 'Add a page and its component');
    git('update-index', '--force-remove', 'src/Header.tsx');
    stage('src/header.tsx');
    expect(check().status).toBe(0);
    git('commit', '-qm', 'Rename the component only');

    stage('src/Page.tsx', original + '\nexport default () => <Header />;');
    writeFileSync(join(cwd, 'src/Page.tsx'), fixed);
    writeFileSync(join(cwd, 'src/Header.tsx'), '');
    const before = git('ls-files', '--stage');
    const result = check();
    expect(result.status).toBe(1);
    expect(result.output).toContain('RuleKite [error] import-path-case');
    expect(result.output).toContain('"src/Page.tsx": 1:21');
    expect(result.output).toContain('Use "./header"');
    expect(git('ls-files', '--stage')).toBe(before);
    stage('src/Page.tsx', fixed);
    expect(check().status).toBe(0);
  });

  it('uses staged aliases and exclusions while keeping excluded targets in the index', () => {
    stage('rulekite.jsonc', JSON.stringify({
      files: { exclude: ['components/', 'src/ignored.ts'] },
      rules: {
        'import-path-case': {
          level: 'warn', exclude: ['src/local.ts'],
          options: { aliases: { '@': 'src', '@/ui': 'components' } },
        },
      },
    }));
    writeFileSync(join(cwd, 'rulekite.jsonc'), '{}');
    stage('components/Widgets/Button/index.tsx');
    const wrong = "export { Button } from '@/ui/widgets/Button';";
    stage('src/ignored.ts', wrong);
    stage('src/local.ts', wrong);
    stage('src/generated.ts', '// @generated\n' + wrong);
    stage('src/barrel.ts', wrong);
    const result = check();
    expect(result.status).toBe(0);
    expect(result.output).toContain('RuleKite [warn] import-path-case');
    expect(result.output).toContain('"src/barrel.ts"');
    expect(result.output).toContain('Use "@/ui/Widgets/Button"');
    expect(result.output).not.toMatch(/ignored\.ts|local\.ts|generated\.ts|Commit blocked/);
  });

  it('prefers either exact spelling and reports all ambiguous targets once without a guessed fix', () => {
    stage('src/Header.tsx');
    stage('src/header/index.tsx');
    const valid = "import './Header'; import './header'; import './missing';";
    stage('src/page.ts', valid);
    expect(check().status).toBe(0);
    stage('src/page.ts', valid + "\nimport './HEADER';");
    const result = check();
    expect(result.status).toBe(1);
    expect(result.output.match(/"src\/page\.ts":/g)).toHaveLength(1);
    expect(result.output).toContain('"./HEADER"');
    expect(result.output).toContain('"src/Header.tsx"');
    expect(result.output).toContain('"src/header/index.tsx"');
    expect(result.output).not.toMatch(/missing|Use "/);
  });

  it('keeps module and asset aliases, findings and levels independent in the same file', () => {
    stage('src/Header.tsx');
    stage('public/Logo.svg');
    stage('src/view.tsx', "import Header from '@/header';\nimport logo from '@/logo.svg';");
    const configure = (level: string, exclude: string[] = []) => {
      stage('rulekite.jsonc', JSON.stringify({ rules: {
        'asset-path-case': { level: 'warn', options: { aliases: { '@': 'public' } } },
        'import-path-case': { level, exclude, options: { aliases: { '@': 'src' } } },
      } }));
      return check();
    };
    const both = configure('error');
    expect(both.status).toBe(1);
    expect(both.output).toContain('RuleKite [warn] asset-path-case');
    expect(both.output).toContain('Use "@/Logo.svg"');
    expect(both.output).toContain('RuleKite [error] import-path-case');
    expect(both.output).toContain('Use "@/Header"');
    expect(both.output.match(/Commit blocked/g)).toHaveLength(1);
    for (const result of [configure('off'), configure('error', ['src/view.tsx'])]) {
      expect(result.status).toBe(0);
      expect(result.output).toContain('RuleKite [warn] asset-path-case');
      expect(result.output).not.toContain('import-path-case');
    }
  });

  it('checks additional module formats without expanding the file length or asset rules', () => {
    stage('rulekite.jsonc', '{"rules":{"max-file-lines":{"options":{"max":1}}}}');
    stage('src/Helper.mts');
    stage('src/Helper.cts');
    stage('src/Logo.svg');
    stage('src/esm.mjs', "import './helper.mts';\nimport './logo.svg';");
    stage('src/common.cjs', "require('./helper.cts');\nrequire('./logo.svg');");
    stage('src/types.d.mts', "export type { T } from './helper.mjs';");
    stage('src/types.d.cts', "type Module = typeof import('./helper.cjs');");
    const result = check();
    expect(result.status).toBe(1);
    expect(result.output).toContain('RuleKite [error] import-path-case');
    for (const extension of ['mts', 'cts', 'mjs', 'cjs']) {
      expect(result.output).toContain('Use "./Helper.' + extension + '"');
    }
    expect(result.output).not.toMatch(/asset-path-case|max-file-lines|logo\.svg/i);
  });

  it('reports parsing failures only when the import rule applies to the module', () => {
    stage('src/broken.mts', 'export const value = ;');
    const result = check();
    expect(result.status).toBe(2);
    expect(result.output).toContain('import-path-case');
    expect(result.output).toContain('"src/broken.mts"');
    expect(result.output).toContain('rules.import-path-case.exclude');
    stage('rulekite.jsonc', '{"rules":{"import-path-case":{"exclude":["src/broken.mts"]}}}');
    expect(check().status).toBe(0);
    stage('rulekite.jsonc', '{"rules":{"import-path-case":{"level":"off"}}}');
    expect(check().status).toBe(0);
  });
});
