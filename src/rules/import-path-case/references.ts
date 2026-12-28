import type { Reference } from '../path-case/references.js';
import { isLiteral, isNode, reference, type Program } from '../path-case/scripts.js';

export function moduleReferences(program: Program): Reference[] {
  const refs: Reference[] = [];

  function add(node: unknown) {
    if (!isNode(node) || !isLiteral(node)) return;
    const match = reference(node, 'import');
    if (match) refs.push(match);
  }

  function visit(node: unknown): void {
    if (Array.isArray(node)) {
      for (const child of node) visit(child);
      return;
    }
    if (!isNode(node)) return;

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
          add(node.arguments[0]);
        }
        break;
    }
    for (const key in node) {
      if (key !== 'loc' && key !== 'extra') visit(node[key]);
    }
  }

  visit(program);
  return refs;
}
