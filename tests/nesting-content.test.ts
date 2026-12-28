import { describe, expect, it } from 'vitest';
import { invalidNesting, type ElementInfo } from '../src/rules/invalid-html-nesting/content.js';

function element(tag: string, attrs: ElementInfo['attrs'] = {}, spread = false): ElementInfo {
  return { tag, attrs, spread };
}

function inspect(path: string) {
  const tags = path.split(' ');
  const child = tags.pop()!;
  return invalidNesting(tags.map(tag => element(tag)), element(child));
}

describe('invalid-html-nesting element placement', () => {
  it.each([
    'time span', 'head noscript div', 'p div', 'p p', 'p span div', 'p section', 'p ul', 'p form', 'p a ins table', 'p pre',
    'span article', 'code div', 'em blockquote', 'pre section', 'label div', 'button div',
    'a button', 'button button', 'h1 h2', 'h3 h3', 'hgroup span', 'h2 summary', 'legend div',
    'html html', 'html main', 'html #text', 'head #text', 'head p', 'body head', 'body body',
    'ol span', 'ul #text', 'menu div', 'div li', 'li li', 'dl span', 'dl div p', 'ul dt',
    'dd dd', 'dl dd dt', 'section div dd', 'section figcaption', 'div summary', 'div legend',
    'div rt', 'span rp', 'rp b', 'div track', 'span source', 'picture span', 'picture #text',
    'div tbody', 'div tr', 'div col', 'div td', 'div th', 'tr tr', 'table td', 'tr #text',
    'tbody td', 'thead th', 'tfoot table',
    'table div', 'colgroup script', 'tbody span', 'div caption', 'tr col', 'tr table',
    'script span', 'title em', 'style b', 'textarea br', 'iframe p', 'br #text', 'input #space',
    'hr span', 'img #text', 'meta link', 'link svg', 'col div', 'wbr #text', 'area #text',
  ])('rejects %s', path => {
    const hit = inspect(path);
    expect(hit).toBeDefined();
    expect(hit!.ancestor).toBeGreaterThanOrEqual(0);
    expect(hit!.ancestor).toBeLessThan(path.split(' ').length - 1);
    expect(hit!.reason).toBeTruthy();
    expect(hit!.fix).toBeTruthy();
  });

  it.each([
    'time #text', 'head noscript style', 'td', 'li', 'html', 'head', 'body', '#text', 'div #text', 'p span', 'p a strong',
    'p button', 'p svg', 'p math', 'p my-control', 'p picture img', 'a div', 'del div',
    'div a section', 'div video div', 'div slot section', 'hgroup h1', 'hgroup p',
    'hgroup script', 'summary h1', 'summary hgroup', 'legend h2', 'fieldset legend',
    'details summary', 'article header', 'nav footer', 'body div main', 'main article',
    'html head', 'html body', 'head base', 'head #space', 'head title', 'head script',
    'div title', 'main link', 'span meta', 'title #text', 'style #text', 'textarea #text',
    'ol li', 'ul #space', 'menu li', 'ol script', 'ul template', 'li ul li', 'li ol li',
    'dl dt', 'dl div dt', 'dl div dd', 'dl div template', 'dl dd dl dd', 'dd h3',
    'figure figcaption', 'ruby rt', 'ruby rp', 'rt em', 'rp #text', 'video track',
    'audio source', 'picture img', 'picture source', 'picture script', 'table caption',
    'table colgroup', 'colgroup col', 'colgroup template', 'table script', 'table tbody',
    'table thead tr', 'tbody tr', 'tfoot tr', 'tr th', 'tr td', 'tr template', 'td table',
    'table #space', 'tr #space', 'tbody #space',
    'th div', 'td #space', 'template tr', 'button template div button', 'a template span a',
  ])('allows %s', path => expect(inspect(path)).toBeUndefined());

  it.each([['tr', 'tbody'], ['col', 'colgroup']])('requires the implicit group for <%s>', (child, group) => {
    const hit = inspect('table ' + child);
    expect(hit?.reason).toContain('implicit');
    expect(hit?.fix).toContain('<' + group + '>');
  });

  it('names the restrictive ancestor through transparent wrappers', () => {
    expect(inspect('div p a del ins div')?.ancestor).toBe(1);
    expect(inspect('p object video div')?.ancestor).toBe(0);
    expect(inspect('div a div')?.ancestor).toBeUndefined();
  });
});

describe('invalid-html-nesting descendant restrictions', () => {
  it.each([
    'a span a', 'button span button', 'a span audio label', 'button span select', 'a div textarea',
    'button span iframe', 'button span input', 'a span details', 'label span label', 'form div form',
    'dfn em dfn', 'meter span meter', 'progress span progress', 'header div footer', 'footer div header',
    'header section header', 'footer section footer', 'address div address', 'address div nav',
    'dt div h2', 'th div header', 'caption div table', 'video div audio', 'audio span video',
    'article div main', 'section div main', 'main div main',
  ])('identifies the ancestor in %s', path => expect(inspect(path)?.ancestor).toBe(0));

  it.each([
    'button a', 'button span a', 'button img', 'button audio', 'button video', 'a img',
    'label input', 'label select', 'label span button', 'div button', 'section article section',
    'main header', 'main footer', 'article article', 'div nav nav', 'div meter progress',
  ])('allows %s', path => expect(inspect(path)).toBeUndefined());

  it('distinguishes static, absent, and unresolved attributes', () => {
    const inside = (child: ElementInfo) => invalidNesting([element('button'), element('span')], child);
    for (const value of ['/go', '', 0]) expect(inside(element('a', { href: value }))?.ancestor).toBe(0);
    for (const value of [null, undefined, false]) expect(inside(element('a', { href: value }))).toBeUndefined();
    expect(inside(element('a', {}, true))).toBeUndefined();
    expect(inside(element('a', { href: '/go' }, true))).toBeDefined();
    expect(inside(element('input', { type: 'HIDDEN' }))).toBeUndefined();
    expect(inside(element('input', { type: undefined }))).toBeUndefined();
    expect(inside(element('input', {}, true))).toBeUndefined();
    expect(inside(element('input', { type: 'radio' }))).toBeDefined();
    expect(inside(element('input', { disabled: true }))).toBeDefined();
    expect(inside(element('audio', { controls: true }))).toBeDefined();
    expect(inside(element('video', { controls: false }))).toBeUndefined();
    expect(inside(element('img', { usemap: '#locations' }))).toBeDefined();
    expect(inside(element('span', { tabindex: -1 }))?.reason).toContain('tabIndex');
    expect(inside(element('span', { tabindex: 0 }))).toBeDefined();
    expect(inside(element('span', { tabindex: undefined }))).toBeUndefined();
  });

  it('distinguishes labeled controls from unrelated nested inputs', () => {
    const owner = [element('label', { htmlfor: 'target' }), element('span')];
    expect(invalidNesting(owner, element('input', { id: 'target' }))).toBeUndefined();
    expect(invalidNesting(owner, element('input', { id: 'other' }))?.ancestor).toBe(0);
    expect(invalidNesting(owner, element('input', { type: 'hidden' }))).toBeUndefined();
    expect(invalidNesting(owner, element('input', {}, true))).toBeUndefined();
    expect(invalidNesting(owner, element('button'))).toBeDefined();
    expect(invalidNesting([element('label', { for: 'q' })], element('textarea', { id: 'q' }))).toBeUndefined();
  });

  it('allows the HTML exceptions for canvas fallback controls', () => {
    const canvas = [element('canvas')];
    for (const child of [element('a', { href: '/' }), element('button'), element('select', { multiple: true }),
      element('select', { size: 3 }), element('input', { type: 'checkbox' }), element('img', { usemap: '#m' })]) {
      expect(invalidNesting(canvas, child)).toBeUndefined();
    }
    for (const child of [element('select'), element('input', { type: 'email' }), element('textarea')]) {
      expect(invalidNesting(canvas, child)).toBeDefined();
    }
    expect(invalidNesting(canvas, element('select', {}, true))).toBeUndefined();
  });

  it('checks plain-text restrictions only for a known missing dateTime', () => {
    expect(invalidNesting([element('time', { datetime: '2026' })], element('span'))).toBeUndefined();
    expect(invalidNesting([element('time', {}, true)], element('span'))).toBeUndefined();
  });

  it('requires a definite conflicting source or span', () => {
    expect(invalidNesting([element('audio', { src: 'a' })], element('source'))).toBeDefined();
    expect(invalidNesting([element('video', { src: undefined })], element('source'))).toBeUndefined();
    expect(invalidNesting([element('colgroup', { span: 2 })], element('col'))).toBeDefined();
    expect(invalidNesting([element('colgroup', { span: undefined })], element('col'))).toBeUndefined();
  });
});

describe('invalid-html-nesting choice controls', () => {
  it.each([
    'select option', 'select hr', 'select optgroup', 'select script', 'select template', 'select noscript',
    'select button', 'select button selectedcontent', 'select div option', 'select div div optgroup',
    'select optgroup legend', 'select optgroup div option', 'option #text', 'option #space',
    'datalist option', 'datalist span', 'datalist option #text', 'select option #text',
  ])('allows %s', path => expect(inspect(path)).toBeUndefined());

  it.each([
    'div button selectedcontent', 'select span', 'select #text', 'select div #text', 'select input', 'select select',
    'select div button', 'optgroup button', 'optgroup hr', 'optgroup div legend', 'optgroup optgroup',
    'option button', 'option select', 'option datalist', 'option object', 'option option', 'option ul',
    'datalist option div', 'datalist option span', 'select optgroup legend button', 'select optgroup legend h2',
    'optgroup span', 'ul option', 'span optgroup', 'select option span', 'select option div',
  ])('rejects %s', path => expect(inspect(path)).toBeDefined());

  it('checks definite list box and option restrictions', () => {
    expect(invalidNesting([element('select', { size: 2 })], element('button'))).toBeDefined();
    expect(invalidNesting([element('select', { multiple: true })], element('button'))).toBeDefined();
    expect(invalidNesting([element('select', { multiple: false })], element('button'))).toBeUndefined();
    expect(invalidNesting([element('select', { multiple: undefined })], element('button'))).toBeUndefined();
    expect(invalidNesting([element('option', { label: 'A', value: 'a' })], element('#text'))).toBeDefined();
    expect(invalidNesting([element('option', { label: 'A' })], element('#text'))).toBeUndefined();
    expect(invalidNesting([element('option', { label: 'A' })], element('span'))).toBeDefined();
    expect(inspect('select option span')?.reason).toContain('hydration');
  });
});
