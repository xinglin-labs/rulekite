import { describe, expect, it, vi } from 'vitest';
import { runRules, type FileRule } from '../src/rules/engine.js';
import { report } from '../src/reporter.js';

describe('staged file rules', () => {
  it('enables only RK001 and preserves the staged violation format', () => {
    const source = Buffer.from('x\n'.repeat(501));
    const result = runRules([
      { path: 'readme.md', source },
      { path: 'one.ts', source },
      { path: 'two\nlines.scss', source },
      { path: 'generated.js', source: Buffer.concat([Buffer.from('// @generated\n'), source]) },
    ]);
    expect(result.checked).toBe(2);
    expect(result.failures.map(group => group.id)).toEqual(['RK001']);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(report(result)).toBe(1);
      expect(log.mock.calls.flat()).toEqual([
        'RuleKite RK001: exceeded the 500-line limit.',
        '  "one.ts": 501 lines (+1)',
        '  "two\\nlines.scss": 501 lines (+1)',
        'Commit blocked. Split the listed files and stage the changes again.',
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
      id: 'first',
      summary: 'first rule',
      guidance: 'first fix',
      matches: path => path === 'b.txt',
      check: () => ['one', 'two'],
    };
    const second: FileRule = {
      id: 'second',
      summary: 'second rule',
      guidance: 'second fix',
      matches: path => path.endsWith('.txt'),
      check: ({ source }) => [source.toString()],
    };
    const passing = { ...second, id: 'passing', check: () => [] };
    expect(runRules(files(), [first, second, passing])).toEqual({
      checked: 2,
      failures: [
        {
          id: 'first', summary: 'first rule', guidance: 'first fix',
          findings: [{ path: 'b.txt', message: 'one' }, { path: 'b.txt', message: 'two' }],
        },
        {
          id: 'second', summary: 'second rule', guidance: 'second fix',
          findings: [{ path: 'a.txt', message: 'a' }, { path: 'b.txt', message: 'b' }],
        },
      ],
    });
  });
});
