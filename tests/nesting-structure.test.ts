import { describe, expect, it } from 'vitest';
import { checkNesting } from '../src/rules/invalid-html-nesting/index.js';

function findings(body: string) {
  const file = 'view.tsx';
  const source = 'export function View({rows, ok, other, value}) {' + body + '}';
  return checkNesting(new Map([[file, source]]), new Map(), new Set([file])).findings.map(f => f.message);
}

describe('structural branches', () => {
  it.each([
    'if (false) return <p><div/></p>',
    'if (true) return null; else return <p><div/></p>',
    'return false ? <p><div/></p> : null',
    'return <p>{false ? <div/> : null}</p>',
    'return <p>{true || <div/>}</p>',
    'const show = false; return <p>{show && <div/>}</p>',
    'return <p>{[1].filter(()=>ok).map(()=> <div/>).map(x=>x)}</p>',
    'return <p>{[].flatMap(() => [<div/>])}</p>',
    'return <p>{[].map(() => ({body: <div/>})).map(x => x.body)}</p>',
    'return <p>{[].map((_, i) => i > 100 && <div/>)}</p>',
    'return <p>{rows.map(() => <div/>).slice()}</p>',
    'const xs=rows.map(()=> <span/>); xs.push(<div/>); return <p>{xs}</p>',
    'const xs=rows.filter(()=>ok).map(()=> <span/>); xs.unshift(<div/>); return <p>{!ok && xs}</p>',
    'const a=[<span/>]; const b=a; a.push(<div/>); return <p>{b}</p>',
    'const a=[]; const b=a; const c=b; c.push(<div/>); return <p>{a}</p>',
    'const a=[]; const b=a; if(ok) b.push(<div/>); return <p>{ok && a}</p>',
    'const a=[<div/>]; const b=a.slice(); a.pop(); return <p>{b}</p>',
    'return <Outer body={Child}/>; function Child(){ return <p><div/></p> }',
  ])('finds a paragraph violation in %s', body => {
    expect(findings(body)).toEqual([expect.stringContaining('<div> inside <p>')]);
  });

  it.each([
    'const a=[<div/>]; const b=a; a.pop(); return <p>{b}</p>',
    'const a=[<div/>]; const b=a; b.shift(); return <p>{a}</p>',
    'const a=[]; const b=a; if(ok) a.push(<div/>); return <p>{!ok && b}</p>',
    'const a=[]; const b=a.slice(); a.push(<div/>); return <p>{b}</p>',
    'const a=[]; let b=a; b=[]; a.push(<div/>); return <p>{b}</p>',
    'const a=[<div/>].filter(()=>ok); a.push(<span/>); return <p>{!ok && a}</p>',
    'const a=[<div/>].filter(()=>ok); a.unshift(<span/>); return <p>{!ok && a}</p>',
    'const a=rows.filter(()=>ok).map(()=> <div/>).slice(); return <p>{!ok && a}</p>',
    'return <p>{[].map(()=>{const discarded=<div/>;return <span/>})}</p>',
    'const Panel=({link})=>link?<a/>:<span/>;return <a><Panel link={false}/></a>',
    'const Panel=({link})=>link && <a/>;return <a><Panel link={false}/></a>',
    'const Panel=({link})=>{const T=link?"a":"div";return <T>{!link && <a/>}</T>};return <Panel link/>',
    'return null; const unused=<p><div/></p>',
    'const T=rows.length>1?"a":"div"; return <T>{!(rows.length>1) && <a/>}</T>',
    'const T=ok?"a":"div"; return <T>{!ok && <a/>}</T>',
    'const T=ok?"a":"div"; return <T>{!ok && [].map(()=> <a/>)}</T>',
  ])('keeps structure and conditions separate in %s', body => {
    expect(findings(body)).toEqual([]);
  });

  it.each([
    'const T=rows.length>1?"a":"div"; return <T>{rows.length>1 && <a/>}</T>',
    'const T=rows.length>1?"a":"div"; return <T>{!(other.length>1) && <a/>}</T>',
    'const T=rows.length>1?"a":"div"; rows=other; return <T>{!(rows.length>1) && <a/>}</T>',
    'const T=ok?"a":"div"; return <T>{ok && [].map(()=> <a/>)}</T>',
  ])('recognizes compatible anchors in %s', body => {
    expect(findings(body)).toEqual([expect.stringContaining('<a> inside <a>')]);
  });

  it('still inspects a literal array length rendered as text', () => {
    expect(findings('const items = [1]; return <ul>{items.length}</ul>'))
      .toEqual([expect.stringContaining('text inside <ul>')]);
  });

  it.each(['value ?? wrap("button")', 'wrap("button") ?? value'])('inspects both outputs of %s', expr => {
    expect(findings('function wrap(T) {return <T><button/></T>} return ' + expr))
      .toEqual([expect.stringContaining('<button> inside <button>')]);
  });
});

describe('condition identity across structural alternatives', () => {
  it.each([
    'const items=[1];const T=items.length>1?"a":"div";return <T>{!(items.length>1) && <a/>}</T>',
    'const link=true; const T=link?"a":"div"; return <T>{!link&&<a/>}</T>',
    'return <p>{[].filter(()=>ok).map(()=>!ok && <div/>)}</p>',
  ])('rejects a combination of mutually exclusive branches in %s', body => {
    expect(findings(body)).toEqual([]);
  });

  it.each([
    'return <p>{[].map(()=>false && <div/>)}</p>',
    'return <p>{[].map(()=>{if(false)return <div/>})}</p>',
    'return <p>{false && (ok ? <div/> : <span/>)}</p>',
    'return <p>{[0].map((v,i)=>i===10 && <div/>)}</p>',
    'const a=[]; const b=a; if(ok) a.push(<span/>); a.push(<div/>); return <p>{b}</p>',
  ])('keeps authored output in %s', body => {
    expect(findings(body)).toEqual([expect.stringContaining('<div> inside <p>')]);
  });
});
