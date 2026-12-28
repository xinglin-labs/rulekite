import type * as t from '@babel/types';
import {
  choose, field, is, keyOf, lazy, list, props, Scope, truth, unknown, type Read, type Value,
} from './values.js';

export type Evaluate = (node: t.Node | null | undefined, scope: Scope) => Value;

export function bindPattern(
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
          return is(value, 'list') ? value.items[index] : unknown();
        }), scope, evaluate);
      });
      break;
  }
}

function assignment(stmt: t.Statement, scope: Scope, evaluate: Evaluate) {
  if (stmt.type !== 'ExpressionStatement') return;
  const expr = stmt.expression;
  if (expr.type === 'AssignmentExpression' && expr.left.type === 'Identifier') {
    return { key: expr.left.name, value: expr.operator === '=' ? evaluate(expr.right, scope) : unknown() };
  }
  if (expr.type !== 'CallExpression' || expr.callee.type !== 'MemberExpression' ||
      expr.callee.object.type !== 'Identifier') return;
  const key = expr.callee.object.name;
  const method = keyOf(expr.callee.property);
  if (!method || !['push', 'pop', 'shift', 'unshift', 'splice'].includes(method)) return;
  const current = scope.get(key);
  if (!is(current, 'list')) return;
  const items = [...current.items];
  const args = expr.arguments.map(arg => evaluate(arg, scope));
  if (method === 'pop') items.pop();
  else if (method === 'shift') items.shift();
  else if (method === 'push') items.push(...args);
  else if (method === 'unshift') items.unshift(...args);
  else return { key, value: unknown() };
  return { key, value: items.length > 512 ? unknown() : list(items) };
}

const statements = (s: t.Statement) => s.type === 'BlockStatement' ? s.body : [s];

export function applyEffect(stmt: t.Statement, scope: Scope, evaluate: Evaluate) {
  if (stmt.type === 'ExpressionStatement') {
    const update = assignment(stmt, scope, evaluate);
    if (update) scope.set(update.key, update.value);
  }
  if (stmt.type !== 'IfStatement') return;
  const yes = statements(stmt.consequent);
  const no = stmt.alternate && statements(stmt.alternate);
  const a = yes.length === 1 && assignment(yes[0]!, scope, evaluate);
  const b = no?.length === 1 && assignment(no[0]!, scope, evaluate);
  if (!a && !b) return;
  const test = truth(evaluate(stmt.test, scope));
  if (a) scope.set(a.key, choose(test, a.value, b && b.key === a.key ? b.value : scope.get(a.key)));
  if (b && (!a || a.key !== b.key)) scope.set(b.key, choose(test, scope.get(b.key), b.value));
}

export function declare(node: t.Node, scope: Scope, evaluate: Evaluate) {
  if (node.type === 'FunctionDeclaration' && node.id) {
    scope.set(node.id.name, { kind: 'function', scope, node });
  } else if (node.type === 'ClassDeclaration' && node.id) {
    scope.bind(node.id.name, lazy(() => evaluate(node, scope)));
  } else if (node.type === 'VariableDeclaration') {
    for (const entry of node.declarations) {
      bindPattern(entry.id, lazy(() => evaluate(entry.init, scope)), scope, evaluate);
    }
  } else if (node.type === 'ExportNamedDeclaration' || node.type === 'ExportDefaultDeclaration') {
    if (node.declaration) declare(node.declaration, scope, evaluate);
  }
}

export function parameters(fn: t.Function, args: Value[], parent: Scope, evaluate: Evaluate) {
  const scope = parent.child();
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

// Follow only actual return statements. A nested callback has its own return boundary.
export function evaluateBlock(body: t.Statement[], scope: Scope, evaluate: Evaluate): Value {
  for (const s of body) if (s.type === 'FunctionDeclaration') declare(s, scope, evaluate);
  for (const [index, statement] of body.entries()) {
    switch (statement.type) {
      case 'ReturnStatement': return evaluate(statement.argument, scope);
      case 'VariableDeclaration':
        declare(statement, scope, evaluate);
        break;
      case 'ExpressionStatement':
        applyEffect(statement, scope, evaluate);
        break;
      case 'IfStatement': {
        const yes = statements(statement.consequent);
        const no = statement.alternate && statements(statement.alternate);
        const returns = (ss: t.Statement[]) => ss.some(s => s.type === 'ReturnStatement');
        if (returns(yes) || (no && returns(no))) {
          const test = truth(evaluate(statement.test, scope));
          const rest = body.slice(index + 1);
          const run = (ss: t.Statement[]) => evaluateBlock(returns(ss) ? ss : [...ss, ...rest], scope.child(), evaluate);
          if (typeof test === 'boolean') return run(test ? yes : no ?? []);
          // Avoid branching exponentially on successive guards.
          if (no && returns(yes) && returns(no)) return choose(test, run(yes), run(no));
          const next = evaluateBlock(rest, scope.child(), evaluate);
          return choose(test, returns(yes) ? run(yes) : next, no && returns(no) ? run(no) : next);
        }
        applyEffect(statement, scope, evaluate);
        break;
      }
      case 'TryStatement':
      case 'SwitchStatement':
      case 'ForStatement':
      case 'WhileStatement':
        return unknown();
    }
  }
  return undefined;
}
