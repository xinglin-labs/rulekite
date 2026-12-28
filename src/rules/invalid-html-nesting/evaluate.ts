import type * as t from '@babel/types';
import { evaluateBlock, guardValue, parameters, type Evaluate } from './bindings.js';
import { arrayCall } from './collections.js';
import type { ModuleGraph } from './graph.js';
import { jsx } from './jsx.js';
import { isElementFactory, Modules } from './modules.js';
import {
  choose, equality, field, guardedItem, inverse, is, keyOf, lazy, list, merge, props, Scope, site, symbolFor, truth, unknown,
  type Closure, type List, type Value,
} from './values.js';

function propertyName(value: Value) {
  if (typeof value === 'string' || typeof value === 'number') return String(value);
}

function binary(op: string, left: Value, right: Value): Value {
  // Correlate a repeated comparison without trying to prove a range.
  if (['<', '>', '<=', '>='].includes(op)) {
    if (is(left, 'unknown') && (typeof right === 'string' || typeof right === 'number')) {
      return symbolFor(left, op + typeof right + ':' + right);
    }
    return unknown();
  }
  if (op === '===' || op === '!==') {
    const base = is(left, 'unknown') ? left : right;
    const literal = base === left ? right : left;
    if (is(base, 'unknown') && (literal === null || typeof literal !== 'object')) {
      const test = equality(base, literal);
      return op === '===' ? test : inverse(test);
    }
  }
  if ((left && typeof left === 'object') || (right && typeof right === 'object')) return unknown();
  if (op === '===') return left === right;
  if (op === '!==') return left !== right;
  if (left == null || right == null) return unknown();
  switch (op) {
    case '+': return typeof left === 'string' || typeof right === 'string'
      ? String(left) + String(right) : Number(left) + Number(right);
    default: return unknown();
  }
}

// A constant guard can select a concrete prop or tag. It cannot excuse
// an explicit JSX alternative in the component's output.
function alternative(selected: Value, other: Value): Value {
  return is(other, 'element') || is(other, 'list') || is(other, 'choice') ? choose(unknown(), selected, other) : selected;
}

export class Interpreter {
  readonly modules: Modules;
  private depth = 0;
  private remaining = 0;
  private readonly calls = new Set<t.Node>();

  constructor(graph: ModuleGraph) {
    this.modules = new Modules(graph, this.evaluate);
  }

  // Bound pathological recursion, branch fans and arrays separately for each JSX root.
  begin() {
    this.remaining = 30_000;
  }

  invoke(fn: Closure, args: Value[], structural = false): Value {
    if (this.calls.has(fn.node) || this.calls.size >= 32 || --this.remaining < 0 || fn.node.generator) return unknown();
    this.calls.add(fn.node);
    try {
      const local = parameters(fn.node, args, fn.scope, this.evaluate, structural);
      const body = fn.node.body;
      return body.type === 'BlockStatement'
        ? evaluateBlock(body.body, local, this.evaluate).value
        : this.evaluate(body, local);
    } finally {
      this.calls.delete(fn.node);
    }
  }

  private member(obj: Value, key: string): Value {
    if (--this.remaining < 0) return unknown();
    if (is(obj, 'choice')) return choose(obj.test, this.member(obj.yes, key), this.member(obj.no, key));
    if (is(obj, 'unknown')) return symbolFor(obj, 'key:' + key);
    if (is(obj, 'object')) return field(obj, key);
    if (is(obj, 'list')) {
      if (key === 'length') return obj.variableSize ? obj.symbolicLength ??= unknown() : obj.items.length;
      if (/^[0-9]+$/.test(key)) {
        const index = Number(key);
        if (obj.variableSize && index >= obj.items.length) return unknown();
        return guardedItem(obj, index, obj.items[index]);
      }
    }
    if (is(obj, 'namespace')) return this.modules.exported(obj.file, key);
    if (is(obj, 'library')) return { ...obj, name: obj.name ? obj.name + '.' + key : key };
    return unknown();
  }

  private call(node: t.CallExpression | t.OptionalCallExpression, scope: Scope): Value {
    const callee = node.callee;
    if (callee.type === 'Identifier' && callee.name === 'require' && node.arguments[0]?.type === 'StringLiteral') {
      return this.modules.imported(scope.path, node.arguments[0].value, '');
    }
    const argumentsOf = () => node.arguments.map(arg => this.evaluate(arg, scope));
    let fn: Value;
    if ((callee.type === 'MemberExpression' || callee.type === 'OptionalMemberExpression') && !callee.computed) {
      const base = this.evaluate(callee.object, scope);
      const key = keyOf(callee.property)!;
      if (['map', 'flatMap', 'filter', 'slice'].includes(key)) {
        return arrayCall(base, key, argumentsOf(), (fn, args) => this.invoke(fn, args, true), () => --this.remaining > 0);
      }
      fn = this.member(base, key);
    } else fn = this.evaluate(callee, scope);
    if (!is(fn, 'function') && !is(fn, 'choice') && !is(fn, 'library')) return unknown();
    // Opaque package calls cannot produce an inferred element. The root
    // visitor still inspects any JSX passed in their arguments independently.
    if (is(fn, 'library') && !['react', 'react-dom', 'next/dynamic', 'react/jsx-runtime', 'react/jsx-dev-runtime']
      .includes(fn.source)) return unknown();
    const args = argumentsOf();
    const execute = (value: Value): Value => {
      if (--this.remaining < 0) return unknown();
      if (is(value, 'function')) return this.invoke(value, args);
      if (is(value, 'choice')) return choose(value.test, execute(value.yes), execute(value.no));
      if (!is(value, 'library')) return unknown();
      const name = value.name.replace(/^default\./, '');
      if ((value.source === 'react' && name === 'lazy') || (value.source === 'next/dynamic' && name === 'default')) {
        const loader = args[0];
        if (is(loader, 'function') && loader.node.body.type === 'ImportExpression') {
          const specifier = loader.node.body.source;
          if (specifier.type === 'StringLiteral') return this.modules.imported(loader.scope.path, specifier.value, 'default');
        }
      }
      if (value.source === 'react') {
        if (name === 'memo' || name === 'forwardRef' || name === 'useCallback') return args[0];
        if (name === 'useMemo' && is(args[0], 'function')) return this.invoke(args[0], []);
      }
      if (value.source === 'react-dom' && name === 'createPortal') {
        const data = props();
        data.fields.set('children', args[0]);
        return { kind: 'element', tag: value, props: data, site: site(scope.path, node) };
      }
      if (isElementFactory(value.source, name)) {
        const data = props();
        merge(data, args[1]);
        if (name === 'createElement' && args.length > 2) data.fields.set('children', list(args.slice(2)));
        return { kind: 'element', tag: args[0], props: data, site: site(scope.path, node) };
      }
      return unknown();
    };
    return execute(fn);
  }

  evaluate: Evaluate = (node, scope) => {
    if (!node) return undefined;
    if (--this.remaining < 0 || this.depth > 96) return unknown();
    this.depth++;
    try {
      return this.expression(node, scope);
    } finally {
      this.depth--;
    }
  };

  private expression(node: t.Node, scope: Scope): Value {
    const read = (n: t.Node) => this.evaluate(n, scope);
    switch (node.type) {
      case 'StringLiteral':
      case 'BooleanLiteral':
      case 'NumericLiteral': return node.value;
      case 'NullLiteral': return null;
      case 'JSXIdentifier':
      case 'Identifier': return scope.get(node.name);
      case 'ThisExpression': return scope.get('this');
      case 'JSXFragment':
      case 'JSXElement': return jsx(node, scope, this.evaluate);
      case 'TSNonNullExpression':
      case 'TSAsExpression':
      case 'TSSatisfiesExpression':
      case 'TSTypeAssertion':
      case 'JSXExpressionContainer':
      case 'ParenthesizedExpression': return read(node.expression);
      case 'FunctionExpression':
      case 'FunctionDeclaration':
      case 'ArrowFunctionExpression':
      case 'ObjectMethod': return { kind: 'function', node, scope: scope.live };
      case 'ClassExpression':
      case 'ClassDeclaration': {
        const method = node.body.body.find(m => m.type === 'ClassMethod' && keyOf(m.key) === 'render');
        if (method?.type === 'ClassMethod') return { kind: 'function', node: method, scope: scope.live };
        return unknown();
      }
      case 'ArrayExpression': {
        const result: List = list([]);
        for (const item of node.elements) {
          if (item?.type === 'SpreadElement') {
            const spread = read(item.argument);
            if (!is(spread, 'list')) return unknown();
            if (spread.variableSize) result.variableSize = true;
            for (const [i, value] of spread.items.entries()) {
              const guards = spread.conditions?.[i];
              if (guards) (result.conditions ??= [])[result.items.length] = guards;
              result.items.push(value);
            }
          } else result.items.push(this.evaluate(item, scope));
          if (result.items.length > 512) return unknown();
        }
        return result;
      }
      case 'ObjectExpression': {
        const result = props();
        for (const item of node.properties) {
          if (item.type === 'SpreadElement') merge(result, read(item.argument));
          else {
            const key = item.computed ? propertyName(read(item.key)) : keyOf(item.key);
            if (!key) merge(result, unknown());
            else result.fields.set(key, read(item.type === 'ObjectMethod' ? item : item.value));
          }
        }
        return result;
      }
      case 'JSXMemberExpression':
      case 'MemberExpression':
      case 'OptionalMemberExpression': {
        const obj = read(node.object);
        const index = node.type !== 'JSXMemberExpression' && node.computed;
        const key = index ? read(node.property) : keyOf(node.property);
        if (is(key, 'choice')) return choose(key.test, this.member(obj, String(key.yes)), this.member(obj, String(key.no)));
        const name = propertyName(key);
        return name === undefined ? unknown() : this.member(obj, name);
      }
      case 'CallExpression':
      case 'OptionalCallExpression': return this.call(node, scope);
      case 'UnaryExpression': {
        if (node.operator === 'void') return undefined;
        if (node.operator === '-') {
          const number = read(node.argument);
          return typeof number === 'number' ? -number : unknown();
        }
        if (node.operator !== '!') return unknown();
        const v = truth(guardValue(node.argument, scope, this.evaluate));
        return typeof v === 'boolean' ? !v : inverse(v);
      }
      case 'BinaryExpression': {
        // A length rendered as text is numeric. As a predicate it identifies
        // a branch, even for a literal list containing a known number of rows.
        const left = node.left;
        if (node.operator !== '+' && left.type === 'MemberExpression' && !left.computed &&
            keyOf(left.property) === 'length' && left.object.type === 'Identifier') {
          const source = scope.get(left.object.name);
          if (is(source, 'list')) return binary(node.operator, source.symbolicLength ??= unknown(), read(node.right));
        }
        return binary(node.operator, read(left), read(node.right));
      }
      case 'ConditionalExpression': {
        const test = truth(guardValue(node.test, scope, this.evaluate));
        if (typeof test === 'boolean') {
          const value = read(test ? node.consequent : node.alternate);
          if (!scope.structural) return value;
          return alternative(value, read(test ? node.alternate : node.consequent));
        }
        return choose(test, read(node.consequent), read(node.alternate));
      }
      case 'LogicalExpression': {
        const right = lazy(() => read(node.right));
        const first = node.operator === '??' ? read(node.left) : guardValue(node.left, scope, this.evaluate);
        // A resolved branch of a choice or a concrete component call already
        // has a structural constraint. Do not reconnect its excluded child.
        const fallback = (left: Value) => is(first, 'choice') || !scope.structural ? left : alternative(left, right());
        const combine = (left: Value): Value => {
          if (--this.remaining < 0) return unknown();
          if (is(left, 'choice')) return choose(left.test, combine(left.yes), combine(left.no));
          if (node.operator === '??') {
            if (is(left, 'unknown')) return choose(symbolFor(left, 'nullish'), right(), left);
            return left == null ? right() : fallback(left);
          }
          const and = node.operator === '&&';
          const test = truth(left);
          if (typeof test === 'boolean') return test === and ? right() : fallback(left);
          return and ? choose(test, right(), null) : choose(test, left, right());
        };
        return combine(first);
      }
      case 'TemplateLiteral': {
        let result = node.quasis[0]?.value.cooked ?? '';
        for (const [i, expr] of node.expressions.entries()) {
          const v = read(expr);
          if (typeof v === 'object') return unknown();
          result += String(v) + node.quasis[i + 1]!.value.cooked;
        }
        return result;
      }
      default: return unknown();
    }
  }
}
