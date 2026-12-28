import { describe, expect, it, vi } from 'vitest';
import { readConfig } from '../src/config.js';
import { enabledFileRules, runRules, type FileRule } from '../src/rules/engine.js';
import { report } from '../src/reporter.js';

describe('staged file rules', () => {
  it('reports the level, rule name and staged violations for max-file-lines', () => {
    const source = Buffer.from('/* line */\n'.repeat(501));
    const result = runRules([
      { path: 'readme.md', source },
      { path: 'one.ts', source },
      { path: 'two\nlines.scss', source },
      { path: 'generated.js', source: Buffer.concat([Buffer.from('// @generated\n'), source]) },
    ], enabledFileRules(readConfig(), () => []));
    expect(result.checked).toBe(2);
    expect(result.violations.map(group => group.name)).toEqual(['max-file-lines']);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(report(result)).toBe(1);
      expect(log.mock.calls.flat()).toEqual([
        'RuleKite [error] max-file-lines: exceeded the 500-line limit.',
        '  "one.ts": 501 lines (+1)',
        '  "two\\nlines.scss": 501 lines (+1)',
        'Split the listed files and stage the changes again.',
        'Commit blocked.',
      ]);
    } finally {
      log.mockRestore();
    }
  });

  it('uses the supplied paths for both reference rules without a checkout', () => {
    const paths = vi.fn(() => ['src/Button.tsx', 'public/Logo.svg']);
    const source = Buffer.from("import './button'; const icon = '/logo.svg';");
    const result = runRules([{ path: 'src/app.ts', source }], enabledFileRules(readConfig(), paths));
    expect(result.violations.map(group => group.name)).toEqual(['asset-path-case', 'import-path-case']);
    expect(paths).toHaveBeenCalledTimes(1);
  });

  it('shares a single pass over files and groups findings by rule in registration order', () => {
    function* files() {
      yield { path: 'a.txt', source: Buffer.from('a') };
      yield { path: 'b.txt', source: Buffer.from('b') };
      yield { path: 'c.txt', source: Buffer.from('// @generated') };
    }
    const first: FileRule = {
      name: 'first', level: 'warn',
      summary: 'first rule',
      guidance: 'first fix',
      matches: path => path === 'b.txt',
      check: () => ['one', 'two'],
    };
    const second: FileRule = {
      name: 'second', level: 'error',
      summary: 'second rule',
      guidance: 'second fix',
      matches: path => path.endsWith('.txt'),
      check: ({ source }) => [source.toString()],
    };
    const passing = { ...second, name: 'passing', check: () => [] };
    const result = runRules(files(), [first, second, passing]);
    expect(result).toEqual({
      checked: 2,
      violations: [
        {
          name: 'first', level: 'warn', summary: 'first rule', guidance: 'first fix',
          findings: [{ path: 'b.txt', message: 'one' }, { path: 'b.txt', message: 'two' }],
        },
        {
          name: 'second', level: 'error', summary: 'second rule', guidance: 'second fix',
          findings: [{ path: 'a.txt', message: 'a' }, { path: 'b.txt', message: 'b' }],
        },
      ],
    });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(report(result)).toBe(1);
      expect(log.mock.calls.flat().filter(message => message === 'Commit blocked.')).toHaveLength(1);
    } finally {
      log.mockRestore();
    }
  });
});
