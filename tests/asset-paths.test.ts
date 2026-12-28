import { describe, expect, it, vi } from 'vitest';
import { readConfig } from '../src/config.js';
import { createLookup } from '../src/rules/asset-path-case/paths.js';
import type { Reference } from '../src/rules/path-case/references.js';
import { createPathIndex } from '../src/rules/path-case/paths.js';

function config(options: unknown) {
  return readConfig(JSON.stringify({ rules: { 'asset-path-case': { options } } })).rules['asset-path-case'];
}

function lookup(paths: string[], options = {}) {
  const read = vi.fn(() => paths);
  const check = createLookup(config(options).options, createPathIndex(read));
  function find(value: string, kind: Reference['kind'] = 'url', path = 'src/ui/main.ts') {
    return check(path, { kind, value, line: 2, column: 4 });
  }
  return { read, find };
}

describe('asset-path-case settings', () => {
  it('keeps the default media types independent of the source file types', () => {
    const rule = readConfig().rules['asset-path-case'];
    expect(rule.level).toBe('error');
    expect(rule.options.publicDir).toBe('public');
    expect([...rule.options.extensions]).toEqual(expect.arrayContaining(['.png', '.ico', '.woff2', '.mp4', '.aac']));
    expect(rule.options.extensions.has('.ts')).toBe(false);
  });

  it('replaces or extends the defaults and treats extensions case-insensitively', () => {
    const paths = ['public/Image.PNG', 'public/Book.pdf'];
    const custom = lookup(paths, { extensions: ['.PDF'] });
    expect(custom.find('/image.png')).toBeUndefined();
    expect(custom.find('/book.PDF')).toContain('"/Book.pdf"');
    const extended = lookup(paths, { extensions: ['.pdf', '...'] });
    expect(extended.find('/image.png')).toContain('"/Image.PNG"');
    expect(extended.find('/book.pdf')).toContain('"/Book.pdf"');
  });

  it.each([
    { publicDir: '' }, { publicDir: ['public'] }, { publicDir: '/root' }, { publicDir: 'C:/static' },
    { publicDir: 'dist/../other' }, { aliases: { '@': '..' } }, { aliases: { logo: false } },
    { aliases: { '/': 'public' } }, { aliases: { '@': 'src', '@/': 'icons' } }, { aliases: [] },
    { extensions: '...' }, { extensions: ['png'] }, { extensions: [1] }, { unknown: true },
  ])('rejects invalid options %#', options => {
    expect(() => config(options)).toThrow(/asset-path-case\.options/);
  });
});

describe('indexed asset paths', () => {
  it('builds a single lookup lazily, accepting exact paths and ignoring missing assets', () => {
    const { find, read } = lookup(['public/Icon/Logo.PNG']);
    expect(find('/some.txt')).toBeUndefined();
    expect(read).not.toHaveBeenCalled();
    expect(find('/Icon/Logo.PNG')).toBeUndefined();
    expect(find('/Icon/missing.png')).toBeUndefined();
    expect(find('/icon/logo.png')).toContain('2:4 "/icon/logo.png" differs from "public/Icon/Logo.PNG"');
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('prefers exact matches and reports all ambiguous candidates once without a guessed fix', () => {
    const { find } = lookup(['public/Icons/Logo.svg', 'public/icons/logo.svg']);
    expect(find('/icons/logo.svg')).toBeUndefined();
    const finding = find('/icons/LOGO.svg');
    expect(finding).toContain('"public/Icons/Logo.svg", "public/icons/logo.svg"');
    expect(finding).not.toContain('Use "');
  });

  it('keeps query, fragment, URL escapes and unicode text in the suggested path', () => {
    const { find } = lookup(['apps/web/public/图标/Logo Mark.SVG', 'apps/web/public/One%20Two.svg'],
      { publicDir: './apps/web/public/' });
    expect(find('/图标/logo%20mark.svg?x=y#sprite')).toContain('Use "/图标/Logo%20Mark.SVG?x=y#sprite"');
    expect(find('/%E5%9B%BE%E6%A0%87/%6cogo%20Mark.%73vg')).toContain('Use "/%E5%9B%BE%E6%A0%87/%4Cogo%20Mark.%53VG"');
    expect(find('/one%2520two.svg')).toContain('Use "/One%2520Two.svg"');
    expect(find('/one%20two.svg')).toBeUndefined();
  });

  it('resolves local imports and stylesheet URLs relative to their own source file', () => {
    const { find } = lookup(['src/Icons/Logo.svg', 'src/ui/Fonts/Body.woff2']);
    expect(find('../icons/logo.svg', 'import')).toContain('Use "../Icons/Logo.svg"');
    expect(find('../icons/logo.svg', 'url')).toBeUndefined();
    expect(find('../icons/logo.svg?v=2#id', 'style')).toContain('Use "../Icons/Logo.svg?v=2#id"');
    expect(find('fonts/body.woff2', 'style')).toContain('Use "Fonts/Body.woff2"');
    expect(find('./fonts/Body.woff2', 'style')).toContain('Use "./Fonts/Body.woff2"');
    expect(find('fonts/body.woff2', 'import')).toBeUndefined();
  });

  it('requires explicit alias segments and picks the longest matching prefix', () => {
    const { find } = lookup(['src/ui/Icon.svg', 'public/Alt.svg', 'src/Logo.png'], {
      aliases: { '@': 'src/', '@/ui/': 'public', '@assets': 'src/ui' },
    });
    expect(find('@/ui/alt.svg', 'import')).toContain('Use "@/ui/Alt.svg"');
    expect(find('@assets/icon.svg', 'import')).toContain('Use "@assets/Icon.svg"');
    expect(find('@assets/icon.svg', 'style')).toContain('Use "@assets/Icon.svg"');
    expect(find('@/logo.png', 'import')).toContain('Use "@/Logo.png"');
    expect(find('@/logo.png', 'url')).toBeUndefined();
    expect(find('@scope/logo.png', 'import')).toBeUndefined();
  });

  it('skips remote, invalid and escaping paths before consulting the index', () => {
    const { find, read } = lookup([]);
    for (const path of ['https://test/logo.png', '//cdn/logo.png', 'data:image/svg+xml,x.svg',
      '/%2Flogo.png', '/%5Clogo.png', '/%ZZ.svg', '/%00.svg', '/%2e%2E/logo.png', '/../Logo.png']) {
      expect(find(path, 'style')).toBeUndefined();
    }
    expect(find('../../../logo.png', 'import')).toBeUndefined();
    expect(read).not.toHaveBeenCalled();
  });
});
