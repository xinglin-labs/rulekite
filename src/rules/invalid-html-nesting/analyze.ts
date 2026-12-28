import type * as t from '@babel/types';
import { evaluateBlock, guardValue, hasEffects, parameters, type Guard, type Inspect } from './bindings.js';
import { Interpreter } from './evaluate.js';
import type { ModuleGraph } from './graph.js';
import { isElementFactory } from './modules.js';
import { Renderer } from './render.js';
import { choose, eachChild, inverse, is, site, truth, unknown, type Scope, type Unknown } from './values.js';

// Inspect local JSX even in unmounted branches, tests and callback bodies.
// Component calls reached from another root use the caller's actual props.
function collect(graph: ModuleGraph, path: string) {
  const vm = new Interpreter(graph);
  vm.begin();
  const renderer = new Renderer(path, vm);
  const module = vm.modules.load(path);
  if (!module) return renderer.findings;
  const factories = new Set(['createElement', 'jsx', 'jsxs', 'jsxDEV']);
  let mayUseFactory: boolean | undefined;
  function factory(callee: t.Node, scope: Scope) {
    if (callee.type === 'Identifier' && factories.has(callee.name)) return true;
    if (callee.type === 'MemberExpression' && callee.property.type === 'Identifier' &&
        factories.has(callee.property.name)) return true;
    if (callee.type !== 'Identifier' && callee.type !== 'MemberExpression') return false;
    if (!(mayUseFactory ??= graph.mayUseFactory(path))) return false;
    const binding = vm.evaluate(callee, scope);
    return is(binding, 'library') && isElementFactory(binding.source, binding.name.replace(/^default\./, ''));
  }

  const inspect: Inspect = (node, scope, guards) => visit(node, scope, guards, false);
  function visit(node: t.Node, scope: Scope, guards: Guard[], nested: boolean, output = false): void {
    switch (node.type) {
      case 'ClassMethod':
      case 'ObjectMethod':
      case 'ArrowFunctionExpression':
      case 'FunctionDeclaration':
      case 'FunctionExpression': {
        const inner = parameters(node, node.params.map(unknown), scope, vm.evaluate);
        visit(node.body, inner, guards, false, true);
        return;
      }
      case 'BlockStatement':
        evaluateBlock(node.body, scope.child(), vm.evaluate, inspect, guards);
        return;
      case 'ConditionalExpression':
      case 'LogicalExpression': {
        if (nested) break;
        if (node.type === 'LogicalExpression' && node.operator === '??') {
          visit(node.left, scope, guards, false, output);
          visit(node.right, scope, guards, false, output);
          return;
        }
        const first = node.type === 'ConditionalExpression' ? node.test : node.left;
        visit(first, scope, guards, false, output);
        // Most ternaries only compute data or CSS. Read the predicate only
        // if an arm actually contains a root that needs to be inspected.
        let test: boolean | Unknown | undefined;
        const arm = (child: t.Node, positive: boolean) => {
          const condition = () => {
            test ??= truth(guardValue(first, scope, vm.evaluate));
            if (typeof test === 'boolean') return true;
            return positive ? test : inverse(test);
          };
          visit(child, scope, guards.concat(condition), false, output);
        };
        if (node.type === 'ConditionalExpression') {
          arm(node.consequent, true);
          arm(node.alternate, false);
        } else arm(node.right, node.operator === '&&');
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
        if (!nested && (!call || output || factory(node.callee, scope) ||
            node.arguments.some(arg => arg.type === 'JSXElement' || arg.type === 'JSXFragment'))) {
          vm.begin();
          let value = vm.evaluate(node, scope);
          for (const guard of guards) value = choose(typeof guard === 'function' ? guard() : guard, value, null);
          renderer.check(value, site(path, node));
        }
        // Even an opaque call may contain a JSX argument (e.g. root.render).
        nested = !call;
        break;
      }
    }
    const result = node.type === 'ReturnStatement' || node.type === 'ExportDefaultDeclaration';
    eachChild(node, child => visit(child, scope, guards, nested, result));
  }

  // The module's exported bindings see final values. Direct JSX expressions
  // in a module with assignments must instead see values at the use site.
  const body = module.program.body;
  if (hasEffects(body)) {
    evaluateBlock(body, module.scope.child(), vm.evaluate, inspect);
  } else visit(module.program, module.scope, [], false);
  return renderer.findings;
}

// Compare a fully instantiated component against what its definition alone
// proves. A caller can supply the only evidence for a host, attribute or text.
export function createAnalyzer(graph: ModuleGraph) {
  const results = new Map<string, ReturnType<typeof collect>>();
  function findings(path: string) {
    const known = results.get(path);
    if (known) return known;
    const found = collect(graph, path);
    results.set(path, found);
    return found;
  }
  function withoutDefinitionDuplicates(path: string) {
    const visible = new Map(findings(path));
    for (const [id, issue] of visible) {
      if (!issue.indirect) continue;
      for (const other of findings(issue.definition).values()) {
        // A caller can fix a polymorphic tag that the definition only
        // describes as one of multiple alternatives.
        if (issue.fixedTags && !other.fixedTags) continue;
        if (other.relationship === issue.relationship && !other.indirect) {
          visible.delete(id);
          break;
        }
      }
    }
    return visible;
  }
  return { raw: findings, withoutDefinitionDuplicates };
}

export function analyze(graph: ModuleGraph, path: string) {
  return createAnalyzer(graph).withoutDefinitionDuplicates(path);
}
