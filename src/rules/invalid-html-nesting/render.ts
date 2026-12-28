import { invalidNesting, type ElementInfo } from './content.js';
import { externalComponent } from './external.js';
import type { Interpreter } from './evaluate.js';
import {
  field, is, merge, props, type Choice, type Element, type Props, type Site, type Unknown, type Value,
} from './values.js';

interface Frame extends ElementInfo {
  site: Site;
  anchor: Site;
  dynamic?: boolean;
}

export interface Finding {
  key: string;
  relationship: string;
  indirect: boolean;
  message: string;
}

function attributes(data: Props, html: boolean): ElementInfo['attrs'] {
  const attrs: Record<string, string | number | boolean | null | undefined> = Object.create(null);
  for (const [key, value] of data.fields) {
    if (key === 'children') continue;
    attrs[html ? key.toLowerCase() : key] = value == null ? null : typeof value === 'object' ? undefined : value;
  }
  return attrs;
}

function location(site: Site) {
  return site.line + ':' + site.column;
}

function describe(tag: string) {
  if (tag === '#space') return 'whitespace';
  if (tag === '#text') return 'text';
  return '<' + tag + '>';
}

export class Renderer {
  readonly findings = new Map<string, Finding>();
  private readonly branches = new Map<Unknown, boolean>();
  private readonly active = new Set<Element>();
  private readonly independent = new Set<Site>();
  private remaining = 0;
  private depth = 0;

  constructor(private readonly file: string, private readonly interpreter: Interpreter) {}

  check(value: Value, source: Site) {
    this.remaining = 30_000;
    this.render(value, [], source);
  }

  private branch(choice: Choice, run: (value: Value) => void) {
    const known = this.branches.get(choice.test);
    if (known !== undefined) return run(known ? choice.yes : choice.no);
    this.branches.set(choice.test, true);
    run(choice.yes);
    this.branches.set(choice.test, false);
    run(choice.no);
    this.branches.delete(choice.test);
  }

  private inspect(stack: Frame[], child: Frame) {
    if (!stack.length) return;
    const issue = invalidNesting(stack, child);
    if (!issue) return;
    const parent = stack[issue.ancestor]!;
    // Don't repeat a dependency's internal errors at every import site.
    if (parent.site.path !== this.file && child.site.path !== this.file &&
        parent.anchor === child.anchor && (this.independent.has(child.anchor) || !parent.dynamic && !child.dynamic)) return;
    const from = location(parent.anchor);
    const to = location(child.anchor);
    const key = [from, to, parent.tag, child.tag, issue.reason].join('|');
    if (this.findings.has(key)) return;
    const source = (node: Frame) => node.site.path === this.file ? location(node.site)
      : JSON.stringify(node.site.path) + ':' + location(node.site);
    const message = to + ' ' + describe(child.tag) + ' inside <' + parent.tag + '> (' +
      source(parent) + ' -> ' + source(child) + '). ' + issue.reason + ' ' + issue.fix;
    const relationship = JSON.stringify([parent.site, child.site, parent.tag, child.tag, issue.reason]);
    const indirect = parent.site.path !== this.file && child.site.path !== this.file && parent.anchor === child.anchor;
    this.findings.set(key, { key, message, relationship, indirect });
  }

  private render(value: Value, stack: Frame[], anchor: Site): void {
    if (this.depth > 96 || --this.remaining < 0 || value == null || typeof value === 'boolean') return;
    this.depth++;
    try {
      if (typeof value === 'number' || typeof value === 'string') {
        if (value === '') return;
        const parent = stack.at(-1);
        if (parent) this.inspect(stack, {
          tag: /^[\t\n\f\r ]+$/.test(String(value)) ? '#space' : '#text',
          attrs: {}, site: parent.site, anchor,
        });
      } else if (is(value, 'choice')) {
        this.branch(value, v => this.render(v, stack, anchor));
      } else if (is(value, 'list')) {
        for (const v of value.items) this.render(v, stack, anchor);
      } else if (is(value, 'element') && !this.active.has(value)) {
        this.active.add(value);
        this.element(value, value.tag, stack, value.site.path === this.file ? value.site : anchor);
        this.active.delete(value);
      }
    } finally {
      this.depth--;
    }
  }

  private element(el: Element, target: Value, stack: Frame[], anchor: Site): void {
    if (--this.remaining < 0) return;
    const children = field(el.props, 'children');
    if (is(target, 'choice')) {
      this.branch(target, tag => this.element(el, tag, stack, anchor));
      return;
    }
    if (is(target, 'function')) {
      // Without inputs a dependency can only contribute a relationship to an
      // enclosing host. Its own markup gets checked at its definition.
      const independent = el.site.path === this.file && target.scope.path !== this.file &&
        !el.props.fields.size && !el.props.spread;
      if (independent && !stack.length) return;
      if (independent) this.independent.add(anchor);
      this.render(this.interpreter.invoke(target, [el.props]), stack, anchor);
      if (independent) this.independent.delete(anchor);
      return;
    }
    const tag = is(target, 'library')
      ? externalComponent(target.source, target.name, attributes(el.props, false), el.props.spread)
      : typeof target === 'string' ? target : undefined;
    if (tag === '#slot' && is(children, 'element')) {
      const forwarded = props();
      merge(forwarded, el.props);
      forwarded.fields.delete('children');
      forwarded.fields.delete('asChild');
      merge(forwarded, children.props);
      this.render({ ...children, props: forwarded }, stack, anchor);
    } else if (tag === '#transparent' || tag === '#slot') {
      this.render(children, stack, anchor);
    } else if (!tag || tag === '#portal') {
      // Unknown wrappers may move or discard children. Never connect ancestry through one.
      this.render(children, [], anchor);
    } else if (/^[a-z][\w-]*$/.test(tag)) {
      const frame = { tag, site: el.site, dynamic: el.dynamic, anchor, attrs: attributes(el.props, true), spread: el.props.spread };
      this.inspect(stack, frame);
      // A div imposes no restrictions on deeper descendants. Once its
      // immediate child is known, an independent subtree has no further effect.
      if (this.independent.has(anchor) && stack.every(parent => parent.tag === 'div')) return;
      if (tag !== 'svg' && tag !== 'math') this.render(children, [...stack, frame], anchor);
    }
  }
}
