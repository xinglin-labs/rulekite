import { describe, expect, it, vi } from 'vitest';
import { readConfig } from '../src/config.js';
import { assetPathCase } from '../src/rules/asset-path-case/index.js';
import { importPathCase } from '../src/rules/import-path-case/index.js';
import { moduleReferences } from '../src/rules/import-path-case/references.js';
import { createPathContext } from '../src/rules/path-case/references.js';
import { parseScript } from '../src/rules/path-case/scripts.js';

function config(options: unknown) {
  return readConfig(JSON.stringify({ rules: { 'import-path-case': { options } } })).rules['import-path-case'];
}

function lookup(paths: string[], aliases = {}) {
  const read = vi.fn(() => paths);
  const rule = importPathCase(aliases, 'error', [], createPathContext(read));
  const find = (value: string, path = 'src/main.ts') =>
    rule.check({ path, source: Buffer.from('import ' + JSON.stringify(value) + ';') });
  return { find, read };
}

describe('import-path-case settings', () => {
  it('defaults to error without inheriting any asset settings', () => {
    const settings = readConfig('{"rules":{"asset-path-case":{"level":"off","options":{"aliases":{"@":"img"}}}}}');
    expect(settings.rules['import-path-case']).toEqual({ level: 'error', exclude: [], options: { aliases: {} } });
    expect(config({ aliases: { '@/': './src/' } }).options.aliases).toEqual({ '@': 'src' });
  });

  it.each([
    { aliases: [] }, { aliases: null }, { aliases: { '@': '../src' } }, { aliases: { '@': 'src', '@/': 'lib' } },
    { aliases: { 'a//b': 'lib' } }, { aliases: { '@': '/absolute' } }, { publicDir: 'src' }, { extensions: ['.vue'] },
  ])('rejects invalid and asset-only options %#', options => {
    expect(() => config(options)).toThrow(/rules\.import-path-case\.options/);
  });
});

describe('literal module references', () => {
  it('finds imports, re-exports, type queries and nested loads at one-based locations', () => {
    const source = [
      "import A from './A';",
      "import './B';",
      "import type { C } from './C';",
      "export { D } from './D';",
      "export * from './E';",
      "export const load = () => import('./F');",
      "type G = typeof import('./G');",
      "const H = require('./H');",
      "export type { I } from './I';",
      "const J = import(`./J`);",
      "type K = import('./K').K;",
      "import L = require('./L');",
    ];
    const refs = moduleReferences(parseScript('src/test.ts', source.join('\r\n')));
    expect(refs).toEqual(source.map((line, index) => ({
      kind: 'import', line: index + 1, column: line.indexOf('./') + 1, value: './' + String.fromCharCode(65 + index),
    })));
  });

  it('skips comments, unrelated strings, indirect calls and incomplete paths', () => {
    const source = [
      "// import './bad';",
      "const path = './bad'; const text = \"require('./bad')\";",
      "import(path); import(`./${name}`); import('./bad' + suffix);",
      "require(path); require(`./${name}`); require('./bad' + suffix);",
      "require.resolve('./bad'); obj.require('./bad'); fn('./bad');",
      "const ui = <div title='./bad'/>;",
    ].join('\n');
    expect(moduleReferences(parseScript('ui.tsx', source))).toEqual([]);
  });

  it('supports CommonJS top-level return and static template strings', () => {
    const refs = moduleReferences(parseScript('x.cjs', 'if (skip) return; require(`./Widget`);'));
    expect(refs.map(ref => ref.value)).toEqual(['./Widget']);
  });
});

describe('module path resolution', () => {
  it.each([
    ['src/UI/Panel.tsx', './ui/panel', './UI/Panel'],
    ['src/UI/Panel.tsx', './UI/Panel.TSX', './UI/Panel.tsx'],
    ['src/UI/index.ts', './ui', './UI'],
    ['src/UI/index.ts', './UI/Index', './UI/index'],
    ['src/Workspace.types.ts', './workspace.types', './Workspace.types'],
    ['src/Types.d.ts', './types', './Types'],
    ['src/Types.d.ts', './types.d.ts', './Types.d.ts'],
    ['src/Tools.js', './tools', './Tools'],
    ['lib/Tools.mjs', '../Lib/tools.mjs', '../lib/Tools.mjs'],
    ['src/Panel.tsx', './panel.js', './Panel.js'],
    ['src/Tools.ts', './tools.js', './Tools.js'],
    ['src/Types.d.ts', './types.js', './Types.js'],
    ['src/Tools.mts', './tools.mjs', './Tools.mjs'],
    ['src/Types.d.mts', './types.mjs', './Types.mjs'],
    ['src/Tools.cts', './tools.cjs', './Tools.cjs'],
    ['src/Types.d.cts', './types.cjs', './Types.cjs'],
  ])('preserves the import style of %s as %s', (path, wrong, corrected) => {
    const { find } = lookup([path]);
    expect(find(wrong)).toEqual([expect.stringContaining('Use "' + corrected + '"')]);
    expect(find(corrected)).toEqual([]);
  });

  it('keeps exact matches across inferred and explicit targets and lists every ambiguous match', () => {
    const { find } = lookup(['src/App.ts', 'src/app.js', 'src/APP/index.tsx']);
    expect(find('./App.js')).toEqual([]);
    expect(find('./app.js')).toEqual([]);
    expect(find('./APP')).toEqual([]);
    const result = find('./aPp');
    expect(result).toHaveLength(1);
    for (const file of ['src/App.ts', 'src/app.js', 'src/APP/index.tsx']) expect(result[0]).toContain(file);
    expect(result[0]).not.toContain('Use "');
  });

  it('uses runtime extension substitution only for TypeScript importers', () => {
    const { find } = lookup(['src/Tools.ts']);
    expect(find('./tools.js', 'src/main.jsx')).toEqual([]);
    expect(find('./tools.js', 'src/main.mts')).toEqual([expect.stringContaining('Use "./Tools.js"')]);
    expect(find('./tools.cjs')).toEqual([]);
  });

  it('skips packages, remote URLs and escaping paths before loading the index', () => {
    const { find, read } = lookup([], { '@': 'src' });
    for (const value of ['node:fs', 'vue', '@scope/tool', 'https://example.org/lib', '/root', '../../bad', '@/../bad']) {
      expect(find(value)).toEqual([]);
    }
    expect(read).not.toHaveBeenCalled();
  });

  it('shares one path index and one syntax tree per file with asset-path-case', () => {
    const read = vi.fn(() => ['src/Logo.svg', 'src/Panel.tsx']);
    const context = createPathContext(read);
    const assets = assetPathCase(readConfig().rules['asset-path-case'].options, 'error', [], context);
    const imports = importPathCase({}, 'error', [], context);
    const file = { path: 'src/page.js', source: Buffer.from("import './logo.svg'; import './panel';") };
    const program = context.script(file);
    expect(assets.check(file)).toEqual([expect.stringContaining('Use "./Logo.svg"')]);
    expect(imports.check(file)).toEqual([expect.stringContaining('Use "./Panel"')]);
    expect(context.script(file)).toBe(program);
    expect(imports.check({ ...file, source: Buffer.from("import './Panel';") })).toEqual([]);
    expect(read).toHaveBeenCalledTimes(1);
  });
});
