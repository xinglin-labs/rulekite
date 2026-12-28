import type * as t from '@babel/types';
import { initializeModule, type Evaluate } from './bindings.js';
import type { ModuleGraph } from './graph.js';
import { keyOf, lazy, Scope, unknown, type Read, type Value } from './values.js';

interface Module {
  program: t.Program;
  scope: Scope;
  exports: Map<string, Read>;
  stars: string[];
}

export function isElementFactory(source: string, name: string): boolean {
  return (source === 'react' && name === 'createElement') ||
    (/^react\/jsx(?:-dev)?-runtime$/.test(source) && ['jsx', 'jsxs', 'jsxDEV'].includes(name));
}

// A module made solely of lazy declarations cannot expose its imports if
// it exports only types or classes the interpreter always maps to unknown.
// Re-exports, calls with effects and all other forms require full analysis.
export function hasFixedExports(program: t.Program | undefined): boolean {
  return !!program && program.body.every(node => {
    switch (node.type) {
      case 'ImportDeclaration':
      case 'TSInterfaceDeclaration':
      case 'TSTypeAliasDeclaration':
      case 'FunctionDeclaration':
      case 'VariableDeclaration':
      case 'ClassDeclaration':
        return true;
      case 'ExportNamedDeclaration':
        if (node.exportKind === 'type') return true;
        if (node.specifiers.length || node.source) return false;
        if (node.declaration?.type !== 'ClassDeclaration' || node.declaration.superClass) return false;
        return node.declaration.body.body.every(member =>
          !('computed' in member && member.computed) && !('key' in member && keyOf(member.key) === 'render'));
      default: return false;
    }
  });
}

export class Modules {
  private readonly loaded = new Map<string, Module>();
  constructor(private readonly graph: ModuleGraph, private readonly evaluate: Evaluate) {}

  imported(from: string, source: string, name: string): Value {
    const target = this.graph.resolve(from, source);
    if (target.kind === 'ambiguous') return unknown();
    if (target.kind === 'unresolved') return { kind: 'library', source, name };
    const file = target.path;
    if (!name) return { kind: 'namespace', file };
    return this.exported(file, name);
  }

  exported(file: string, name: string, visited = new Set<string>(), depth = 0): Value {
    if (visited.has(file) || depth > 64) return unknown();
    visited.add(file);
    const module = this.load(file);
    if (!module) return unknown();
    const direct = module.exports.get(name);
    if (direct) return direct();
    if (name === 'default') return unknown();
    let match: Value;
    for (const source of module.stars) {
      const target = this.graph.resolve(file, source);
      if (target.kind === 'ambiguous') return unknown();
      let candidate: Value;
      if (target.kind === 'local') candidate = this.exported(target.path, name, visited, depth + 1);
      else if (isElementFactory(source, name)) candidate = { kind: 'library', source, name };
      else continue;
      if (typeof candidate === 'object' && candidate?.kind === 'unknown') continue;
      if (match !== undefined && candidate !== match) return unknown();
      match = candidate;
    }

    return match === undefined ? unknown() : match;
  }

  load(file: string): Module | undefined {
    if (this.loaded.has(file)) return this.loaded.get(file);
    const program = this.graph.program(file);
    if (!program) return;
    const scope = new Scope(file);
    const module: Module = { program, scope, exports: new Map(), stars: [] };
    this.loaded.set(file, module);
    const local = (name: string) => module.exports.set(name, () => scope.get(name));
    const from = (source: string, name: string) => lazy(() => this.imported(file, source, name));
    for (const node of program.body) {
      switch (node.type) {
        case 'ImportDeclaration':
          if (node.importKind === 'type') break;
          for (const spec of node.specifiers) {
            if (spec.type === 'ImportSpecifier' && spec.importKind === 'type') continue;
            const name = spec.type === 'ImportNamespaceSpecifier' ? '' :
              spec.type === 'ImportDefaultSpecifier' ? 'default' : keyOf(spec.imported)!;
            scope.bind(spec.local.name, from(node.source.value, name));
          }
          break;
        case 'ExportDefaultDeclaration':
          local('default');
          break;
        case 'ExportAllDeclaration':
          if (node.exportKind !== 'type') module.stars.push(node.source.value);
          break;
        case 'ExportNamedDeclaration': {
          if (node.exportKind === 'type') break;
          const decl = node.declaration;
          if ((decl?.type === 'FunctionDeclaration' || decl?.type === 'ClassDeclaration') && decl.id) local(decl.id.name);
          if (decl?.type === 'VariableDeclaration') {
            for (const entry of decl.declarations) if (entry.id.type === 'Identifier') local(entry.id.name);
          }
          for (const spec of node.specifiers) {
            if (spec.type === 'ExportSpecifier' && spec.exportKind === 'type') continue;
            const name = spec.type === 'ExportSpecifier' ? keyOf(spec.local)! : '';
            module.exports.set(keyOf(spec.exported)!, node.source ? from(node.source.value, name) : () => scope.get(name));
          }
          break;
        }
        case 'ExpressionStatement':
          this.commonJS(node.expression, module);
          break;
      }
    }
    initializeModule(program.body, scope, this.evaluate);
    return module;
  }

  private commonJS(expr: t.Expression, module: Module) {
    if (expr.type !== 'AssignmentExpression' || expr.left.type !== 'MemberExpression') return;
    const { object, property } = expr.left;
    if (object.type !== 'Identifier') return;
    const key = keyOf(property);
    if (!key) return;
    const get = lazy(() => this.evaluate(expr.right, module.scope));
    if (object.name === 'exports') module.exports.set(key, get);
    if (object.name === 'module' && key === 'exports') module.exports.set('default', get);
  }
}
