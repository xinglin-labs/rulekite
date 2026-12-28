import type { Reference } from '../path-case/references.js';
import { isDeclarationFile, isLiteral, isNode, reference, type Program } from '../path-case/scripts.js';

export function scriptReferences(program: Program, path: string): Reference[] {
  const references: Reference[] = [];
  // Only accept a literal as the complete value of a supported expression.
  // Syntax wrappers preserve that context. Call arguments and object keys do not.
  function visit(node: unknown, candidate = false): void {
    if (Array.isArray(node)) {
      for (const item of node) visit(item, candidate);
      return;
    }
    if (!isNode(node)) return;
    if (isLiteral(node)) {
      const match = candidate && reference(node, 'url');
      if (match) references.push(match);
      return;
    }

    switch (node.type) {
      case 'ImportDeclaration': {
        if (node.importKind === 'type' || !isNode(node.source) || !isLiteral(node.source)) return;
        const match = reference(node.source, 'import');
        if (match) references.push(match);
        return;
      }
      case 'ImportExpression':
      case 'TaggedTemplateExpression':
        return;
      case 'TSModuleDeclaration':
        // Babel omits the kind on nested segments of a dotted namespace.
        if (isDeclarationFile(path) || node.declare || (node.kind && node.kind !== 'namespace')) return;
        return visit(node.body);
      case 'TSModuleBlock':
        return visit(node.body);
      case 'TSAsExpression':
      case 'TSSatisfiesExpression':
      case 'TSTypeAssertion':
      case 'TSNonNullExpression':
      case 'JSXExpressionContainer':
        return visit(node.expression, candidate);
      case 'VariableDeclarator':
        visit(node.id);
        return visit(node.init, true);
      case 'AssignmentPattern':
        visit(node.left);
        return visit(node.right, true);
      case 'ClassProperty':
      case 'ObjectProperty':
      case 'JSXAttribute':
        return visit(node.value, true);
      case 'ArrayExpression':
        return visit(node.elements, true);
      case 'AssignmentExpression':
        visit(node.left);
        return visit(node.right, node.operator === '=');
      case 'ArrowFunctionExpression':
        visit(node.params);
        return visit(node.body, true);
      case 'ReturnStatement':
        return visit(node.argument, true);
      case 'LogicalExpression':
        // A literal URL is truthy, so it can never be the result on the left of &&.
        visit(node.left, candidate && node.operator !== '&&');
        return visit(node.right, candidate);
      case 'ConditionalExpression':
        visit(node.consequent, candidate);
        return visit(node.alternate, candidate);
    }

    if (node.type.startsWith('TS')) return;
    for (const key in node) {
      if (key !== 'loc' && key !== 'extra' && key !== 'key') visit(node[key]);
    }
  }
  visit(program);
  return references;
}
