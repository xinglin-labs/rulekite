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

// Write only to the index so case-only renames work on every file system.
function stage(path: string, contents = '') {
  const oid = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd, env, input: contents, encoding: 'utf8' });
  git('update-index', '--add', '--cacheinfo', '100644,' + oid.trim() + ',' + path);
}

function move(from: string, to: string) {
  git('update-index', '--force-remove', from);
  stage(to);
}

function check() {
  const result = spawnSync(process.execPath, [bin, 'check', '--staged'], {
    cwd: join(cwd, 'src'), env, encoding: 'utf8',
  });
  if (result.error) throw result.error;
  return { status: result.status, output: result.stdout + result.stderr };
}

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'rulekite directories '));
  env.GIT_CONFIG_GLOBAL = join(cwd, 'empty.gitconfig');
  git('init', '-q');
  git('config', 'user.name', 'Test Author');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'core.ignorecase', 'false');
  mkdirSync(join(cwd, 'src'));
});

afterEach(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }));

describe('lowercase-directories staged checks', () => {
  it('checks each new directory once on the first commit, regardless of file type', () => {
    stage('public/Brand/hero images/Logo.PNG');
    stage('public/Brand/hero images/poster.webp');
    stage('public/Brand/README');
    stage('Docs/getting-started.md');
    const before = git('ls-files', '--stage');
    const result = check();
    expect(result.status).toBe(1);
    expect(result.output).toContain('RuleKite [error] lowercase-directories');
    for (const path of ['public/Brand', 'public/Brand/hero images', 'Docs']) {
      expect(result.output.split(JSON.stringify(path) + ':')).toHaveLength(2);
    }
    expect(result.output).not.toMatch(/Logo\.PNG|poster\.webp|README|getting-started\.md/);
    expect(result.output.match(/Commit blocked/g)).toHaveLength(1);
    expect(git('ls-files', '--stage')).toBe(before);
  });

  it('allows different separators and uppercase or spaced file names', () => {
    stage('src/user_profile/UserCard.tsx');
    stage('public/api-v2/2026/My Logo.svg');
    stage('src/__tests__/user--card/Card.test.ts');
    stage('Root Notes.md');
    mkdirSync(join(cwd, 'Untracked Folder'));
    writeFileSync(join(cwd, 'Untracked Folder/README'), '');
    expect(check().status).toBe(0);
  });

  it('leaves existing parents alone when files change but checks new children', () => {
    stage('src/Old UI/Panel.tsx');
    stage('src/Old UI/Logo.svg');
    git('commit', '-qm', 'Existing directory');
    stage('src/Old UI/Panel.tsx', 'export const Panel = 1;');
    stage('src/Old UI/UserCard.tsx');
    move('src/Old UI/Logo.svg', 'src/Old UI/New Logo.svg');
    expect(check().status).toBe(0);

    stage('src/Old UI/NewChild/index.ts');
    const result = check();
    expect(result.status).toBe(1);
    expect(result.output).toContain('"src/Old UI/NewChild":');
    expect(result.output).not.toContain('"src/Old UI":');
  });

  it('compares rename destinations with the exact spelling in HEAD', () => {
    stage('src/header/index.tsx');
    stage('Old Assets/logo.png');
    git('commit', '-qm', 'Existing paths');
    move('src/header/index.tsx', 'src/Header/index.tsx');
    move('Old Assets/logo.png', 'new assets/logo.png');
    const result = check();
    expect(result.status).toBe(1);
    expect(result.output).toContain('"src/Header":');
    expect(result.output).toContain('"new assets":');
    expect(result.output).not.toContain('Old Assets');

    move('src/Header/index.tsx', 'src/header/index.tsx');
    move('new assets/logo.png', 'new-assets/logo.png');
    expect(check().status).toBe(0);
  });

  it('exempts only special segments under the two Next.js app roots', () => {
    stage('src/app/(Auth)/[listId]/_Private/[[...restPath]]/page.tsx');
    stage('app/[...filePath]/page.tsx');
    expect(check().status).toBe(0);

    stage('src/app/(Auth)/[listId]/UserProfile/page.tsx');
    stage('packages/web/app/[listId]/page.tsx');
    stage('src/components/_Private/index.tsx');
    const result = check();
    expect(result.status).toBe(1);
    expect(result.output).toContain('"src/app/(Auth)/[listId]/UserProfile":');
    expect(result.output).toContain('"packages/web/app/[listId]":');
    expect(result.output).toContain('"src/components/_Private":');
    expect(result.output).not.toContain('"src/app/(Auth)/[listId]":');
  });

  it('uses staged levels and exclusions even when all content rules are off', () => {
    const configure = (level: string) => stage('rulekite.jsonc', JSON.stringify({
      files: { exclude: ['Ignored/'] },
      rules: {
        'max-file-lines': { level: 'off' },
        'asset-path-case': { level: 'off' },
        'import-path-case': { level: 'off' },
        'lowercase-directories': { level, exclude: ['src/Local/', 'src/app/(auth)/Excluded/'] },
      },
    }));
    stage('Ignored/Global/index.tsx');
    stage('src/Local/Old/index.ts');
    stage('src/app/(auth)/Excluded/index.tsx');
    stage('src/New/README.md');
    configure('warn');
    writeFileSync(join(cwd, 'rulekite.jsonc'), '{}');
    const result = check();
    expect(result.status).toBe(0);
    expect(result.output).toContain('RuleKite [warn] lowercase-directories');
    expect(result.output).toContain('"src/New":');
    expect(result.output).not.toMatch(/Ignored|Local|Excluded|Commit blocked/);

    configure('off');
    expect(check()).toMatchObject({ status: 0, output: expect.not.stringContaining('lowercase-directories') });
    configure('error');
    expect(check().status).toBe(1);
  });

  it('reports file and directory errors together and blocks the commit only once', () => {
    stage('rulekite.jsonc', '{"rules":{"max-file-lines":{"options":{"max":1}}}}');
    stage('src/BadDir/long.ts', '// first\n// second\n');
    const result = check();
    expect(result.status).toBe(1);
    expect(result.output).toContain('RuleKite [error] max-file-lines');
    expect(result.output).toContain('RuleKite [error] lowercase-directories');
    expect(result.output.match(/Commit blocked/g)).toHaveLength(1);
  });
});
