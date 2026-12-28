import { describe, expect, it, vi } from 'vitest';
import { readConfig } from '../src/config.js';
import { lowercaseDirectories } from '../src/rules/lowercase-directories.js';

function check(paths: string[], existing: string[] = [], exclude: string[] = []) {
  const readHead = vi.fn(() => new Set(existing));
  const staged = paths.map(path => ({ path, added: true }));
  const readIndex = vi.fn(() => []);
  const result = lowercaseDirectories(staged, exclude, readHead, readIndex);
  return { ...result, readHead, readIndex };
}

describe('lowercase-directories', () => {
  it('defaults to error and accepts only common rule settings', () => {
    const rule = readConfig().rules['lowercase-directories'];
    expect(rule).toEqual({ level: 'error', options: {}, exclude: [] });
    const parse = (value: unknown) => readConfig(JSON.stringify({ rules: { 'lowercase-directories': value } }));
    expect(parse({ level: 'warn', options: {}, exclude: ['test/'] }).rules['lowercase-directories'])
      .toEqual({ level: 'warn', options: {}, exclude: ['test/**'] });
    for (const invalid of [{ level: 'info' }, { exclude: ['../src'] }, { options: { style: 'kebab-case' } }]) {
      expect(() => parse(invalid)).toThrow(/lowercase-directories/);
    }
  });

  it('accepts arbitrary separators, non-Latin names and digits without reading HEAD', () => {
    const { findings, readHead } = check([
      '.github/workflows/Test File.yml', '2026/用户/über/api--v2/a_b/.keep', 'docs/Upper File Name',
    ]);
    expect(findings).toEqual([]);
    expect(readHead).not.toHaveBeenCalled();
  });

  it('reports each new path once and distinguishes the reason for each failure', () => {
    const { findings, readHead } = check([
      'old/Shared/Üser/a.txt', 'old/Shared/Üser/b.ts', 'new/Shared/logo.png',
      'new/with space/README', 'new/Two Words/index.tsx',
    ], ['old', 'old/Shared']);
    expect(findings).toEqual([
      { path: 'old/Shared/Üser', message: 'contains uppercase letters' },
      { path: 'new/Shared', message: 'contains uppercase letters' },
      { path: 'new/with space', message: 'contains spaces' },
      { path: 'new/Two Words', message: 'contains uppercase letters and spaces' },
    ]);
    expect(readHead).toHaveBeenCalledTimes(1);
  });

  it('filters complete staged paths before collecting parent names', () => {
    const { findings, readHead } = check([
      'vendor/Bad/new.ts', 'Bad/ignored.generated.js', 'dist/Some File/bundle.js',
      'fixtures/Bad/file.md', 'Excluded/only.txt', 'app/(Auth)/[itemId]/Skip/other.png',
    ], [], ['fixtures/', 'Excluded/only.txt', 'app/(Auth)/[itemId]/Skip/'].map(value =>
      value.endsWith('/') ? value + '**' : value));
    expect(findings).toEqual([]);
    expect(readHead).not.toHaveBeenCalled();
  });

  it('requires a project marker outside repository app roots', () => {
    const { findings } = check([
      'app/(Account)/[itemId]/[...slugPath]/[[...moreItems]]/_Private/Bad/page.tsx',
      'src/app/(Account)/[itemId]/_Private/page.tsx', 'app/[name]Suffix/page.tsx',
      'src/application/(Account)/page.tsx', 'site/src/app/[itemId]/page.tsx',
    ]);
    expect(findings.map(finding => finding.path)).toEqual([
      'app/(Account)/[itemId]/[...slugPath]/[[...moreItems]]/_Private/Bad',
      'app/[name]Suffix', 'src/application/(Account)', 'site/src/app/[itemId]',
    ]);
  });

  it('avoids index lookups for ordinary, existing, excluded and repository-root directories', () => {
    const { findings, readIndex } = check([
      'web/app/Bad/page.tsx', 'site/app/[existingId]/page.tsx', 'demo/app/[ignoredId]/page.tsx',
      'app/[postId]/page.tsx', 'src/app/[[...mdxPath]]/page.tsx', 'components/[userId]/index.ts',
    ], ['site/app/[existingId]'], ['demo/**']);
    expect(findings.map(item => item.path)).toEqual(['web/app/Bad', 'components/[userId]']);
    expect(readIndex).not.toHaveBeenCalled();
  });

  it('shares one index lookup across nested projects and ignores unrelated manifests', () => {
    const readIndex = vi.fn(() => [
      { path: 'site/next.config.mts', oid: 'unused' },
      { path: 'site/package.json', oid: 'unused' },
      { path: 'docs/next.config.js', oid: 'unused' },
      { path: 'other/package.json', oid: 'unused' },
    ]);
    const paths = [
      'site/app/[postId]/page.tsx', 'docs/src/app/[[...mdxPath]]/page.tsx', 'tools/app/[toolId]/page.tsx',
    ];
    const result = lowercaseDirectories(paths.map(path => ({ path, added: true })), [], () => new Set(), readIndex);
    expect(result.findings.map(item => item.path)).toEqual(['tools/app/[toolId]']);
    expect(readIndex).toHaveBeenCalledTimes(1);
  });

  it('skips modifications and root-level files before querying history', () => {
    const readHead = vi.fn(() => new Set<string>());
    const result = lowercaseDirectories([
      { added: false, path: 'Bad/Existing.js' }, { added: true, path: 'New File.txt' },
    ], [], readHead, () => []);
    expect(result.directoryPaths).toBe(0);
    expect(readHead).not.toHaveBeenCalled();
  });
});
