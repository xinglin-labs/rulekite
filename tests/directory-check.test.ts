import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { useStagedRepo } from './staged-repo.js';

const { git, stage, check, path } = useStagedRepo();

function move(from: string, to: string) {
  git('update-index', '--force-remove', from);
  stage(to);
}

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
    mkdirSync(path('Untracked Folder'));
    writeFileSync(path('Untracked Folder/README'), '');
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

  it('recognizes both marked repository app roots and rejects unmarked nested apps', () => {
    stage('next.config.ts');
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

  it('does not treat an app or pages directory alone as a Next.js project', () => {
    stage('package.json', '{"dependencies":{"react":"19","next-themes":"latest"}}');
    stage('app/[userId]/page.tsx');
    stage('src/app/@userMenu/page.tsx');
    stage('pages/[blogId]/index.tsx');
    writeFileSync(path('next.config.js'), '');
    const result = check();
    expect(result.status).toBe(1);
    for (const folder of ['app/[userId]', 'src/app/@userMenu', 'pages/[blogId]']) {
      expect(result.output).toContain(JSON.stringify(folder) + ':');
    }
  });

  it('uses the staged root dependency for both routers, even with a different working manifest', () => {
    const manifest = '{"devDependencies":{"next":"^16"}}';
    stage('package.json', manifest);
    writeFileSync(path('package.json'), '{}');
    stage('src/app/@userPanel/(.)[userId]/page.tsx');
    stage('pages/posts/[...postSlug]/index.tsx');
    expect(check().status).toBe(0);

    stage('package.json', '{}');
    writeFileSync(path('package.json'), manifest);
    const result = check();
    expect(result.status).toBe(1);
    expect(result.output).toContain('"src/app/@userPanel":');
    expect(result.output).toContain('"src/app/@userPanel/(.)[userId]":');
    expect(result.output).toContain('"pages/posts/[...postSlug]":');
  });

  it('rejects uppercase static targets and spaces in a nested App Router tree', () => {
    stage('packages/web/next.config.mjs');
    const app = 'packages/web/src/app';
    stage(app + '/@photoModal/(..)(..)[photoId]/page.tsx');
    stage(app + '/@photoModal/(.)photo/[photoId]/page.tsx');
    expect(check().status).toBe(0);

    const bad = ['@photoModal/(.)PhotoGallery', '@photoModal/(..)(..)[photoId]/BadFolder',
      '[user Id]', '(User Center)', '_private files', '@user menu', '(.)[photo Id]'];
    for (const name of bad) stage(app + '/' + name + '/page.tsx');
    const result = check();
    expect(result.status).toBe(1);
    for (const name of bad) expect(result.output).toContain(JSON.stringify(app + '/' + name) + ':');
    expect(result.output.match(/contains /g)).toHaveLength(bad.length);
  });

  it('exempts only dynamic directories in a nested Pages Router project', () => {
    stage('site/package.json', '{"dependencies":{"next":"16"}}');
    stage('site/src/pages/[orgId]/[memberId]/index.tsx');
    stage('site/src/pages/docs/[[...mdxPath]]/index.tsx');
    expect(check().status).toBe(0);

    const bad = ['(Account)', '@userPanel', '_Private', '(.)[postId]', '[orgId]/UserCard'];
    for (const name of bad) stage('site/src/pages/' + name + '/index.tsx');
    const result = check();
    expect(result.status).toBe(1);
    for (const name of bad) expect(result.output).toContain(JSON.stringify('site/src/pages/' + name) + ':');
    expect(result.output.match(/contains /g)).toHaveLength(bad.length);
  });

  it('checks exempt routes with one targeted settings lookup and no HEAD tree scan', () => {
    stage('package.json', '{"dependencies":{"next":"16"}}');
    stage('site/next.config.ts');
    git('commit', '-qm', 'Set up route roots');
    stage('src/app/[userId]/a.txt');
    stage('src/pages/[postId]/a.txt');
    stage('site/app/(Store(US))/a.txt');
    const trace = path('trace.jsonl');
    expect(check(trace).status).toBe(0);
    const commands = readFileSync(trace, 'utf8').trim().split('\n').map(line => JSON.parse(line))
      .filter(event => event.event === 'start').map(event => event.argv as string[]);
    const lookups = commands.filter(args => args.includes('ls-files'));
    expect(lookups).toHaveLength(1);
    expect(lookups[0]).not.toContain(':/');
    expect(commands.some(args => args.includes('ls-tree') || args.includes('rev-list'))).toBe(false);
  });

  it('stops at a nested package even when an outer App Router recognizes the same name', () => {
    stage('package.json', '{"dependencies":{"next":"16"}}');
    stage('app/playground/package.json', '{"dependencies":{"vue":"3"}}');
    stage('app/portal/package.json', '{"dependencies":{"next":"16"}}');
    git('commit', '-qm', 'Existing projects inside the route tree');

    stage('app/playground/app/[userId]/index.ts');
    stage('app/portal/pages/@UserCard/index.tsx');
    stage('app/portal/src/pages/[orgId]/index.tsx');
    stage('app/portal/src/app/@userCard/page.tsx');
    stage('app/portal/widgets/_Private/index.tsx');
    stage('app/blog/pages/@UserCard/page.tsx');
    const result = check();
    expect(result.status).toBe(1);
    expect(result.output).toContain('"app/playground/app/[userId]":');
    expect(result.output).toContain('"app/portal/pages/@UserCard":');
    expect(result.output).toContain('"app/portal/widgets/_Private":');
    expect(result.output.match(/contains uppercase/g)).toHaveLength(3);
  });

  it('uses staged boundaries when a child project is added and removed', () => {
    stage('next.config.ts');
    stage('src/app/site/app/[userId]/page.tsx');
    stage('src/app/site/package.json', '{"dependencies":{"vue":"3"}}');
    mkdirSync(path('src/app/site'), { recursive: true });
    writeFileSync(path('src/app/site/package.json'), '{"dependencies":{"next":"16"}}');
    expect(check()).toMatchObject({ status: 1, output: expect.stringContaining('"src/app/site/app/[userId]":') });
    git('update-index', '--force-remove', 'src/app/site/package.json');
    expect(check().status).toBe(0);
  });

  it('uses the inner router when only a Next.js config identifies the nested project', () => {
    stage('next.config.mjs');
    stage('app/sub/next.config.ts');
    stage('app/sub/src/pages/@UserCard/index.tsx');
    stage('app/sub/src/app/(Store(US))/page.tsx');
    const result = check();
    expect(result.status).toBe(1);
    expect(result.output).toContain('"app/sub/src/pages/@UserCard":');
    expect(result.output).not.toContain('(Store(US))');
  });

  it('recognizes the nested Lensmor app without exempting its ordinary directories', () => {
    const root = 'src/features/agent/deerflow/native';
    stage(root + '/next.config.js', 'throw new Error("Do not execute project config");');
    git('commit', '-qm', 'Existing nested Next.js project');
    stage(root + '/src/app/[lang]/docs/[[...mdxPath]]/page.tsx');
    stage(root + '/src/app/blog/[[...mdxPath]]/page.tsx');
    expect(check().status).toBe(0);

    const bad = root + '/src/app/blog/[[...mdxPath]]/Post Card';
    stage(bad + '/icon.svg');
    const result = check();
    expect(result.status).toBe(1);
    expect(result.output).toContain(JSON.stringify(bad) + ':');
    expect(result.output.match(/contains uppercase/g)).toHaveLength(1);
  });

  it('uses the indexed dependency declaration, not the checkout or a sibling package', () => {
    const manifest = 'packages/web/package.json';
    const route = 'packages/web/app/[listId]';
    const next = '{"dependencies":{"next":"^16.0.0"}}';
    stage(manifest, next);
    stage(route + '/page.tsx');
    mkdirSync(path('packages/web'), { recursive: true });
    writeFileSync(path(manifest), '{}');
    expect(check().status).toBe(0);

    stage(manifest, '{"dependencies":{"next-themes":"latest"}}');
    writeFileSync(path(manifest), next);
    stage('packages/other/package.json', next);
    stage('packages/other/src/app/[...filePath]/page.tsx');
    const result = check();
    expect(result.status).toBe(1);
    expect(result.output).toContain(JSON.stringify(route) + ':');
    expect(result.output).not.toContain('[...filePath]');
  });

  it('limits nested exceptions to actual app roots and regular indexed markers', () => {
    stage('web/next.config.mjs');
    stage('web/app/(Account)/[userId]/_Private/page.tsx');
    stage('web/src/components/[userId]/index.ts');
    stage('web/tools/app/[userId]/page.tsx');
    stage('other/next.config.ts', '../web/next.config.mjs', '120000');
    stage('other/app/[userId]/page.tsx');
    stage('docs/package.json', '{');
    stage('docs/app/[userId]/page.tsx');
    const result = check();
    expect(result.status).toBe(1);
    expect(result.output).not.toContain('web/app/');
    for (const parent of ['web/src/components', 'web/tools/app', 'other/app', 'docs/app']) {
      expect(result.output).toContain('"' + parent + '/[userId]":');
    }
  });

  it('ignores untracked and intent-to-add configs and does not require content rules', () => {
    stage('rulekite.jsonc', JSON.stringify({ rules: {
      'max-file-lines': { level: 'off' }, 'import-path-case': { level: 'off' },
      'asset-path-case': { level: 'off' }, 'invalid-html-nesting': { level: 'off' },
    } }));
    stage('src/site/app/[userId]/page.tsx');
    mkdirSync(path('src/site'));
    writeFileSync(path('src/site/next.config.js'), '');
    expect(check().status).toBe(1);
    git('add', '-N', 'src/site/next.config.js');
    expect(check()).toMatchObject({ status: 1, output: expect.stringContaining('"src/site/app/[userId]":') });
    git('add', 'src/site/next.config.js');
    expect(check().status).toBe(0);
  });

  it('handles a nested project rename and staged removal of its Next.js marker', () => {
    stage('site/next.config.ts');
    stage('site/app/posts/index.md');
    git('commit', '-qm', 'Static route');
    move('site/app/posts/index.md', 'site/app/[postId]/index.md');
    expect(check().status).toBe(0);

    git('update-index', '--force-remove', 'site/next.config.ts');
    expect(check()).toMatchObject({ status: 1, output: expect.stringContaining('"site/app/[postId]":') });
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
    writeFileSync(path('rulekite.jsonc'), '{}');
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
