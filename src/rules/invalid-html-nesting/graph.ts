import { isLiteral, isNode, parseScript, reference, type Program } from '../path-case/scripts.js';
import { createResolver } from './graph/resolve.js';
import { hasFixedExports } from './modules.js';
import { isScript } from './graph/settings.js';

function valueImports(program: Program, text: string) {
  const values = new Set<string>();
  for (const node of program.body) {
    switch (node.type) {
      case 'ImportDeclaration':
        if (node.importKind !== 'type' && (!node.specifiers.length || node.specifiers.some(
          s => s.type !== 'ImportSpecifier' || s.importKind !== 'type',
        ))) values.add(node.source.value);
        break;
      case 'ExportNamedDeclaration':
        if (node.source && node.exportKind !== 'type' && node.specifiers.some(
          s => s.type !== 'ExportSpecifier' || s.exportKind !== 'type',
        )) values.add(node.source.value);
        break;
      case 'ExportAllDeclaration':
        if (node.exportKind !== 'type') values.add(node.source.value);
        break;
      case 'TSImportEqualsDeclaration':
        if (node.importKind !== 'type' && node.moduleReference.type === 'TSExternalModuleReference') {
          values.add(node.moduleReference.expression.value);
        }
    }
  }

  function addLoad(node: unknown) {
    if (!isNode(node) || !isLiteral(node)) return;
    const ref = reference(node, 'import');
    if (ref) values.add(ref.value);
  }

  function visit(node: unknown): void {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!isNode(node) || node.type === 'TSImportType') return;
    if (node.type === 'ImportExpression') addLoad(node.source);
    if (node.type === 'CallExpression' && isNode(node.callee) && node.callee.type === 'Identifier' &&
        node.callee.name === 'require' && Array.isArray(node.arguments) && node.arguments.length === 1) {
      addLoad(node.arguments[0]);
    }
    for (const key in node) if (key !== 'loc' && key !== 'extra') visit(node[key]);
  }

  if (/\b(?:import|require)\s*[()\/]/.test(text)) visit(program);
  return [...values];
}

// Only skip parsing when no candidate could point at a changed module. Comments,
// types and strings can add candidates, but the AST must confirm every edge.
function possibleImports(text: string): string[] | undefined {
  // Parentheses may wrap the loader itself or its argument. Let the AST
  // handle these forms even if there are other, unrelated imports.
  if (/\b(?:import|require)\s*(?:\)|\(\s*\()/.test(text)) return;
  const result = [];
  // A static "from" must be followed by a string. In particular,
  // Array.from(...) is not a reason to parse an unrelated module.
  for (const match of text.matchAll(/\b(?:from\s*|(?:import|require)\s*(?:\(\s*)?)(['"`/])/g)) {
    const quote = match[1]!;
    if (quote === '/') return; // Interleaved comments.
    const start = match.index + match[0].length;
    const end = text.indexOf(quote, start);
    if (end < 0) return;
    const path = text.slice(start, end);
    if (path.includes('\\') || path.includes('\r')) return;
    result.push(path);
  }
  return result;
}

function containsJSX(node: unknown): boolean {
  if (Array.isArray(node)) return node.some(containsJSX);
  if (!isNode(node)) return false;
  if (node.type === 'JSXElement' || node.type === 'JSXFragment') return true;
  for (const key in node) if (key !== 'loc' && key !== 'extra' && containsJSX(node[key])) return true;
  return false;
}

type Parse = (path: string, source: string) => Program | undefined;
type ReverseEdges = Map<string, Set<string>>;
type ModuleTarget = { kind: 'local'; path: string } | { kind: 'ambiguous' } | { kind: 'unresolved' };

function couldExportFactory(text: string): boolean {
  // Calling React.createElement or document.createElement does not export
  // the factory itself. Avoid promoting every consumer of such components.
  return /['"]react\/jsx(?:-dev)?-runtime['"]/.test(text) ||
    (/['"]react['"]/.test(text) && /\bcreateElement\b(?!\s*\()|\bexport\s*(?:\*|\{[^}]*\bdefault\b)/.test(text));
}

function exportsBinding(program: Program | undefined): boolean {
  return !!program?.body.some(node => {
    switch (node.type) {
      case 'ExportAllDeclaration': return node.exportKind !== 'type';
      case 'ExportNamedDeclaration':
        if (node.exportKind === 'type') return false;
        if (node.source) return /^react(?:\/jsx(?:-dev)?-runtime)?$/.test(node.source.value);
        return !!node.specifiers.length || node.declaration?.type === 'VariableDeclaration';
      case 'ExportDefaultDeclaration':
        return node.declaration.type !== 'FunctionDeclaration' && node.declaration.type !== 'ClassDeclaration';
      case 'ExpressionStatement': return node.expression.type === 'AssignmentExpression';
      default: return false;
    }
  });
}

export class ModuleGraph {
  private readonly resolver;
  private readonly programs = new Map<string, Program | undefined>();
  private readonly visited = new Set<string>();
  private readonly shared = new Map<string, Program | undefined>();
  private readonly importsByPath = new Map<string, readonly string[]>();
  private readonly candidatesByPath = new Map<string, readonly string[]>();
  private reverse?: ReverseEdges;
  private factoryConsumers?: Set<string>;

  constructor(private readonly files: ReadonlyMap<string, string>, private readonly parse: Parse = parseScript) {
    this.resolver = createResolver(files);
  }

  isWeb(path: string): boolean {
    return this.resolver.isWeb(path, () => containsJSX(this.read(path)), () => this.mayUseFactory(path));
  }

  // A file may call h(...) without JSX or any direct reference to React.
  // Follow possible re-exports using the lightweight import graph. The
  // interpreter still has to prove the actual binding before reporting.
  mayUseFactory(path: string): boolean {
    const text = this.files.get(path);
    if (!text || !text.includes('(')) return false;
    if (/react\/jsx(?:-dev)?-runtime|\bReact\.createElement\b/.test(text) ||
        /\bcreateElement\b/.test(text) && /['"]react['"]/.test(text)) return true;
    if (!/\b(?:import|require)\b/.test(text)) return false;
    if (!this.factoryConsumers) {
      const consumers = new Set<string>();
      for (const [file, source] of this.files) {
        if (isScript(file) && couldExportFactory(source) && /\bexports?\b/.test(source) &&
            exportsBinding(this.read(file))) consumers.add(file);
      }
      for (const file of consumers) {
        if (!/\bexports?\b/.test(this.files.get(file)!)) continue;
        const edges = this.reverse ??= this.reverseEdges();
        for (const importer of edges.get(file) ?? []) consumers.add(importer);
      }
      this.factoryConsumers = consumers;
    }
    return this.factoryConsumers.has(path);
  }

  resolve(from: string, specifier: string): ModuleTarget {
    const targets = this.resolver.candidates(from, specifier);
    if (!targets.length) return { kind: 'unresolved' };
    if (targets.length > 1) return { kind: 'ambiguous' };
    return { kind: 'local', path: targets[0]! };
  }

  program(path: string): Program | undefined {
    const repeated = this.visited.has(path);
    this.visited.add(path);
    return this.read(path, repeated);
  }

  private read(path: string, repeated = false): Program | undefined {
    if (this.shared.has(path)) {
      const hit = this.shared.get(path);
      this.shared.delete(path);
      this.shared.set(path, hit);
      return hit;
    }
    if (this.programs.has(path)) return this.programs.get(path);
    const text = this.files.get(path);
    if (text === undefined || !isScript(path)) return;
    let program;
    try {
      program = this.parse(path, text);
    } catch (error) {
      // Unsupported syntax in an unrelated file is not evidence of invalid nesting.
      if (!(error instanceof SyntaxError)) throw error;
    }
    // Keep a small window for scans and one-off pages. A module requested again
    // after eviction is shared across renders. Bound this working set
    // separately so large projects cannot keep every syntax tree alive.
    if (repeated) {
      if (this.shared.size >= 512) this.shared.delete(this.shared.keys().next().value!);
      this.shared.set(path, program);
      return program;
    }
    if (this.programs.size >= 64) this.programs.delete(this.programs.keys().next().value!);
    this.programs.set(path, program);
    return program;
  }

  imports(path: string): readonly string[] {
    const known = this.importsByPath.get(path);
    if (known) return known;
    const program = this.read(path);
    const imports = program ? valueImports(program, this.files.get(path)!) : [];
    this.importsByPath.set(path, imports);
    return imports;
  }

  private candidates(path: string, text: string): readonly string[] {
    const known = this.importsByPath.get(path) ?? this.candidatesByPath.get(path);
    if (known) return known;
    const imports = possibleImports(text) ?? this.imports(path);
    this.candidatesByPath.set(path, imports);
    return imports;
  }

  private reverseEdges(): ReverseEdges {
    const edges: ReverseEdges = new Map();
    for (const [file, text] of this.files) {
      if (!isScript(file)) continue;
      for (const specifier of this.candidates(file, text)) {
        for (const target of this.resolver.candidates(file, specifier)) {
          if (!edges.has(target)) edges.set(target, new Set());
          edges.get(target)!.add(file);
        }
      }
    }
    return edges;
  }

  // Yield each confirmed caller while its parsed import list and AST are still hot.
  *callers(changed: Iterable<string>) {
    const seen = new Set(changed);
    if (!seen.size) return;
    const edges = this.reverse ??= this.reverseEdges();
    yield* seen;
    for (const target of seen) {
      for (const file of edges.get(target) ?? []) {
        if (!seen.has(file) && this.imports(file).some(s => this.resolver.candidates(file, s).includes(target))) {
          seen.add(file);
          yield file;
        }
      }
    }
  }

  // Overestimate which callers can see a different value through an import.
  // Always include the changed modules themselves and every alternate route.
  // The full caller walk still verifies edges, including those past a fixed
  // export. Only unchanged callers with no possible difference avoid rendering.
  possibleChanges(changed: ReadonlySet<string>, previous: ModuleGraph) {
    const paths = new Set(changed);
    if (!paths.size) return paths;
    const edges = this.reverse ??= this.reverseEdges();
    for (const file of paths) {
      const callers = edges.get(file);
      if (!callers) continue;
      const text = this.files.get(file);
      if (text && text === previous.files.get(file) && /\bclass\b/.test(text) && !this.isWeb(file) &&
          !previous.isWeb(file) && hasFixedExports(this.read(file))) continue;
      for (const caller of callers) paths.add(caller);
    }
    return paths;
  }

  // An unchanged import can acquire, lose or change its target. Compare the
  // actual candidates on both sides, including changes to path aliases or exports.
  retargeted(previous: ModuleGraph): Set<string> {
    const affected = new Set<string>();
    if (this.files.size === previous.files.size && [...this.files].every(([path, text]) =>
      previous.files.has(path) && (isScript(path) || previous.files.get(path) === text))) return affected;
    for (const [file, text] of this.files) {
      if (!isScript(file) || !previous.files.has(file)) continue;
      if (this.isWeb(file) !== previous.isWeb(file)) {
        affected.add(file);
        continue;
      }
      for (const specifier of this.candidates(file, text)) {
        const before = previous.resolver.candidates(file, specifier);
        const after = this.resolver.candidates(file, specifier);
        if (before.length === after.length && before.every(target => after.includes(target))) continue;
        if (this.imports(file).includes(specifier)) {
          affected.add(file);
          break;
        }
      }
    }
    return affected;
  }
}

export function createGraph(files: ReadonlyMap<string, string>, parse: Parse = parseScript): ModuleGraph {
  return new ModuleGraph(files, parse);
}
