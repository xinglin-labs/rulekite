import { describe, expect, it } from 'vitest';
import { analyze } from '../src/rules/invalid-html-nesting/analyze.js';
import { createGraph } from '../src/rules/invalid-html-nesting/graph.js';

function check(source: string) {
  const graph = createGraph(new Map([['view.tsx', source]]));
  expect(graph.program('view.tsx')).toBeDefined();
  return Array.from(analyze(graph, 'view.tsx').values(), issue => issue.message);
}

describe('rendered expressions', () => {
  it.each([
    'const wrap = child => <p>{child}</p>; export default wrap(<div/>);',
    '<p>{true && <div/>}</p>',
    '<p>{<div/>}</p>',
    '<p>{[null, <><div/></>]}</p>',
    '<p>{ok ? <span/> : <div/>}</p>',
    '<p>{props.child ?? <div/>}</p>',
    '<p>{[<span/>, <div/>][1]}</p>',
    '<p>{[...[<div/>]]}</p>',
    '<p>{items?.map(row => <div key={row.id}/>)}</p>',
    '<p>{[1, 2].flatMap(n => n > 1 ? [<div/>] : [])}</p>',
    '<p>{rows.map(x => ({ body: <div/> })).map(({ body }) => body)}</p>',
    '<p>{[1].map(() => { const item = <div/>; return item; })}</p>',
    '<Other title={<p><div/></p>} />',
    '<Other>{opaque(<p><div/></p>)}</Other>',
    '<p>{(flag ? () => <div/> : () => null)()}</p>',
    'const body = <div/>; <p>{body}</p>',
    'const row = ({ block }) => block; <p>{row({ block: <div/> })}</p>',
    'function block({ body = <div/> } = {}) { return body } <p>{block()}</p>',
    'function App(){let body; body = <div/>; return <p>{body}</p>}',
    'function App({ok}){let body; if (ok) body = <div/>; return <p>{body}</p>}',
    'function App(){const rows = []; rows.push(1); return <p>{rows.map(x => <div/>)}</p>}',
    'class Text extends React.Component {render(){return <p>{this.props.children}</p>}} <Text><div/></Text>',
    'const Wrap = ({as: Tag = "p", ...props}) => <Tag {...props}/>; <Wrap children={<div/>}/>',
    'const Plain = ({children}) => <p>{children}</p>; const Wrap = Plain; <Wrap><div/></Wrap>',
    'function card(flag) {if (flag) return <div/>; return null} <p>{card(ok)}</p>',
    'function show() {return <p>{get()}</p>; function get(){return <div/>}}',
    'React.createElement("p", null, React.createElement("div"))',
  ])('recognizes %s', source => {
    expect(check(source)).toEqual([expect.stringContaining('<div> inside <p>')]);
  });

  it.each([
    "<button><a href={'/go'}>Go</a></button>",
    'import { Slot } from "@radix-ui/react-slot"; <button><Slot href="/"><a>Go</a></Slot></button>',
    'const url = "/go"; <button><a href={url}/></button>',
    'const link = { href: "/go" }; <button><a {...link}/></button>',
    '<button><a {...attrs} href="/go"/></button>',
    'const Link = ({to}) => <a href={to}/>; <button><Link to="/go"/></button>',
  ])('recognizes a concrete link in %s', source => {
    expect(check(source)).toEqual([expect.stringContaining('<a> inside <button>')]);
  });

  it.each([
    '<button><a href={null}/></button>',
    '<button><a href="/go" {...attrs}/></button>',
    '<p>{false && <div/>}</p>',
    '<p>{"" ?? <div/>}</p>',
    '<p>{[].map(x => <div/>)}</p>',
    '<p>{rows.filter(() => false).map(x => <div/>)}</p>',
    '<p>{[1].filter(x => x !== 1).map(x => <div/>)}</p>',
    '<p>{[1].slice(1).map(x => <div/>)}</p>',
    '<p>{unknown(<div/>)}</p>',
    '<p><Unknown><div/></Unknown></p>',
    '<p>{(() => { const node = <div/>; return <span/> })()}</p>',
    '<svg><a><a/></a></svg>',
    '<table>\n  {/* row */}\n  <tbody><tr><td/></tr></tbody>\n</table>',
    'function App(){let body = <div/>; body = <span/>; return <p>{body}</p>}',
    'function App(){const rows = [1]; rows.pop(); return <p>{rows.map(x => <div/>)}</p>}',
    'const body = ok ? <div/> : null; <p>{!ok && body}</p>',
    'function App({ok}) {let body; if (ok) body = <div/>; return <p>{!ok && body}</p>}',
    'function App(props){const T = props.active ? "button" : "div"; return <T>{!props.active && <button/>}</T>}',
    'function App({kind}){const T = kind === "b" ? "button" : "div"; return <T>{kind !== "b" && <button/>}</T>}',
    'function App({ok}){const T = ok ? "button" : "div"; return <T>{!ok && show && <button/>}</T>}',
    'function App({ok}){const T = ok ? "button" : "div"; return <T>{show && !ok && <button/>}</T>}',
    'function App({ok}){if (ok) return null; const T = ok ? "button" : "div"; return <T><button/></T>}',
    'function Loop(){ return <Loop/> } <p><Loop/></p>',
    'function f(){ return f() } <p>{f()}</p>',
    'const a = b; const b = a; <p>{a}</p>',
  ])('does not infer a violation in %s', source => {
    expect(check(source)).toEqual([]);
  });

  it('treats an explicit space as text but ignores JSX formatting whitespace', () => {
    expect(check('<table> <tbody/></table>')).toEqual([]);
    expect(check('<table> x <tbody/></table>')).toEqual([expect.stringContaining('text')]);
    expect(check('<input> </input>')).toEqual([expect.stringContaining('whitespace')]);
  });

  it('keeps independent render roots inspectable after a recursive component', () => {
    expect(check('const Deep = () => <Deep/>; <Deep/>; <p><div/></p>')).toHaveLength(1);
  });
});

describe('branch and binding identity', () => {
  it.each([
    'function App({a,b}) { const T = a ? "div" : "button"; if (a && b) return <T><button/></T>; }',
    'function App({a,b}) { const T = b ? "button" : "div"; return a || b ? null : <T><button/></T> }',
    'function App({ok}) { const T = ok ? "button" : "div"; return ok ? <T/> : <T><button/></T> }',
    'function App({ok}) { const T = ok ? "button" : "div"; if (!ok) return <T><button/></T>; return <T/> }',
    'function App({ok}) { const T = ok ? "button" : "div"; if (ok) return <T/>; else return <T><button/></T> }',
    'function App({ok}) { const T = ok ? "div" : "button"; return ok && <T><button/></T> }',
    'function App({kind}) { const T = kind === "b" ? "button" : "div"; return <T>{kind === "x" && <button/>}</T> }',
    'function App({kind}) { const T = kind === "b" ? "button" : "div"; if(kind === "x") return <T><button/></T> }',
    'function App({ok}) { let T = "button"; if(ok) return null; else T = "div"; return <T><button/></T> }',
    'function App({ok}) { let T = "div"; if(ok) { let T = "span"; T = "button" } return <T><button/></T> }',
    'function App(){ let el = <span/>; const copy = el; el = <button/>; return <button>{copy}</button> }',
    'let el = <span/>; const copy = el; el = <button/>; export default <button>{copy}</button>',
    'let el = <span/>; export const first = <button>{el}</button>; el = <button/>;',
    'function App(){ let el = <button/>; const current = () => el; el = <span/>; return <button>{current()}</button> }',
  ])('does not combine incompatible states: %s', source => {
    expect(check(source)).toEqual([]);
  });

  it.each([
    'function App({ok}) { const T = ok ? "button" : "div"; return ok ? <T><button/></T> : <T/> }',
    'function App({ok}) { const T = ok ? "button" : "div"; if (ok) return <T><button/></T>; return <T/> }',
    'function App({kind}) { const T = kind === "b" ? "button" : "div"; return <T>{kind === "b" && <button/>}</T> }',
    'function App({x,y}) { const T = x === "b" ? "button" : "div"; return <T>{y === "x" && <button/>}</T> }',
    'function App(){ let el = <button/>; const copy = el; el = <span/>; return <button>{copy}</button> }',
    'let el = <button/>; const copy = el; el = <span/>; export default <button>{copy}</button>',
    'let el = <span/>; el = <button/>; const copy = el; el = null; export default <button>{copy}</button>',
    'function App(){ let el = <span/>; const current = () => el; el = <button/>; return <button>{current()}</button> }',
    'function Box({ok}) { let T = "div"; if (ok) return null; else T = "button"; return <T><button/></T> } <Box ok={false}/>',
  ])('retains a definite nested button: %s', source => {
    expect(check(source)).toEqual([expect.stringContaining('<button> inside <button>')]);
  });

  it('distinguishes a captured module value from a live export', () => {
    const sources = new Map([
      ['tag.ts', 'let tag = "button"; export default tag; export {tag}; tag = "span";'],
      ['view.tsx', 'import Copy, {tag as Live} from "./tag"; export default <button><Copy/><Live/></button>'],
    ]);
    expect([...analyze(createGraph(sources), 'view.tsx').values()]).toHaveLength(1);
  });

  it.each(['h("button", null, h("button"))', 'const tree = h("button", null, h("button"))', 'function App() { return h("button", null, h("button")); }'])(
    'follows a barrel-exported React factory in %s', source => {
      const graph = createGraph(new Map([
        ['h.ts', 'export { createElement as h } from "react"'],
        ['view.ts', 'import { h } from "./h";' + source],
      ]));
      expect(graph.isWeb('view.ts')).toBe(true);
      expect(analyze(graph, 'view.ts').size).toBe(1);
    },
  );
});

describe('conditional collection members', () => {
  it.each([
    'const items = [1].filter(() => flag); <p>{!flag && items.map(x => <div/>)}</p>',
    'const items = [1,2].filter(x => x === 1 && flag && enabled); <p>{!enabled && items.map(x => <div/>)}</p>',
    'const items = [<span/>, <div/>].filter((x,i) => i === 0 || show); <p>{!show && items}</p>',
    'const items = rows.filter(() => flag).filter(() => enabled); <p>{!flag && items.map(() => <div/>)}</p>',
    'const items = [<div/>].filter(() => flag); <p>{!flag && items}</p>',
    'const items = rows.filter(() => flag); <p>{!flag && items.map(x => <div/>)}</p>',
    'const items = [1,2].filter(() => flag).map(x => <div/>); <p>{!flag && items}</p>',
    'const items = rows.map(x => <div/>); <p>{items.length === 0 && items}</p>',
    'const items = [1].map(x => <div/>); <p>{items.length > 1 && items}</p>',
    'const items = [1].filter(() => flag).map(x => x); <p>{!flag && items.map(() => <div/>)}</p>',
  ])('preserves empty and filtered paths: %s', source => {
    expect(check(source)).toEqual([]);
  });

  it.each([
    'const items = [1].filter(() => flag); <p>{flag && items.map(x => <div/>)}</p>',
    'const items = rows.map(row => <div/>); <p>{items.length > 1 && items}</p>',
    'const items = rows.map(row => <div/>); <p>{items.length === 2 && items}</p>',
    'const items = rows.map(x => x).map((row, i) => i > 0 ? <div/> : null); <p>{items}</p>',
    'const items = [1,2].filter(() => flag).flatMap(() => [<div/>]); <p>{items}</p>',
  ])('preserves reachable rows: %s', source => {
    expect(check(source)).toEqual([expect.stringContaining('<div> inside <p>')]);
  });
});
