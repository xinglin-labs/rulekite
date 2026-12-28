import type * as t from '@babel/types';
import { RequireScope } from './require.js';
import type { Reference } from '../path-case/references.js';
import { isLiteral, isNode, reference, type Program } from '../path-case/scripts.js';

export function moduleReferences(program: Program): Reference[] {
  const refs: { ref: Reference; scope?: RequireScope }[] = [];

  function add(node: unknown, scope?: RequireScope) {
    if (!isNode(node) || !isLiteral(node)) return;
    const match = reference(node, 'import');
    if (match) refs.push({ ref: match, scope });
  }

  function visit(node: unknown, parent: RequireScope): void {
    if (Array.isArray(node)) {
      for (const child of node) visit(child, parent);
      return;
    }
    if (!isNode(node)) return;

    const scope = parent.enter(node as t.Node);
    switch (node.type) {
      case 'ImportDeclaration':
      case 'ExportAllDeclaration':
        return add(node.source);
      case 'ExportNamedDeclaration':
        // An exported declaration can itself contain import() or require().
        if (node.source) return add(node.source);
        break;
      case 'ImportExpression':
        add(node.source);
        break;
      case 'TSImportType':
        add(node.argument);
        break;
      case 'TSExternalModuleReference':
        add(node.expression);
        break;
      case 'CallExpression':
        if (isNode(node.callee) && node.callee.type === 'Identifier' && node.callee.name === 'require' &&
            Array.isArray(node.arguments) && node.arguments.length === 1) {
          add(node.arguments[0], scope);
        }
        break;
    }
    // Method names and decorators are evaluated outside the parameter scope.
    const method = node.type === 'ClassMethod' || node.type === 'ClassPrivateMethod' || node.type === 'ObjectMethod';
    for (const key in node) {
      if (key === 'loc' || key === 'extra') continue;
      visit(node[key], method && (key === 'key' || key === 'decorators') ? parent : scope);
    }
  }

  visit(program, new RequireScope());
  return refs.filter(({ scope }) => !scope || scope.isLoader()).map(({ ref }) => ref);
}
