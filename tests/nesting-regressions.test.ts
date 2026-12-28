import { describe, expect, it } from 'vitest';
import { checkNesting } from '../src/rules/invalid-html-nesting/index.js';
import { useStagedRepo } from './staged-repo.js';

function changed(action: string, previous: string, page = '<button><Action/></button>') {
  const files = (source: string) => new Map([
    ['page.tsx', "import Action from './action'; export default () => " + page],
    ['action.tsx', source],
  ]);
  return checkNesting(files(action), files(previous), new Set(['action.tsx'])).findings;
}

describe('unchanged callers', () => {
  it.each([
    ['<Action href="/go"/>', '({href}) => <div><a href={href}/></div>', '<a> inside <button>'],
    ['<Action/>', '({Tag="div"}) => <Tag><button/></Tag>', '<button> inside <button>'],
    ['<Action>Hello</Action>', '({children}) => <div>{children}</div>', 'text inside <ul>'],
  ])('uses concrete props and defaults in %s', (page, body, issue) => {
    const before = 'export default ' + body;
    const now = before.replaceAll('div', issue.includes('<ul>') ? 'ul' : 'button');
    expect(changed(now, before, page)).toEqual([{ path: 'page.tsx', message: expect.stringContaining(issue) }]);
    expect(changed(before, now, page)).toEqual([]);
  });

  it('does not infer a link when href is omitted', () => {
    const body = 'export default ({href}) => <div><a href={href}/></div>';
    expect(changed(body.replaceAll('div', 'button'), body, '<Action/>')).toEqual([]);
  });

  const one = 'export default () => <button/>';
  const two = 'export default () => <>\n<button/>\n<button/>\n</>';
  it('subtracts only one historical instance after moving the original element', () => {
    expect(changed(two, one)).toEqual([{ path: 'page.tsx', message: expect.stringContaining('"action.tsx":3:1') }]);
    expect(changed(one, two)).toEqual([]);
    expect(changed('\n' + one, one)).toEqual([]);
  });

  it('matches stationary siblings first', () => {
    expect(changed(two, two.replace('<button/>', '         '))).toEqual([
      { path: 'page.tsx', message: expect.stringContaining('"action.tsx":2:1') },
    ]);
  });

  it('distinguishes repetitions of the same nested component', () => {
    const original = 'const Row = () => <button/>; export default () => <><Row/></>';
    expect(changed(original.replace('</>', '<Row/></>'), original)).toHaveLength(1);
  });

  it('keeps each child when an omitted callback fixes the host at the caller', () => {
    const sources = new Map([
      ['action.tsx', 'export default ({onSelect}) => { const T=onSelect?"button":"span"; return <T><div/><div/></T> }'],
      ['page.tsx', "import Action from './action'; export default () => <Action/>"],
    ]);
    const findings = checkNesting(sources, new Map(), new Set(['page.tsx'])).findings;
    expect(findings.map(f => f.message)).toEqual([
      expect.stringContaining('<div> inside <span>'), expect.stringContaining('<div> inside <span>'),
    ]);
  });

  it('reports a self-contained relationship only at its definition', () => {
    const bad = 'export default () => <button><button/></button>';
    expect(changed(bad, one, '<Action/>').map(f => f.path)).toEqual(['action.tsx']);
  });
});

describe('conditional host attributes', () => {
  function inspect(source: string) {
    return checkNesting(new Map([['file.tsx', source]]), new Map(), new Set(['file.tsx'])).findings;
  }

  it.each([
    ['div', 'id'], ['div', 'tabIndex'], ['Host', 'id'], ['Spread', 'id'],
  ])('keeps siblings inspectable after irrelevant %s.%s branches', (tag, key) => {
    const open = Array.from({ length: 13 }, (_, i) => `<${tag} ${key}={flags.f${i} ? 1 : 2}>`).join('');
    const close = `</${tag}>`.repeat(13);
    const result = inspect(`
      const Host = 'div';
      const Spread = props => <div {...props}/>;
      export default <>${open}<span/>${close}<p><div/></p></>;
    `);
    expect(result.map(issue => issue.message)).toEqual([expect.stringContaining('<div> inside <p>')]);
  });

  it('correlates label targets with control IDs, including conditional tags', () => {
    const label = 'const T = ok ? "input" : "span"; <label htmlFor={ok ? "a" : "b"}>';
    expect(inspect(label + '<T id={ok ? "a" : "other"}/></label>')).toEqual([]);
    expect(inspect(label + '<T id={ok ? "other" : "b"}/></label>')).toHaveLength(1);
    expect(inspect('<label htmlFor="a"><input id={ok ? "a" : "b"}/></label>')).toHaveLength(1);
  });

  it('keeps a conditional tabIndex on any tag inside a button', () => {
    expect(inspect('<button><span tabIndex={ok ? -1 : undefined}/></button>')).toHaveLength(1);
  });

  it('applies forwarded conditional props at the host selected by a slot', () => {
    const slot = 'import {Slot} from "@radix-ui/react-slot"; const T = ok ? "div" : "button"; ';
    expect(inspect(slot + '<T><Slot href={ok ? "/" : null}><a/></Slot></T>')).toEqual([]);
    expect(inspect(slot + '<T><Slot href={ok ? null : "/"}><a/></Slot></T>')).toHaveLength(1);
  });

  it('resolves library flags before filtering host attributes', () => {
    const trigger = 'import {Trigger} from "@radix-ui/react-dialog"; ';
    expect(inspect(trigger + '<Trigger asChild={ok ? true : false}><button/></Trigger>')).toHaveLength(1);
    const link = 'import Link from "next/link"; ';
    expect(inspect(link + '<Link legacyBehavior={ok ? true : false}><a/></Link>')).toHaveLength(1);
  });

  it('reports once when both alternatives are links', () => {
    expect(inspect('<button><a href={ok ? "/one" : "/two"}/></button>')).toHaveLength(1);
  });

  it('matches the attribute branch with the enclosing tag', () => {
    const tag = 'const T = ok ? "button" : "div"; ';
    expect(inspect(tag + '<T><a href={ok ? undefined : "/go"}/></T>')).toEqual([]);
    expect(inspect(tag + '<T><a href={ok ? "/go" : undefined}/></T>')).toHaveLength(1);
  });
});

describe('staged entry detection', () => {
  const { stage, check, git } = useStagedRepo();
  it('finds an imported factory in a TS-only repository from a subdirectory', () => {
    stage('lib/h.ts', "export {createElement as h} from 'react'");
    git('commit', '-qm', 'Add a factory');
    stage('src/view.ts', "import {h} from '../lib/h'; export const v=h('button',null,h('button'))");
    expect(check().output).toContain('<button> inside <button>');
  });

  it('finds JSX in plain JS affected by a TS-only change', () => {
    stage('src/tag.ts', 'export const Tag="div"');
    stage('view.js', "import {Tag} from './src/tag'; export const v=<Tag><button/></Tag>");
    git('commit', '-qm', 'Add a view');
    stage('src/tag.ts', 'export const Tag="button"');
    expect(check().output).toContain('<button> inside <button>');
  });
});
