import type * as t from '@babel/types';
import type { Evaluate } from './bindings.js';
import { list, merge, props, site, unknown, type Props, type Scope, type Value } from './values.js';

function text(raw: string) {
  if (!raw.includes('\n') && !raw.includes('\r')) return raw.replaceAll('\t', ' ');
  if (/^[ \t\n\r]*$/.test(raw)) return '';
  const lines = raw.split(/\r\n?|\n/);
  const parts: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i]!.replace(/\t/g, ' ');
    if (i) line = line.replace(/^ +/, '');
    if (i < lines.length - 1) line = line.replace(/ +$/, '');
    if (line) parts.push(line);
  }
  return parts.join(' ');
}

// Native host styling and event handlers cannot affect nesting. Component
// props remain unrestricted because a wrapper can render any one of them.
const hostProps = new Set([
  'children', 'controls', 'datetime', 'for', 'href', 'htmlfor', 'id', 'label',
  'multiple', 'size', 'span', 'src', 'tabindex', 'type', 'usemap', 'value',
]);

function attributes(node: t.JSXOpeningElement, scope: Scope, evaluate: Evaluate): Props {
  const native = node.name.type === 'JSXIdentifier' && /^[a-z]/.test(node.name.name);
  const result = props();
  for (const attr of node.attributes) {
    if (attr.type === 'JSXSpreadAttribute') merge(result, evaluate(attr.argument, scope));
    else if (attr.name.type === 'JSXIdentifier') {
      if (native && !hostProps.has(attr.name.name.toLowerCase())) continue;
      result.fields.set(attr.name.name, attr.value ? evaluate(attr.value, scope) : true);
    }
  }
  return result;
}

export function jsx(node: t.JSXElement | t.JSXFragment, scope: Scope, evaluate: Evaluate): Value {
  const children: Value[] = [];
  for (const c of node.children) {
    if (c.type === 'JSXText') {
      const value = text(c.value);
      if (value) children.push(value);
    } else if (c.type !== 'JSXExpressionContainer' || c.expression.type !== 'JSXEmptyExpression') {
      children.push(evaluate(c, scope));
    }
  }
  if (node.type === 'JSXFragment') return list(children);
  const open = node.openingElement;
  const data = attributes(open, scope, evaluate);
  if (children.length) data.fields.set('children', children.length === 1 ? children[0] : list(children));
  const name = open.name;
  const tag = name.type === 'JSXIdentifier' && /^[a-z]/.test(name.name) ? name.name :
    name.type === 'JSXNamespacedName' ? unknown() : evaluate(name, scope);
  const dynamic = typeof tag === 'string' && (name.type !== 'JSXIdentifier' || name.name !== tag);
  return { kind: 'element', tag, dynamic, props: data, site: site(scope.path, node) };
}
