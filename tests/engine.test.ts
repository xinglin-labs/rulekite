import { describe, expect, it, vi } from 'vitest';
import { runRules, type FileRule } from '../src/rules/engine.js';
import { report } from '../src/reporter.js';

describe('staged file rules', () => {
  it('reports the rule ID, name, level and staged violations for RK001', () => {
    const source = Buffer.from('/* line */\n'.repeat(501));
    const result = runRules([
      { path: 'readme.md', source },
      { path: 'one.ts', source },
      { path: 'two\nlines.scss', source },
      { path: 'generated.js', source: Buffer.concat([Buffer.from('// @generated\n'), source]) },
    ]);
    expect(result.checked).toBe(2);
    expect(result.violations.map(group => group.id)).toEqual(['RK001']);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(report(result)).toBe(1);
      expect(log.mock.calls.flat()).toEqual([
        'RuleKite RK001 (max-file-lines) [error]: exceeded the 500-line limit.',
        '  "one.ts": 501 lines (+1)',
        '  "two\\nlines.scss": 501 lines (+1)',
        'Split the listed files and stage the changes again.',
        'Commit blocked.',
      ]);
    } finally {
      log.mockRestore();
    }
  });

  it('shares a single pass over files and groups findings by rule in registration order', () => {
    function* files() {
      yield { path: 'a.txt', source: Buffer.from('a') };
      yield { path: 'b.txt', source: Buffer.from('b') };
      yield { path: 'c.txt', source: Buffer.from('// @generated') };
    }
    const first: FileRule = {
      id: 'first', name: 'one', level: 'warn',
      summary: 'first rule',
      guidance: 'first fix',
      matches: path => path === 'b.txt',
      check: () => ['one', 'two'],
    };
    const second: FileRule = {
      id: 'second', name: 'two', level: 'error',
      summary: 'second rule',
      guidance: 'second fix',
      matches: path => path.endsWith('.txt'),
      check: ({ source }) => [source.toString()],
    };
    const passing = { ...second, id: 'passing', check: () => [] };
    const result = runRules(files(), [first, second, passing]);
    expect(result).toEqual({
      checked: 2,
      violations: [
        {
          id: 'first', name: 'one', level: 'warn', summary: 'first rule', guidance: 'first fix',
          findings: [{ path: 'b.txt', message: 'one' }, { path: 'b.txt', message: 'two' }],
        },
        {
          id: 'second', name: 'two', level: 'error', summary: 'second rule', guidance: 'second fix',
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
