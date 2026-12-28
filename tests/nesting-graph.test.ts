import { describe, expect, it } from 'vitest';
import { createGraph } from '../src/rules/invalid-html-nesting/graph.js';

const graph = (files: Record<string, string>) => createGraph(new Map(Object.entries(files)));
const leaf = 'export default function Item() { return <button /> }';
const barrel = "export { default as Item } from './item'";
const page = "import {Item} from './ui'; export const Page = () => <Item />";

describe('staged value dependencies', () => {
  it('walks named and star re-exports, handles cycles and keeps non-JSX bridges', () => {
    const modules = graph({
      'ui/item.tsx': leaf,
      'ui/index.ts': barrel + "; export * from '../index'",
      'index.ts': "export * from './ui'",
      'page.tsx': page,
      'other.tsx': "import {Item} from './index'; const a = <Item />",
      'unrelated.tsx': leaf,
    });
    expect(new Set(modules.callers(['ui/item.tsx']))).toEqual(new Set([
      'ui/item.tsx', 'ui/index.ts', 'index.ts', 'page.tsx', 'other.tsx',
    ]));
    expect(modules.isWeb('ui/index.ts')).toBe(false);
    expect(new Set(modules.callers([]))).toEqual(new Set());
  });

  it('keeps side effects, mixed imports, nested require, TypeScript aliases and literal import()', () => {
    const sources = [
      "import './item'",
      "import { type X, Button } from './item'",
      "export { type X, Button } from './item'",
      "export * as UI from './item'",
      'function load() { return import(`./item`) }',
      "function load() { return require('./item') }",
      "import UI = require('./item')",
      "const nested = require(('./item'))",
      "export/* note */*from/* note */'./item'",
      "const load = () => import(/* webpack */ './item')",
      "import { Button } from './it\\u0065m'",
      "export { Button } from './it\\x65m'",
      "const view = require\n ('./item')",
    ];
    const names = sources.map((_, i) => 'load-' + i + '.ts');
    const modules = graph({ 'item.tsx': leaf, ...Object.fromEntries(names.map((p, i) => [p, sources[i]!])) });
    expect(new Set(modules.callers(['item.tsx']))).toEqual(new Set(['item.tsx', ...names]));
    for (const file of names) expect(modules.imports(file)).toEqual(['./item']);
  });

  it('reuses shared modules across renders even when a barrel exceeds the scan window', () => {
    const paths = Array.from({ length: 100 }, (_, i) => 'item-' + i + '.tsx');
    const modules = graph(Object.fromEntries(paths.map(path => [path, leaf])));
    for (const path of paths) modules.program(path);
    const shared = paths.map(path => modules.program(path));
    for (const [i, path] of paths.entries()) {
      expect(shared[i]).toBeDefined();
      expect(modules.program(path)).toBe(shared[i]);
    }
  });

  it('rejects candidate edges from comments, strings, erased types and dynamic specifiers', () => {
    const modules = graph({
      'item.tsx': leaf,
      'index.ts': [
        "// import Item from './item';",
        'const s = "require(\'./item\')";',
        "import type Item from './item';",
        "import { type Name } from './item';",
        "export { type Info } from './item';",
        "export type * from './item';",
        "type T = typeof import('./item');",
        "const x = require('./item' + suffix);",
        'import(`./${file}`);',
      ].join('\n'),
      'unsupported.tsx': "import Item from './item'; const fail = <",
    });
    expect(new Set(modules.callers(['item.tsx']))).toEqual(new Set(['item.tsx']));
    expect(modules.imports('index.ts')).toEqual([]);
    expect(modules.program('unsupported.tsx')).toBeUndefined();
    expect(modules.program('missing.tsx')).toBeUndefined();
  });
});

describe('local module resolution', () => {
  const local = (path: string) => ({ kind: 'local', path });
  const unresolved = { kind: 'unresolved' };
  const ambiguous = { kind: 'ambiguous' };

  it('handles path segments, explicit runtime files, TS extension substitutions and index directories', () => {
    const modules = graph({
      'index.ts': barrel, 'src/index.ts': barrel, 'src/child.ts': '', 'src/file.tsx': leaf,
      'src/file.d.ts': '', 'src/file.js': leaf, 'src/typed.tsx': leaf, 'src/load.mts': '', 'src/cjs.cts': '',
      'src/ui/thing.types.ts': '', 'src/item.d.ts': '', 'src/foo.ts': '', 'src/foo/index.ts': '',
    });
    const resolve = (s: string) => modules.resolve('src/child.ts', s);
    expect(resolve('.')).toEqual(local('src/index.ts'));
    expect(resolve('..')).toEqual(local('index.ts'));
    expect(resolve('./file.js')).toEqual(local('src/file.js'));
    expect(resolve('./typed.js')).toEqual(local('src/typed.tsx'));
    expect(resolve('./load.mjs')).toEqual(local('src/load.mts'));
    expect(resolve('./cjs.cjs')).toEqual(local('src/cjs.cts'));
    expect(resolve('./foo')).toEqual(local('src/foo.ts'));
    expect(resolve('./foo/')).toEqual(local('src/foo/index.ts'));
    expect(resolve('./ui/thing.types')).toEqual(local('src/ui/thing.types.ts'));
    expect(resolve('./item')).toEqual(unresolved);
    expect(resolve('./FILE.js')).toEqual(unresolved);
    expect(resolve('/absolute')).toEqual(unresolved);
    expect(resolve('react')).toEqual(unresolved);
  });

  it('reads staged JSONC, local extends, baseUrl and path patterns without consulting the checkout', () => {
    const modules = graph({
      'tsconfig.base.json': `{
        // Shared compiler options
        "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["absent/*", "src/*"], "ui": ["src/ui"], }, },
      }`,
      'app/tsconfig.json': '{"extends": "../tsconfig.base"}',
      'app/page.tsx': "import Item from '@/ui/item'; import {Widget} from 'ui'; import 'src/shared'",
      'src/ui/item.tsx': leaf, 'src/ui/index.ts': barrel, 'src/shared.ts': '',
      'ui.ts': '', 'pkg/package.json': '{"name":"ui","main":"index.ts"}', 'pkg/index.ts': '',
    });
    expect(modules.resolve('app/page.tsx', '@/ui/item')).toEqual(local('src/ui/item.tsx'));
    expect(modules.resolve('app/page.tsx', 'ui')).toEqual(local('src/ui/index.ts'));
    expect(modules.resolve('app/page.tsx', 'src/shared')).toEqual(local('src/shared.ts'));
    expect(new Set(modules.callers(['src/ui/item.tsx']))).toContain('app/page.tsx');
  });

  it('retains multiple reachable paths for discovery but never guesses a component implementation', () => {
    const config = '{"compilerOptions":{"paths":{"@/*":["./src/*"]}}}';
    const modules = graph({
      'tsconfig.json': config,
      'src/item.tsx': leaf,
      'embedded/jsconfig.json': config,
      'embedded/src/item.tsx': leaf,
      'embedded/page.jsx': "import X from '@/item'; const page = <X/>",
    });
    expect(new Set(modules.callers(['src/item.tsx']))).toContain('embedded/page.jsx');
    expect(new Set(modules.callers(['embedded/src/item.tsx']))).toContain('embedded/page.jsx');
    expect(modules.resolve('embedded/page.jsx', '@/item')).toEqual(ambiguous);
  });

  it('follows workspace names, package exports, subpaths, TS sources and conditional entry points', () => {
    const modules = graph({
      'packages/ui/package.json': JSON.stringify({
        name: '@org/ui',
        exports: {
          '.': { types: './src/index.d.ts', import: './src/index.js' },
          './icons/*': './src/icons/*.tsx',
          './mixed': { default: './src/a.ts', browser: './src/b.ts' },
        },
      }),
      'packages/ui/src/index.ts': barrel,
      'packages/ui/src/item.tsx': leaf,
      'packages/ui/src/icons/check.tsx': leaf,
      'packages/ui/src/a.ts': '', 'packages/ui/src/b.ts': '',
      'packages/shared/package.json': '{"name":"shared","main":"lib/root.js"}',
      'packages/shared/lib/root.ts': '',
      'apps/web/page.tsx': "import { Item } from '@org/ui'; import '@org/ui/mixed'; import 'shared'",
    });
    expect(modules.resolve('apps/web/page.tsx', '@org/ui')).toEqual(local('packages/ui/src/index.ts'));
    expect(modules.resolve('apps/web/page.tsx', '@org/ui/icons/check')).toEqual(local('packages/ui/src/icons/check.tsx'));
    expect(modules.resolve('apps/web/page.tsx', 'shared')).toEqual(local('packages/shared/lib/root.ts'));
    expect(modules.resolve('apps/web/page.tsx', '@org/ui/mixed')).toEqual(ambiguous);
    expect(modules.resolve('apps/web/page.tsx', '@org/ui/src/item')).toEqual(unresolved);
    for (const file of ['item.tsx', 'a.ts', 'b.ts']) {
      expect(new Set(modules.callers(['packages/ui/src/' + file]))).toContain('apps/web/page.tsx');
    }
  });
});

describe('eligibility and changes across snapshots', () => {
  it('dispatches by package, runtime and file, keeping unmarked shared JSX eligible', () => {
    const manifest = (name: string) => JSON.stringify({ dependencies: { [name]: '*' } });
    const modules = graph({
      'service/package.json': manifest('@nestjs/core'),
      'service/main.ts': 'console.log("Ready")',
      'service/main.js': 'const html = "<button><button /></button>"; if (x<y) serve(html)',
      'service/dom.js': 'const node = document.createElement("button")',
      'native/package.json': manifest('react-native'),
      'native/view.tsx': leaf, 'native/view.web.tsx': leaf,
      'native/web/package.json': manifest('next'), 'native/web/view.tsx': leaf,
      'other/package.json': manifest('solid-js'), 'other/view.tsx': leaf,
      'src/view.tsx': leaf, 'src/view.js': leaf,
      'src/runtime.ts': "import {createElement as h} from 'react'; h('div');",
      'src/pragma.tsx': '/** @jsxImportSource preact */\n' + leaf,
      'src/view.android.tsx': leaf, 'src/view.d.ts': 'export declare const View: any',
      'vue/tsconfig.json': '{"compilerOptions":{"jsxImportSource":"vue"}}',
      'vue/file.tsx': leaf,
    });
    for (const f of ['native/view.web.tsx', 'native/web/view.tsx', 'src/view.tsx', 'src/view.js', 'src/runtime.ts']) {
      expect(modules.isWeb(f), f).toBe(true);
    }
    for (const f of ['service/main.ts', 'native/view.tsx', 'other/view.tsx', 'src/pragma.tsx', 'src/view.android.tsx',
      'src/view.d.ts', 'vue/file.tsx', 'missing.tsx', 'service/main.js', 'service/dom.js']) expect(modules.isWeb(f), f).toBe(false);
  });

  it('rechecks unchanged imports after creation, deletion, shadowing and changes of aliases', () => {
    const inputs = {
      'page.tsx': page,
      'ui/index.ts': barrel,
      'ui/item/index.tsx': leaf,
      'comment.ts': "// import './ui/item';",
      'type.ts': "import type Item from './ui/item'",
    };
    const before = graph(inputs);
    const after = graph({ ...inputs, 'ui/item.tsx': leaf });
    expect(after.retargeted(before)).toEqual(new Set(['ui/index.ts']));
    expect(before.retargeted(after)).toEqual(new Set(['ui/index.ts']));
    expect(new Set(after.callers(after.retargeted(before)))).toEqual(new Set(['ui/index.ts', 'page.tsx']));
    const alias = (path: string) => graph({
      'tsconfig.json': JSON.stringify({ compilerOptions: { paths: { 'ui': [path] } } }),
      'a.tsx': leaf, 'b.tsx': leaf, 'page.tsx': "import Item from 'ui'",
    });
    expect(alias('b').retargeted(alias('a'))).toEqual(new Set(['page.tsx']));
    expect(alias('b').retargeted(alias('missing'))).toEqual(new Set(['page.tsx']));
  });

  it('does not mark every caller as retargeted after a content or unrelated package script change', () => {
    const before = { 'page.tsx': page, 'ui.tsx': leaf, 'package.json': '{"scripts":{"test":"x"}}' };
    expect(graph({ ...before, 'ui.tsx': leaf + '\n' }).retargeted(graph(before))).toEqual(new Set());
    expect(graph({ ...before, 'package.json': '{}' }).retargeted(graph(before))).toEqual(new Set());
    const native = graph({ ...before, 'package.json': '{"dependencies":{"react-native":"*"}}' });
    expect(native.retargeted(graph(before))).toEqual(new Set(['page.tsx', 'ui.tsx']));
  });
});
