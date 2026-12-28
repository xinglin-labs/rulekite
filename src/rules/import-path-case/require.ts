import type * as t from '@babel/types';

type Kind = 'loader' | 'module' | 'factory' | 'local';
type Binding = Kind | (() => Kind);

function nodeModule(name: string) {
  return name === 'node:module' || name === 'module';
}

function factoryKey(key: t.Node) {
  return (key.type === 'Identifier' && key.name === 'createRequire') ||
    (key.type === 'StringLiteral' && key.value === 'createRequire');
}

// Collect bindings in the syntax walk. Resolve loaders only after later
// declarations and hoisted variables have had a chance to shadow outer names.
export class RequireScope {
  private bindings?: Map<string, Binding>;
  private readonly varScope: RequireScope;

  constructor(private readonly parent?: RequireScope, private readonly kind: 'parameters' | 'body' | 'block' = 'block') {
    this.varScope = !parent || kind === 'body' ? this : parent.varScope;
  }

  private lookup(name: string): Kind {
    const entry = this.bindings?.get(name);
    if (!entry) return this.parent?.lookup(name) ?? (name === 'require' ? 'loader' : 'local');
    if (typeof entry === 'string') return entry;
    // A self-referential initializer is not evidence of a Node loader.
    this.bindings!.set(name, 'local');
    const value = entry();
    this.bindings!.set(name, value);
    return value;
  }

  isLoader(): boolean {
    return this.lookup('require') === 'loader';
  }

  private origin(node: t.Node): Kind {
    if (node.type === 'Identifier') return this.lookup(node.name);
    if (node.type === 'MemberExpression' && !node.computed && factoryKey(node.property) &&
        this.origin(node.object) === 'module') return 'factory';
    if (node.type === 'CallExpression') {
      const arg = node.arguments[0];
      if (node.callee.type === 'Identifier' && node.callee.name === 'require' && node.arguments.length === 1) {
        const name = arg?.type === 'StringLiteral' ? arg.value :
          arg?.type === 'TemplateLiteral' && !arg.expressions.length ? arg.quasis[0]?.value.cooked : undefined;
        if (name && nodeModule(name) && this.isLoader()) return 'module';
      }
      if (this.origin(node.callee) === 'factory') return 'loader';
    }
    return 'local';
  }

  private bind(pattern: t.Node | null | undefined, binding: Binding = 'local'): void {
    switch (pattern?.type) {
      case 'Identifier':
        (this.bindings ??= new Map()).set(pattern.name, binding);
        break;
      case 'RestElement': this.bind(pattern.argument); break;
      case 'AssignmentPattern': this.bind(pattern.left, binding); break;
      case 'TSParameterProperty': this.bind(pattern.parameter); break;
      case 'ArrayPattern':
        for (const item of pattern.elements) this.bind(item);
        break;
      case 'ObjectPattern':
        for (const item of pattern.properties) {
          if (item.type === 'RestElement') this.bind(item.argument);
          else if (typeof binding === 'function' && !item.computed && factoryKey(item.key)) {
            this.bind(item.value, () => binding() === 'module' ? 'factory' : 'local');
          } else this.bind(item.value);
        }
        break;
    }
  }

  enter(node: t.Node): RequireScope {
    switch (node.type) {
      case 'ImportDeclaration':
        if (node.importKind === 'type') break;
        for (const spec of node.specifiers) {
          if (spec.type === 'ImportSpecifier' && spec.importKind === 'type') continue;
          const kind = spec.type !== 'ImportSpecifier' ? 'module' : factoryKey(spec.imported) ? 'factory' : 'local';
          this.bind(spec.local, nodeModule(node.source.value) ? kind : 'local');
        }
        break;
      case 'TSImportEqualsDeclaration':
        if (node.importKind !== 'type') this.bind(node.id);
        break;
      case 'VariableDeclaration':
        if (node.declare) break;
        for (const { id, init } of node.declarations) {
          const owner = node.kind === 'var' ? this.varScope : this;
          const candidate = init?.type === 'CallExpression' || init?.type === 'MemberExpression';
          owner.bind(id, candidate ? () => this.origin(init) : 'local');
        }
        break;
      case 'ClassDeclaration':
        if (!node.declare) this.bind(node.id);
        break;
      case 'ClassExpression': {
        const scope = new RequireScope(this);
        scope.bind(node.id);
        return scope;
      }
      case 'FunctionDeclaration':
      case 'FunctionExpression':
      case 'ArrowFunctionExpression':
      case 'ClassMethod':
      case 'ClassPrivateMethod':
      case 'ObjectMethod': {
        if (node.type === 'FunctionDeclaration') this.bind(node.id);
        const scope = new RequireScope(this, 'parameters');
        if (node.type === 'FunctionExpression') scope.bind(node.id);
        for (const param of node.params) scope.bind(param);
        return scope;
      }
      case 'CatchClause': {
        const scope = new RequireScope(this);
        scope.bind(node.param);
        return scope;
      }
      case 'StaticBlock':
      case 'TSModuleBlock':
        return new RequireScope(this, 'body');
      case 'BlockStatement':
        // Body var declarations are invisible to parameter default expressions.
        return new RequireScope(this, this.kind === 'parameters' ? 'body' : 'block');
      case 'SwitchStatement':
      case 'ForInStatement':
      case 'ForOfStatement':
      case 'ForStatement':
        return new RequireScope(this);
    }
    return this;
  }
}
