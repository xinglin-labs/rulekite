import type * as t from '@babel/types';
import { applyEffect, declare, parameters } from './bindings.js';
import { Interpreter } from './evaluate.js';
import type { ModuleGraph } from './graph.js';
import { Renderer } from './render.js';
import { choose, eachChild, site, truth, unknown, type Scope, type Unknown } from './values.js';

// Inspect local JSX even in unmounted branches, tests and callback bodies.
// Component calls reached from another root use the caller's actual props.
export function analyze(graph: ModuleGraph, path: string) {
  const vm = new Interpreter(graph);
  const renderer = new Renderer(path, vm);
  const module = vm.modules.load(path);
  if (!module) return renderer.findings;
  const factories = new Set(['createElement', 'jsx', 'jsxs', 'jsxDEV']);
  for (const stmt of module.program.body) {
    if (stmt.type !== 'ImportDeclaration') continue;
    for (const spec of stmt.specifiers) {
      if (spec.type === 'ImportSpecifier' && spec.imported.type === 'Identifier' &&
          factories.has(spec.imported.name)) factories.add(spec.local.name);
    }
  }
  const guards: Unknown[] = [];
  vm.begin();
  function visit(node: t.Node, scope: Scope, nested: boolean, output = false): void {
    switch (node.type) {
      case 'ClassMethod':
      case 'ObjectMethod':
      case 'ArrowFunctionExpression':
      case 'FunctionDeclaration':
      case 'FunctionExpression': {
        const inner = parameters(node, node.params.map(unknown), scope, vm.evaluate);
        visit(node.body, inner, false, true);
        return;
      }
      case 'BlockStatement': {
        const block = scope.child();
        for (const stmt of node.body) declare(stmt, block, vm.evaluate);
        const checkpoint = guards.length;
        for (const stmt of node.body) {
          visit(stmt, block, false);
          applyEffect(stmt, block, vm.evaluate);
          if (stmt.type === 'IfStatement' && !stmt.alternate) {
            const body = stmt.consequent;
            if (body.type === 'ReturnStatement' ||
                (body.type === 'BlockStatement' && body.body.at(-1)?.type === 'ReturnStatement')) {
              const test = truth(vm.evaluate(stmt.test, block));
              if (typeof test !== 'boolean') guards.push(test);
            }
          }
        }
        guards.length = checkpoint;
        return;
      }
      case 'JSXAttribute':
        // Even opaque components can receive self-contained JSX trees.
        nested = false;
        break;
      case 'JSXElement':
      case 'JSXFragment':
      case 'CallExpression':
      case 'OptionalCallExpression': {
        const call = node.type === 'CallExpression' || node.type === 'OptionalCallExpression';
        // Calls within JSX are already evaluated with the surrounding tree.
        // Outside it inspect returned expressions, element factories and JSX arguments.
        const root = !call || output ||
          (node.callee.type === 'Identifier' && factories.has(node.callee.name)) ||
          (node.callee.type === 'MemberExpression' && node.callee.property.type === 'Identifier' &&
            factories.has(node.callee.property.name)) ||
          node.arguments.some(arg => arg.type === 'JSXElement' || arg.type === 'JSXFragment');
        if (!nested && root) {
          vm.begin();
          let value = vm.evaluate(node, scope);
          for (const test of guards) value = choose(test, null, value);
          renderer.check(value, site(path, node));
        }
        // Even an opaque call may contain a JSX argument (e.g. root.render).
        nested = !call;
        break;
      }
    }
    const result = node.type === 'ReturnStatement' || node.type === 'ExportDefaultDeclaration' ||
      output && (node.type === 'ConditionalExpression' || node.type === 'LogicalExpression');
    eachChild(node, child => visit(child, scope, nested, result));
  }
  visit(module.program, module.scope, false);
  return renderer.findings;
}
