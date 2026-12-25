import { describe, expect, it } from 'vitest';
import { countLines, maxFileLines } from '../src/rules/max-file-lines.js';

describe('max-file-lines physical lines', () => {
  it.each([
    ['', 0],
    ['a', 1],
    ['\n', 1],
    ['\r\n', 1],
    ['a\r\nb\nc\rd', 4],
    ['a\n\n', 2],
    ['x'.repeat(100_000), 1],
    ['\n'.repeat(50) + '// comment\n'.repeat(80) + 'run();\n'.repeat(420), 550],
  ] as const)('counts physical lines in case %#', (source, expected) => {
    expect(countLines(Buffer.from(source))).toBe(expected);
  });

  it('allows 500 lines with or without the final terminator', () => {
    const rule = maxFileLines(500, 'error', []);
    for (const ending of ['', '\r\n', '\n']) {
      const source = Buffer.from('a\n'.repeat(499) + 'b' + ending);
      expect(rule.check({ path: 'app.ts', source })).toEqual([]);
      const extra = Buffer.concat([source, Buffer.from(ending ? '\n' : '\n\n')]);
      expect(rule.check({ path: 'app.ts', source: extra })).toEqual(['501 lines (+1)']);
    }
  });
});
