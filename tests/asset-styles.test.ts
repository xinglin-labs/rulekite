import { describe, expect, it } from 'vitest';
import { styleReferences } from '../src/rules/asset-path-case/styles.js';

describe('static stylesheet URLs', () => {
  it('locates each URL in rules, nested values and at-rules', () => {
    const source = [
      '@import url("./Theme.css");',
      '.icon {',
      '  background: image-set(url( /Logo.png ) 1x,',
      "    url('../Logo 2.png?v=1#top') 2x);",
      '  mask: URL(@icons/Mark.svg);',
      '}',
    ].join('\r\n');
    expect(styleReferences('app.css', source)).toEqual([
      { kind: 'style', line: 1, column: 14, value: './Theme.css' },
      { kind: 'style', line: 3, column: 30, value: '/Logo.png' },
      { kind: 'style', line: 4, column: 10, value: '../Logo 2.png?v=1#top' },
      { kind: 'style', line: 5, column: 13, value: '@icons/Mark.svg' },
    ]);
  });

  it('skips comments, strings and dynamic Sass expressions', () => {
    const source = [
      '// url(/Comment.svg)',
      '.logo {',
      '  content: "url(/Quoted.svg)";',
      '  background: url($file), url("#{$base}/Icon.svg"), url(var(--file));',
      '  &::before { mask: url(icon.svg), // url(/Ignored.svg)',
      '    url(../Icon.svg); }',
      '  /* url(/Another.svg) */',
      '}',
    ].join('\n');
    expect(styleReferences('app.SCSS', source)).toEqual([
      { kind: 'style', line: 5, column: 25, value: 'icon.svg' },
      { kind: 'style', line: 6, column: 9, value: '../Icon.svg' },
    ]);
  });

  it('keeps comment offsets and ignores source maps', () => {
    const source = '.a { src: url(/a.woff), /* url(/b.woff) */ url(/c.woff) }\n' +
      '/*# sourceMappingURL=data:application/json,%GG */';
    expect(styleReferences('fonts.css', source)).toEqual([
      { kind: 'style', line: 1, column: 15, value: '/a.woff' },
      { kind: 'style', line: 1, column: 48, value: '/c.woff' },
    ]);
  });

  it.each(['.a { background: url(/a.png)', '.a { mask: url("icon.svg); }'])(
    'rejects malformed CSS %#', source => {
      expect(() => styleReferences('app.css', source)).toThrow(/unclosed/i);
    },
  );
});
