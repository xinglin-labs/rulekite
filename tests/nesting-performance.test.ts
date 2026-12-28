import { describe, expect, it, vi } from 'vitest';
import { createGraph } from '../src/rules/invalid-html-nesting/graph.js';
import { checkNesting } from '../src/rules/invalid-html-nesting/index.js';
import { Modules } from '../src/rules/invalid-html-nesting/modules.js';
import { parseScript } from '../src/rules/path-case/scripts.js';

const oldTag = 'export const Tag = "span"';
const newTag = 'export const Tag = "button"';
const entry = "import {Control} from './boundary'; export default () => <button><Control/></button>";
const service = "import {Tag} from './tag'; export class Service { log() { report(Tag) } }";
const bridge = `
  import {Tag} from './tag';
  class Boundary { componentDidCatch() { log(Tag) } }
  export function Control() { return <span/> }
`;

function snapshots(boundary: string, extras: Record<string, string> = {}) {
  const files = { 'boundary.tsx': boundary, 'entry.tsx': entry, ...extras };
  return {
    current: new Map(Object.entries({ ...files, 'tag.ts': newTag })),
    before: new Map(Object.entries({ ...files, 'tag.ts': oldTag })),
    edited: new Set(['tag.ts']),
  };
}

describe('caller analysis without repeated rendering', () => {
  it('still verifies every transitive caller but avoids evaluating unchanged downstream trees', () => {
    const pages = Object.fromEntries(Array.from({ length: 80 }, (_, i) => ['page-' + i + '.tsx', entry]));
    const boundary = "import {Service} from './service'; export function Control(){ return <span/> }";
    const { current, before, edited } = snapshots(boundary, { ...pages, 'service.ts': service });
    const parse = vi.fn(parseScript);
    const load = vi.spyOn(Modules.prototype, 'load');
    try {
      expect(checkNesting(current, before, edited, parse).findings).toEqual([]);
      const parsed = new Set(parse.mock.calls.map(([name]) => name));
      const loaded = new Set(load.mock.calls.map(([name]) => name));
      expect(parsed).toContain('boundary.tsx');
      expect(loaded).not.toContain('boundary.tsx');
      for (const name of Object.keys(pages)) {
        expect(parsed).toContain(name);
        expect(loaded).not.toContain(name);
      }
    } finally {
      load.mockRestore();
    }
  });

  it.each([
    'class Boundary { handle() { return <Control Host={Tag}/> } }',
    'export function Other(){ return <Control Host={Tag}/> }',
  ])('does not promote a historical caller issue after fixing %s', use => {
    const { current, before, edited } = snapshots(`
      import {Tag} from './tag';
      export const Control = ({Host}) => <Host><button/></Host>;
      ${use}
    `, { 'entry.tsx': "import {Control} from './boundary'; export const View=()=> <Control Host='button'/>" });
    expect(checkNesting(before, current, edited).findings).toEqual([]);
    expect(checkNesting(current, before, edited).findings).toEqual([
      { path: 'boundary.tsx', message: expect.stringContaining('<button> inside <button>') },
    ]);
  });

  it('keeps a new caller violation even when another use in the definition file was already invalid', () => {
    const { current, before, edited } = snapshots(`
      export const Control = ({Host}) => <Host><button/></Host>;
      export const Other = () => <Control Host="button"/>;
    `, { 'entry.tsx': `
      import {Control} from './boundary';
      import {Tag} from './tag';
      export const View = () => <Control Host={Tag}/>;
    ` });
    expect(checkNesting(current, before, edited).findings).toEqual([
      { path: 'entry.tsx', message: expect.stringContaining('<button> inside <button>') },
    ]);
    expect(checkNesting(before, current, edited).findings).toEqual([]);
  });

  it('checks a changed relationship within a non-render method at the direct caller', () => {
    const { current, before, edited } = snapshots(bridge.replace('log(Tag)', 'return <button><Tag/></button>'));
    expect(checkNesting(current, before, edited).findings).toEqual([
      { path: 'boundary.tsx', message: expect.stringContaining('<button> inside <button>') },
    ]);
  });

  it.each([
    "import {Tag} from './tag'; export class Control { render() { return <Tag/> } }",
    "import {Tag} from './tag'; export class Control { ['render']() { return <Tag/> } }",
    "import * as ui from './tag'; export class Control { render() { return <ui.Tag/> } }",
    bridge.replace('<span/>', '<Tag/>'),
    bridge.replace('<span/>', "build(Tag)") + 'function build(T) { return <T/> }',
    bridge.replace('<span/>', "<Local/>") + "const Local = require('./tag').Tag",
    bridge.replace('<span/>', "<Local/>") + "import {Tag as Local} from './tag'",
  ])('retains a rendering dependency in %s', boundary => {
    const { current, before, edited } = snapshots(boundary);
    expect(checkNesting(current, before, edited).findings).toEqual([
      { path: 'entry.tsx', message: expect.stringContaining('<button> inside <button>') },
    ]);
  });

  it('follows a longer route to a previously visited module through a cycle', () => {
    const boundary = `
      import {Service} from './service';
      import {Host} from './barrel';
      export const Control = () => <Host/>;
    `;
    const { current, before, edited } = snapshots(boundary, {
      'service.ts': service,
      'barrel.ts': "export {Tag as Host} from './tag'; export * from './boundary'",
    });
    expect(checkNesting(current, before, edited).findings.map(f => f.path)).toEqual(['entry.tsx']);
  });

  it.each([
    "export {Tag as Host} from './tag'",
    "export * from './tag'",
    "export {Tag as Host}",
    "export const load = () => import('./tag')",
    "export const load = () => require('./tag')",
    'export class Example extends Tag {}',
    'export class Example { render() { return Tag } }',
    'export class Example { [method]() { return Tag } }',
    'export class Example { render = () => Tag }',
    'export const render = () => Tag',
    'export default Tag',
    'module.exports = Tag',
    'report(Tag)',
  ])('preserves a potential second use through %s', extra => {
    const { current, before, edited } = snapshots("import './service';", { 'service.ts': service + ';' + extra });
    const paths = createGraph(current).possibleChanges(edited, createGraph(before));
    expect(paths).toContain('entry.tsx');
  });

  it('never treats edited services or pages as identical', () => {
    const { current, before, edited } = snapshots("import './service';", { 'service.ts': service });
    before.set('service.ts', "export {Tag} from './tag'");
    edited.add('service.ts');
    expect(createGraph(current).possibleChanges(edited, createGraph(before))).toContain('entry.tsx');
    before.set('entry.tsx', 'export default () => null');
    current.set('entry.tsx', entry + '; const invalid = <button><button/></button>');
    edited.add('entry.tsx');
    expect(checkNesting(current, before, edited).findings.map(f => f.path)).toEqual(['entry.tsx']);
  });
});

describe('import candidates', () => {
  it.each([
    "const Tag = (require)('./tag').Tag",
    "const Tag = (( require )) (('./tag')).Tag",
    "const Tag = (require /* loader */)('./tag').Tag",
    "const load = name => import(name); const Tag = (require)('./tag').Tag",
    "const load = name => require(name); const Tag = (require)('./tag').Tag",
  ])('checks a changed dependency through a wrapped loader: %s', load => {
    const { current, before, edited } = snapshots('', {
      'entry.tsx': load + '; export const View = () => <button><Tag/></button>',
    });
    expect(checkNesting(current, before, edited).findings).toEqual([
      { path: 'entry.tsx', message: expect.stringContaining('<button> inside <button>') },
    ]);
    expect(checkNesting(before, current, edited).findings).toEqual([]);
  });

  it('avoids parsing unrelated Array.from calls without hiding real imports', () => {
    const parse = vi.fn(parseScript);
    const files = new Map([
      ['tag.ts', newTag],
      ['other.ts', 'export const values = Array.from(items)'],
      ['resolve.ts', "const filename = (require).resolve('./tag')"],
      ['nested.ts', "const view = require (( './tag' ))"],
      ['dynamic.ts', "const load = () => import( /* comment */ './tag')"],
      ['named.ts', "import {Tag} from './tag'; Array.from([Tag])"],
      ['escaped.ts', "export {Tag} from './t\\u0061g'"],
    ]);
    expect([...createGraph(files, parse).callers(['tag.ts'])].sort()).toEqual(
      ['tag.ts', 'nested.ts', 'dynamic.ts', 'named.ts', 'escaped.ts'].sort(),
    );
    expect(parse.mock.calls.map(([file]) => file)).not.toContain('other.ts');
  });
});
