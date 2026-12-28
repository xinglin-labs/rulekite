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

  it.each([
    "function f(require) { return require('./local') }",
    "function f({load: require}) { return () => require('./local') }",
    "const f = ([require]) => require('./local')",
    "const f = function require() { return require('./local') }",
    "function f() { if (ok) { var require = lookup } return require('./local') }",
    "function f() { return require('./local'); function require() {} }",
    "const f = { run(require) { return require('./local') } }",
    "class Test { run(require) { return require('./local') } }",
    "try {} catch (require) { require('./local') }",
    "for (const require of callbacks) { require('./local') }",
    "{ const {require = loader} = options; require('./local') }",
    "{ const load = () => require('./local'); let require = lookup }",
  ])('skips calls shadowed by %s without affecting a sibling', source => {
    const program = parseScript('view.ts', source + "; require('./real');");
    expect(moduleReferences(program).map(ref => ref.value)).toEqual(['./real']);
  });

  it('recognizes imported runtime bindings and preserves ordinary module references', () => {
    const source = "import { lookup as require } from './utils'; require('./local'); import('./real');";
    expect(moduleReferences(parseScript('a.ts', source)).map(ref => ref.value)).toEqual(['./utils', './real']);
  });

  it.each([
    "import { createRequire as load } from 'node:module'; const require = load(import.meta.url);",
    "import * as mod from 'module'; const require = mod.createRequire(import.meta.url);",
    "declare const require: NodeRequire;",
    "import type { require } from './types';",
  ])('retains CommonJS lookups with %s', declaration => {
    const program = parseScript('module.ts', declaration + " require('./real');");
    expect(moduleReferences(program).map(ref => ref.value)).toContain('./real');
  });

  it.each([
    "function f(x = require('./real')) { var require = lookup; require('./local') }",
    "const f = (x = require('./real')) => { if (ok) { var require = lookup } require('./local') }",
    "const obj = { [require('./real')](require) { require('./local') } }",
    "class C { [require('./real')](require) { require('./local') } }",
    "class C { [require('./real')]() { function require() {} require('./local') } }",
  ])('resolves keys and defaults outside the method body: %s', source => {
    const refs = moduleReferences(parseScript('view.js', source));
    expect(refs.map(ref => ref.value)).toEqual(['./real']);
  });

  it.each([
    "const {createRequire} = require('node:module'); function f() { const require = createRequire(__filename);",
    "const {createRequire: make} = require('module'); function f() { const require = make(__filename);",
    "const mod = require('module'); function f() { const require = mod.createRequire(__filename);",
    "const mod = require(`node:module`); function f() { const require = mod.createRequire(__filename);",
    "const make = require('node:module').createRequire; function f() { const require = make(__filename);",
  ])('identifies Node loaders from CommonJS bindings: %s', prefix => {
    const program = parseScript('view.cjs', prefix + " return require('./real') }");
    expect(moduleReferences(program).map(ref => ref.value)).toEqual([expect.stringMatching(/^(node:)?module$/), './real']);
  });

  it.each([
    "function f(x = require('./local'), require = custom) {}",
    "function f(require) { const obj = { [require('./local')]() {} } }",
    "const {createRequire} = require('custom'); function f(){ const require=createRequire(); require('./local') }",
    "const {createRequire} = require('node:module'); function f(createRequire) { const require=createRequire(); require('./local') }",
    "import {createRequire} from 'node:module'; function f(createRequire) { const require=createRequire(); require('./local') }",
    "function f(require){const {createRequire}=require('module'); return () => {const require=createRequire(); require('./local')}}",
  ])('does not trust shadowed loaders or parameters: %s', source => {
    expect(moduleReferences(parseScript('view.js', source)).map(ref => ref.value)).not.toContain('./local');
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
    ['src/UI.js/index.ts', './ui.js/', './UI.js/'],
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

  it('leaves an existing asset to asset-path-case even when a declaration has different casing', () => {
    const { find } = lookup(['src/logo.svg', 'src/Logo.svg.d.ts'], { '@': 'src' });
    expect(find('./logo.svg')).toEqual([]);
    expect(find('@/logo.svg')).toEqual([]);
    expect(find('./LOGO.svg')).toEqual([]);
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

  it('resolves a trailing slash only as a directory and keeps it in the correction', () => {
    const context = createPathContext(() => [
      'src/helpers/index.js', 'src/Helpers.js', 'src/Standalone.js', 'src/Tools/index.js', 'src/tools/index.cjs',
    ]);
    const rule = importPathCase({ '@': 'src' }, 'error', [], context);
    const check = (value: string) => rule.check({
      path: 'src/main.cjs', source: Buffer.from('require(' + JSON.stringify(value) + ')'),
    });
    expect(check('./Helpers/')).toEqual([expect.stringContaining('Use "./helpers/"')]);
    expect(check('@/Helpers/')).toEqual([expect.stringContaining('Use "@/helpers/"')]);
    expect(check('./helpers/')).toEqual([]);
    expect(check('./standalone/')).toEqual([]);
    expect(check('./Helpers')).toEqual([]);
    const ambiguous = check('./TOOLS/');
    expect(ambiguous).toHaveLength(1);
    expect(ambiguous[0]).toContain('src/Tools/index.js');
    expect(ambiguous[0]).toContain('src/tools/index.cjs');
    expect(ambiguous[0]).not.toContain('Use "');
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
