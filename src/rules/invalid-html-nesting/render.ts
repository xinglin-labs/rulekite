import { invalidNesting, usesHostAttribute, type ElementInfo } from './content.js';
import { externalComponent } from './external.js';
import type { Interpreter } from './evaluate.js';
import {
  field, guardedItem, is, knownBranch, merge, props, type Choice, type Element, type Props, type Site, type Unknown, type Value,
} from './values.js';

interface Frame extends ElementInfo {
  site: Site;
  anchor: Site;
  conditionalTag?: boolean;
}

export interface Finding {
  key: string;
  relationship: string;
  indirect: boolean;
  fixedTags: boolean;
  definition: string;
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
  private readonly calls: Site[] = [];
  private remaining = 0;
  private depth = 0;

  constructor(private readonly file: string, private readonly interpreter: Interpreter) {}

  check(value: Value, source: Site) {
    this.remaining = 30_000;
    this.render(value, [], source);
  }

  private branch(choice: Choice, run: (value: Value) => void) {
    const known = knownBranch(this.branches, choice.test);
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
    const from = location(parent.anchor);
    const to = location(child.anchor);
    // Anchors are stable in unchanged callers. Distinguish actual host sites
    // within one invocation before subtracting historical occurrences.
    const key = [from, to, parent.tag, child.tag, issue.kind].join('|');
    const relationship = JSON.stringify([parent.site, child.site, parent.tag, child.tag, issue.kind]);
    const nested = this.calls.filter(site => site.path !== this.file);
    const id = JSON.stringify([key, relationship, nested]);
    if (this.findings.has(id)) return;
    const source = (node: Frame) => node.site.path === this.file ? location(node.site)
      : JSON.stringify(node.site.path) + ':' + location(node.site);
    const message = to + ' ' + describe(child.tag) + ' inside <' + parent.tag + '> (' +
      source(parent) + ' -> ' + source(child) + '). ' + issue.reason + ' ' + issue.fix;
    const indirect = parent.site.path !== this.file && child.site.path !== this.file && parent.anchor === child.anchor;
    const fixedTags = !parent.conditionalTag && !child.conditionalTag;
    this.findings.set(id, { key, message, relationship, indirect, fixedTags, definition: parent.site.path });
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
        for (const [i, v] of value.items.entries()) {
          this.render(guardedItem(value, i, v), stack, anchor);
        }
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
      // Only an imported, parameterless function at a root has no input or
      // enclosing host to check beyond its own definition. An empty JSX
      // attribute list alone is insufficient because defaults can add markup.
      if (!stack.length && el.site.path === this.file && target.scope.path !== this.file &&
          !target.scope.parent && !target.node.params.length && target.node.type !== 'ClassMethod') return;
      this.calls.push(el.site);
      this.render(this.interpreter.invoke(target, [el.props]), stack, anchor);
      this.calls.pop();
      return;
    }
    const tag = is(target, 'library')
      ? externalComponent(target.source, target.name, attributes(el.props, false), el.props.spread)
      : typeof target === 'string' ? target : undefined;
    // Spreads, slots and dynamic tags can only be filtered once the host is known.
    // A conditional library flag can itself determine which host receives the props.
    for (const [key, value] of el.props.fields) {
      if (!is(value, 'choice') || key === 'children') continue;
      const selectsHost = !tag && is(target, 'library') && (key === 'asChild' || key === 'legacyBehavior');
      if (!selectsHost && (!tag || !usesHostAttribute(tag, key, stack))) continue;
      this.branch(value, selected => {
        const fields = new Map(el.props.fields);
        fields.set(key, selected);
        this.element({ ...el, props: { ...el.props, fields } }, target, stack, anchor);
      });
      return;
    }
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
      const frame = {
        tag, site: el.site, anchor, conditionalTag: is(el.tag, 'choice'),
        attrs: attributes(el.props, true), spread: el.props.spread,
      };
      this.inspect(stack, frame);
      if (tag !== 'svg' && tag !== 'math') this.render(children, [...stack, frame], anchor);
    }
  }
}
