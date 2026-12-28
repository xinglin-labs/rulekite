import { describe, expect, it, vi } from 'vitest';
import { readConfig } from '../src/config.js';
import { lowercaseDirectories } from '../src/rules/lowercase-directories.js';

function check(paths: string[], existing: string[] = [], exclude: string[] = []) {
  const readHead = vi.fn(() => new Set(existing));
  const staged = paths.map(path => ({ path, added: true }));
  const result = lowercaseDirectories(staged, exclude, readHead);
  return { ...result, readHead };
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

  it('only exempts complete Next.js segments under repository app roots', () => {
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

  it('skips modifications and root-level files before querying history', () => {
    const readHead = vi.fn(() => new Set<string>());
    const result = lowercaseDirectories([
      { added: false, path: 'Bad/Existing.js' }, { added: true, path: 'New File.txt' },
    ], [], readHead);
    expect(result.directoryPaths).toBe(0);
    expect(readHead).not.toHaveBeenCalled();
  });
});
