import type * as t from '@babel/types';
import { evaluateBlock, parameters, type Evaluate } from './bindings.js';
import type { ModuleGraph } from './graph.js';
import { jsx } from './jsx.js';
import { Modules } from './modules.js';
import {
  choose, field, inverse, is, keyOf, lazy, list, merge, props, Scope, site, symbolFor, truth, unknown,
  type Closure, type List, type Value,
} from './values.js';

function propertyName(value: Value) {
  if (typeof value === 'string' || typeof value === 'number') return String(value);
}

function binary(op: string, left: Value, right: Value): Value {
  if (op === '===' || op === '!==') {
    const base = is(left, 'unknown') ? left : right;
    const literal = base === left ? right : left;
    if (is(base, 'unknown') && (literal === null || typeof literal !== 'object')) {
      const test = symbolFor(base, 'equals:' + typeof literal + ':' + String(literal));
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
    case '<': return left < right;
    case '>': return left > right;
    case '<=': return left <= right;
    case '>=': return left >= right;
    default: return unknown();
  }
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

  invoke(fn: Closure, args: Value[]): Value {
    if (this.calls.has(fn.node) || this.calls.size >= 32 || --this.remaining < 0 || fn.node.generator) return unknown();
    this.calls.add(fn.node);
    try {
      const local = parameters(fn.node, args, fn.scope, this.evaluate);
      const body = fn.node.body;
      return body.type === 'BlockStatement'
        ? evaluateBlock(body.body, local, this.evaluate)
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
      if (key === 'length') return obj.items.length;
      if (/^[0-9]+$/.test(key)) return obj.items[Number(key)];
    }
    if (is(obj, 'namespace')) return this.modules.exported(obj.file, key);
    if (is(obj, 'library')) return { ...obj, name: obj.name ? obj.name + '.' + key : key };
    return unknown();
  }

  private arrayCall(input: Value, name: string, args: Value[]): Value {
    if (is(input, 'choice') && --this.remaining > 0) {
      return choose(input.test, this.arrayCall(input.yes, name, args), this.arrayCall(input.no, name, args));
    }
    if (name === 'slice' && is(input, 'list') && args.every(n => typeof n === 'number')) {
      return list(input.items.slice(...args as number[]));
    }
    const callback = args[0];
    if (!is(callback, 'function') || !['map', 'flatMap', 'filter'].includes(name)) return unknown();
    if (!is(input, 'list') && !is(input, 'unknown')) return unknown();
    const source = is(input, 'list') ? input.items : [unknown()];
    const result: Value[] = [];
    for (const [i, item] of source.entries()) {
      const output = this.invoke(callback, [item, is(input, 'list') ? i : unknown(), input]);
      if (name === 'filter') {
        const keep = truth(output);
        if (keep !== false) result.push(item);
      } else if (name === 'flatMap' && is(output, 'list')) result.push(...output.items);
      else result.push(output);
      if (this.remaining < 0 || result.length > 512) return unknown();
    }
    // An unknown collection is a possible source of rows, never evidence of its length.
    if (is(input, 'unknown') && name === 'filter' && result.length) return unknown();
    return list(result);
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
      if (['map', 'flatMap', 'filter', 'slice'].includes(key)) return this.arrayCall(base, key, argumentsOf());
      fn = this.member(base, key);
    } else fn = this.evaluate(callee, scope);
    if (!is(fn, 'function') && !is(fn, 'choice') && !is(fn, 'library')) return unknown();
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
      if ((value.source === 'react' && name === 'createElement') ||
        (/^react\/jsx(-dev)?-runtime$/.test(value.source) && ['jsx', 'jsxs', 'jsxDEV'].includes(name))) {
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
      case 'ObjectMethod': return { kind: 'function', node, scope };
      case 'ClassExpression':
      case 'ClassDeclaration': {
        const method = node.body.body.find(m => m.type === 'ClassMethod' && keyOf(m.key) === 'render');
        if (method?.type === 'ClassMethod') return { kind: 'function', node: method, scope };
        return unknown();
      }
      case 'ArrayExpression': {
        const result: List = list([]);
        for (const item of node.elements) {
          if (item?.type === 'SpreadElement') {
            const spread = read(item.argument);
            if (!is(spread, 'list')) return unknown();
            result.items.push(...spread.items);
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
        const v = truth(read(node.argument));
        return typeof v === 'boolean' ? !v : inverse(v);
      }
      case 'BinaryExpression': return binary(node.operator, read(node.left), read(node.right));
      case 'ConditionalExpression': {
        const test = truth(read(node.test));
        if (typeof test === 'boolean') return read(test ? node.consequent : node.alternate);
        return choose(test, read(node.consequent), read(node.alternate));
      }
      case 'LogicalExpression': {
        const right = lazy(() => read(node.right));
        const combine = (left: Value): Value => {
          if (--this.remaining < 0) return unknown();
          if (is(left, 'choice')) return choose(left.test, combine(left.yes), combine(left.no));
          if (node.operator === '??') {
            if (is(left, 'unknown')) return choose(symbolFor(left, 'nullish'), right(), left);
            return left ?? right();
          }
          const and = node.operator === '&&';
          const test = truth(left);
          if (typeof test === 'boolean') return test === and ? right() : left;
          return and ? choose(test, right(), null) : choose(test, null, right());
        };
        return combine(read(node.left));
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
