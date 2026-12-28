import { describe, expect, it } from 'vitest';
import { analyze } from '../src/rules/invalid-html-nesting/analyze.js';
import { createGraph } from '../src/rules/invalid-html-nesting/graph.js';

const graph = (files: Record<string, string>) => createGraph(new Map(Object.entries(files)));
const invalid = 'export default <button><button /></button>';

describe('JSX runtime declarations', () => {
  it.each([
    '/* License */ const marker = "@jsxImportSource preact ";',
    '/* License */ const active = true; /* @jsxImportSource vue */',
    '/* Example: @jsxImportSource solid-js */',
    '/* License */ const doc = `\n * @jsxImportSource preact\n`;',
  ])('ignores text outside a leading directive in %s', prefix => {
    const modules = graph({ 'page.tsx': prefix + '\n' + invalid });
    expect(modules.isWeb('page.tsx')).toBe(true);
    expect(analyze(modules, 'page.tsx').size).toBe(1);
  });

  it.each([
    '/** @jsxImportSource preact */',
    '/* Copyright */\n// License\n/**\n * @jsxImportSource solid-js\n */',
    '// @jsxImportSource vue',
  ])('recognizes %s in the file header', prefix => {
    expect(graph({ 'page.tsx': prefix + '\n' + invalid }).isWeb('page.tsx')).toBe(false);
  });
});

describe('React factory imports without JSX', () => {
  it.each([
    ["export { createElement as h } from 'react'", 'h("p", null, h("div"))'],
    ["export { jsx as h } from 'react/jsx-runtime'", 'h("p", {children: h("div", {})})'],
    ["export { jsxDEV as h } from 'react/jsx-dev-runtime'", 'h("p", {children: h("div", {})})'],
  ])('follows %s through a cyclic barrel', (source, call) => {
    const modules = graph({
      'h.ts': source + "; export * from './index'",
      'index.ts': "export * from './h'",
      'view.ts': "import { h } from './index'; export const view = " + call,
    });
    expect(modules.isWeb('index.ts')).toBe(false);
    expect(modules.isWeb('view.ts')).toBe(true);
    expect(new Set(modules.callers(['h.ts']))).toContain('view.ts');
    const findings = [...analyze(modules, 'view.ts').values()];
    expect(findings).toHaveLength(1);
    expect(findings[0]!.message).toContain('<div> inside <p>');
  });

  it('supports a star export and a renamed factory in a plain JavaScript file', () => {
    const modules = graph({
      'react.js': "export * from 'react'",
      'view.js': "import {createElement as make} from './react'; export default make('p', null, make('div'))",
    });
    expect(modules.isWeb('view.js')).toBe(true);
    expect(analyze(modules, 'view.js').size).toBe(1);
  });

  it('does not parse ordinary TypeScript services to discover possible factories', () => {
    const files = new Map(Array.from({ length: 200 }, (_, i) => [
      'service-' + i + '.ts', "import { handler } from './handler'; handler();",
    ] as const));
    const modules = createGraph(files, () => { throw new Error('Unexpected parse'); });
    for (const file of files.keys()) expect(modules.isWeb(file)).toBe(false);
  });
});

describe('ambiguous local aliases', () => {
  it('retains both candidate edges without treating a local module as an external Next Link', () => {
    const link = 'export default ({children}) => children';
    const inputs = {
      'tsconfig.json': '{"compilerOptions":{"baseUrl":"."}}',
      'link.ts': "export { default as Link } from 'next/link'",
      'view.tsx': "import {Link} from './link'; export default <Link href='/'><a /></Link>",
    };
    const external = graph(inputs);
    expect(external.resolve('link.ts', 'next/link')).toEqual({ kind: 'unresolved' });
    expect(analyze(external, 'view.tsx').size).toBe(1);
    const local = graph({ ...inputs, 'next/link.tsx': link });
    expect(local.resolve('link.ts', 'next/link')).toEqual({ kind: 'local', path: 'next/link.tsx' });
    expect(analyze(local, 'view.tsx').size).toBe(0);
    const ambiguous = graph({ ...inputs, 'next/link.tsx': link, 'next/link.js': link });
    expect(ambiguous.resolve('link.ts', 'next/link')).toEqual({ kind: 'ambiguous' });
    expect(new Set(ambiguous.callers(['next/link.tsx']))).toContain('view.tsx');
    expect(new Set(ambiguous.callers(['next/link.js']))).toContain('view.tsx');
    expect(analyze(ambiguous, 'view.tsx').size).toBe(0);
  });
});
