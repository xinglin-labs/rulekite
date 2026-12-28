import { createRequire } from 'node:module';
import type { ParserPlugin, parseExpression } from '@babel/parser';
import type { Reference } from './references.js';

const require = createRequire(import.meta.url);
type Literal = Extract<ReturnType<typeof parseExpression>, { type: 'StringLiteral' | 'TemplateLiteral' }>;
type SyntaxNode = { type: string; [key: string]: unknown };

export function isNode(value: unknown): value is SyntaxNode {
  return typeof value === 'object' && value !== null && 'type' in value && typeof value.type === 'string';
}

export function isLiteral(node: SyntaxNode): node is SyntaxNode & Literal {
  return node.type === 'StringLiteral' || node.type === 'TemplateLiteral';
}

export function reference(node: Literal, kind: 'url' | 'import'): Reference | undefined {
  const value = node.type === 'StringLiteral' ? node.value :
    node.expressions.length === 0 ? node.quasis[0]?.value.cooked : undefined;
  if (!value || !node.loc) return;
  if (kind === 'url' && (!value.startsWith('/') || value.startsWith('//'))) return;
  // Babel reports a zero-based column at the opening quote.
  const { line, column } = node.loc.start;
  return { kind, value, line, column: column + 2 };
}

export function isTypeScript(path: string) {
  return /\.(?:[cm]?ts|tsx)$/i.test(path);
}

export function isDeclarationFile(path: string) {
  return /\.d\.[cm]?ts$/i.test(path);
}

export function parseScript(path: string, source: string) {
  const { parse } = require('@babel/parser') as typeof import('@babel/parser');
  const plugins: ParserPlugin[] = ['decorators-legacy', 'decoratorAutoAccessors', 'deprecatedImportAssert'];
  if (isTypeScript(path)) plugins.push(['typescript', { dts: isDeclarationFile(path) }]);
  if (!/\.[cm]?ts$/i.test(path)) plugins.push('jsx');
  const { program } = parse(source, {
    sourceType: 'unambiguous',
    allowReturnOutsideFunction: /\.cjs$/i.test(path),
    createImportExpressions: true,
    attachComment: false,
    plugins,
  });

  return program;
}

export type Program = ReturnType<typeof parseScript>;
