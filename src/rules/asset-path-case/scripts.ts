import { createRequire } from 'node:module';
import type { ParserPlugin, parseExpression } from '@babel/parser';
import type { Reference } from './references.js';

const require = createRequire(import.meta.url);
type Literal = Extract<ReturnType<typeof parseExpression>, { type: 'StringLiteral' | 'TemplateLiteral' }>;
type SyntaxNode = { type: string; [key: string]: unknown };

function isNode(value: unknown): value is SyntaxNode {
  return typeof value === 'object' && value !== null && 'type' in value && typeof value.type === 'string';
}

function isLiteral(node: SyntaxNode): node is SyntaxNode & Literal {
  return node.type === 'StringLiteral' || node.type === 'TemplateLiteral';
}

function reference(node: Literal, kind: 'url' | 'import'): Reference | undefined {
  const value = node.type === 'StringLiteral' ? node.value :
    node.expressions.length === 0 ? node.quasis[0]?.value.cooked : undefined;
  if (!value || !node.loc) return;
  if (kind === 'url' && (!value.startsWith('/') || value.startsWith('//'))) return;
  // Babel reports a zero-based column at the opening quote.
  const { line, column } = node.loc.start;
  return { kind, value, line, column: column + 2 };
}

export function scriptReferences(path: string, source: string): Reference[] {
  const { parse } = require('@babel/parser') as typeof import('@babel/parser');
  const plugins: ParserPlugin[] = ['decorators-legacy', 'decoratorAutoAccessors', 'deprecatedImportAssert'];
  if (/\.tsx?$/i.test(path)) plugins.push(['typescript', { dts: /\.d\.ts$/i.test(path) }]);
  if (!/\.ts$/i.test(path)) plugins.push('jsx');
  const { program } = parse(source, {
    sourceType: 'unambiguous',
    createImportExpressions: true,
    attachComment: false,
    plugins,
  });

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
      case 'TSAsExpression':
      case 'TSSatisfiesExpression':
      case 'TSTypeAssertion':
      case 'TSNonNullExpression':
      case 'JSXExpressionContainer':
        return visit(node.expression, candidate);
      case 'VariableDeclarator':
        return visit(node.init, true);
      case 'ClassProperty':
      case 'ObjectProperty':
      case 'JSXAttribute':
        return visit(node.value, true);
      case 'ArrayExpression':
        return visit(node.elements, true);
      case 'AssignmentExpression':
        return visit(node.right, node.operator === '=');
      case 'ArrowFunctionExpression':
        return visit(node.body, true);
      case 'ReturnStatement':
        return visit(node.argument, true);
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
