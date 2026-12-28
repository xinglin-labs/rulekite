import type * as t from '@babel/types';
import { mutateList } from './collections.js';
import {
  choose, field, guardedItem, inverse, is, keyOf, lazy, props, Scope, truth, unknown,
  type Read, type Unknown, type Value,
} from './values.js';

export type Evaluate = (node: t.Node | null | undefined, scope: Scope) => Value;

function bindPattern(
  node: t.Node, read: Read, scope: Scope, evaluate: Evaluate,
) {
  switch (node.type) {
    case 'Identifier':
      scope.bind(node.name, read);
      break;
    case 'AssignmentPattern':
      bindPattern(node.left, lazy(() => {
        const value = read();
        return value === undefined ? evaluate(node.right, scope) : value;
      }), scope, evaluate);
      break;
    case 'ObjectPattern': {
      const taken = new Set<string>();
      for (const item of node.properties) {
        if (item.type === 'RestElement') {
          bindPattern(item.argument, lazy(() => {
            const source = read();
            const rest = props(!is(source, 'object') || source.spread);
            if (is(source, 'object')) {
              for (const [name, value] of source.fields) if (!taken.has(name)) rest.fields.set(name, value);
            }
            return rest;
          }), scope, evaluate);
          continue;
        }
        const key = item.computed ? undefined : keyOf(item.key);
        if (key) taken.add(key);
        bindPattern(item.value, lazy(() => {
          const value = read();
          return is(value, 'object') && key ? field(value, key) : unknown();
        }), scope, evaluate);
      }
      break;
    }
    case 'ArrayPattern':
      node.elements.forEach((item, index) => {
        if (!item) return;
        bindPattern(item, lazy(() => {
          const value = read();
          return is(value, 'list') ? guardedItem(value, index, value.items[index]) : unknown();
        }), scope, evaluate);
      });
      break;
  }
}

function assignment(stmt: t.Statement, scope: Scope, evaluate: Evaluate) {
  if (stmt.type !== 'ExpressionStatement') return;
  const expr = stmt.expression;
  if (expr.type === 'AssignmentExpression' && expr.left.type === 'Identifier') {
    if (expr.right.type === 'Identifier') scope.trackAlias(expr.left.name, expr.right.name);
    scope.assign(expr.left.name, expr.operator === '=' ? evaluate(expr.right, scope) : unknown());
    return;
  }
  if (expr.type !== 'CallExpression' || expr.callee.type !== 'MemberExpression' ||
      expr.callee.object.type !== 'Identifier') return;
  const key = expr.callee.object.name;
  const method = keyOf(expr.callee.property);
  if (!method || !['push', 'pop', 'shift', 'unshift', 'splice'].includes(method)) return;
  const current = scope.get(key);
  if (!is(current, 'list') && !is(current, 'choice')) return;
  const next = method === 'splice' ? unknown() :
    mutateList(current, method, expr.arguments.map(arg => evaluate(arg, scope)));
  scope.replaceList(key, current, next);
}

const statements = (s: t.Statement) => s.type === 'BlockStatement' ? s.body : [s];

function declare(node: t.Node, scope: Scope, evaluate: Evaluate) {
  if (node.type === 'FunctionDeclaration' && node.id) {
    scope.set(node.id.name, { kind: 'function', scope, node });
  } else if (node.type === 'ClassDeclaration' && node.id) {
    scope.bind(node.id.name, lazy(() => evaluate(node, scope)));
  } else if (node.type === 'VariableDeclaration') {
    for (const entry of node.declarations) {
      if (entry.id.type === 'Identifier' && entry.init?.type === 'Identifier') {
        scope.trackAlias(entry.id.name, entry.init.name);
      }
      const capture = scope.capture();
      bindPattern(entry.id, lazy(() => evaluate(entry.init, capture)), scope, evaluate);
    }
  } else if (node.type === 'ExportNamedDeclaration' || node.type === 'ExportDefaultDeclaration') {
    if (node.declaration) declare(node.declaration, scope, evaluate);
    if (node.type === 'ExportDefaultDeclaration') {
      const capture = scope.capture();
      scope.bind('default', lazy(() => evaluate(node.declaration, capture)));
    }
  }
}

export function parameters(fn: t.Function, args: Value[], parent: Scope, evaluate: Evaluate, structural = true) {
  const scope = parent.child(structural);
  if (fn.type === 'ClassMethod') {
    const self = props();
    self.fields.set('props', args[0]);
    scope.set('this', self);
  }
  fn.params.forEach((param, i) => {
    if (param.type === 'RestElement') {
      bindPattern(param.argument, () => ({ kind: 'list', items: args.slice(i) }), scope, evaluate);
    } else {
      bindPattern(param, () => args[i], scope, evaluate);
    }
  });
  return scope;
}

// At a concrete component invocation the caller already selected the props.
// In a definition or mapping callback keep the identity of local guards.
export function guardValue(node: t.Node, scope: Scope, evaluate: Evaluate): Value {
  if (scope.structural && node.type === 'Identifier') return scope.get(node.name, true);
  return evaluate(node, scope);
}

export type Guard = Unknown | (() => boolean | Unknown);
export type Inspect = (node: t.Statement | t.Expression, scope: Scope, guards: Guard[]) => void;
interface Exit { done: boolean; value: Value }

const fallthrough: Exit = { done: false, value: undefined };
const negate = (test: Unknown | boolean) => typeof test === 'boolean' ? !test : inverse(test);

// A component definition and a call with concrete props share one statement
// walker. Only the former inspects independent JSX roots in callback bodies.
export function evaluateBlock(
  body: t.Statement[], scope: Scope, evaluate: Evaluate, inspect?: Inspect, guards: Guard[] = [], depth = 0,
): Exit {
  if (depth > 64) return { done: true, value: unknown() };
  for (const stmt of body) if (stmt.type === 'FunctionDeclaration') declare(stmt, scope, evaluate);
  let position = 0;
  const initialGuards = guards;
  const early: { test: Unknown; value: Value }[] = [];
  const finish = (value: Value, done: boolean) => {
    // A return stops ordinary statements, but later function declarations
    // are still available to earlier JSX, including opaque callback props.
    if (inspect && done) for (let i = position + 1; i < body.length; i++) {
      const later = body[i]!;
      if (later.type === 'FunctionDeclaration') inspect(later, scope, initialGuards);
    }
    for (let i = early.length - 1; i >= 0; i--) value = choose(early[i]!.test, early[i]!.value, value);
    return { value, done };
  };
  for (; position < body.length; position++) {
    const stmt = body[position]!;
    if (stmt.type === 'IfStatement') {
      inspect?.(stmt.test, scope, guards);
      const predicate = truth(guardValue(stmt.test, scope, evaluate));
      const test = scope.structural && typeof predicate === 'boolean' ? unknown() : predicate;
      const branch = (node: t.Statement | null | undefined, guard: Unknown | boolean) => {
        const child = scope.child();
        if (!node || guard === false) return { child, ...fallthrough };
        const path = guard === true ? guards : guards.concat(guard);
        return { child, ...evaluateBlock(statements(node), child, evaluate, inspect, path, depth + 1) };
      };
      const yes = branch(stmt.consequent, test);
      const no = branch(stmt.alternate, negate(test));
      if (yes.done && no.done) return finish(choose(test, yes.value, no.value), true);
      if (yes.done || no.done) {
        const returning = yes.done ? test : negate(test);
        const exit = yes.done ? yes : no;
        if (typeof returning === 'boolean') return finish(exit.value, true);
        early.push({ test: returning, value: exit.value });
        guards = guards.concat(inverse(returning));
      }
      if (!yes.child.writes && !no.child.writes) continue;
      for (const key of new Set([...yes.child.writes ?? [], ...no.child.writes ?? []])) {
        const read = (child: Scope) => child.writes?.has(key) ? child.get(key) : scope.get(key);
        const next = yes.done ? read(no.child) : no.done ? read(yes.child) :
          choose(test, read(yes.child), read(no.child));
        scope.assign(key, next);
      }
      continue;
    }
    if (stmt.type !== 'FunctionDeclaration') declare(stmt, scope, evaluate);
    inspect?.(stmt, scope, guards);
    if (stmt.type === 'ReturnStatement') {
      return finish(inspect ? undefined : evaluate(stmt.argument, scope), true);
    }
    assignment(stmt, scope, evaluate);
    if (!inspect && ['TryStatement', 'SwitchStatement', 'ForStatement', 'WhileStatement'].includes(stmt.type)) {
      return finish(unknown(), true);
    }
  }
  return finish(undefined, false);
}

// Import bindings are hoisted. Delay all other initialization until imports
// are registered, then process assignments in source order without executing code.
export function initializeModule(body: t.Statement[], scope: Scope, evaluate: Evaluate) {
  if (hasEffects(body)) evaluateBlock(body, scope, evaluate, () => {});
  else for (const stmt of body) declare(stmt, scope, evaluate);
}

export function hasEffects(body: t.Statement[]) {
  return body.some(stmt => stmt.type === 'IfStatement' || stmt.type === 'ExpressionStatement' &&
    (stmt.expression.type === 'AssignmentExpression' || stmt.expression.type === 'CallExpression' &&
      stmt.expression.callee.type === 'MemberExpression'));
}
