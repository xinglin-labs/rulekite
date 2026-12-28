import type * as t from '@babel/types';

function bindsRequire(pattern: t.Node | null | undefined): boolean {
  switch (pattern?.type) {
    case 'Identifier': return pattern.name === 'require';
    case 'RestElement': return bindsRequire(pattern.argument);
    case 'AssignmentPattern': return bindsRequire(pattern.left);
    case 'TSParameterProperty': return bindsRequire(pattern.parameter);
    case 'ObjectPattern':
      return pattern.properties.some(p => bindsRequire(p.type === 'RestElement' ? p.argument : p.value));
    case 'ArrayPattern': return pattern.elements.some(bindsRequire);
    default: return false;
  }
}

// A locally created Node require is still a module loader.
function createsLoader(init: t.Expression | null | undefined, program: t.Program) {
  if (init?.type !== 'CallExpression') return false;
  const fn = init.callee;
  return program.body.some(stmt => {
    if (stmt.type !== 'ImportDeclaration' || stmt.importKind === 'type' ||
        !['module', 'node:module'].includes(stmt.source.value)) return false;
    return stmt.specifiers.some(spec => {
      if (spec.type === 'ImportSpecifier') {
        return spec.importKind !== 'type' && spec.imported.type === 'Identifier' &&
          spec.imported.name === 'createRequire' && fn.type === 'Identifier' && fn.name === spec.local.name;
      }
      return fn.type === 'MemberExpression' && !fn.computed && fn.property.type === 'Identifier' &&
        fn.property.name === 'createRequire' && fn.object.type === 'Identifier' && fn.object.name === spec.local.name;
    });
  });
}

// Observe declarations during the existing syntax walk. Look up calls only
// after every binding is known, including later declarations and hoisted var.
export class RequireScope {
  private loader?: boolean;
  private readonly varScope: RequireScope;

  constructor(private readonly parent?: RequireScope, functionScope = false) {
    this.varScope = !parent || functionScope ? this : parent.varScope;
  }

  isLoader(): boolean {
    return this.loader ?? this.parent?.isLoader() ?? true;
  }

  enter(node: t.Node, program: t.Program): RequireScope {
    switch (node.type) {
      case 'ImportDeclaration':
        if (node.importKind !== 'type' && node.specifiers.some(spec =>
          (spec.type !== 'ImportSpecifier' || spec.importKind !== 'type') && bindsRequire(spec.local),
        )) this.loader = false;
        break;
      case 'TSImportEqualsDeclaration':
        if (node.importKind !== 'type' && bindsRequire(node.id)) this.loader = false;
        break;
      case 'VariableDeclaration':
        if (node.declare) break;
        for (const { id, init } of node.declarations) {
          if (!bindsRequire(id)) continue;
          const owner = node.kind === 'var' ? this.varScope : this;
          owner.loader = id.type === 'Identifier' && createsLoader(init, program);
        }
        break;
      case 'ClassDeclaration':
        if (!node.declare && bindsRequire(node.id)) this.loader = false;
        break;
      case 'ClassExpression': {
        const scope = new RequireScope(this);
        if (bindsRequire(node.id)) scope.loader = false;
        return scope;
      }
      case 'FunctionDeclaration':
      case 'FunctionExpression':
      case 'ArrowFunctionExpression':
      case 'ClassMethod':
      case 'ClassPrivateMethod':
      case 'ObjectMethod': {
        if (node.type === 'FunctionDeclaration' && bindsRequire(node.id)) this.loader = false;
        const scope = new RequireScope(this, true);
        if ((node.type === 'FunctionExpression' && bindsRequire(node.id)) ||
            node.params.some(bindsRequire)) scope.loader = false;
        return scope;
      }
      case 'CatchClause': {
        const scope = new RequireScope(this);
        if (bindsRequire(node.param)) scope.loader = false;
        return scope;
      }
      case 'StaticBlock':
      case 'TSModuleBlock':
        return new RequireScope(this, true);
      case 'BlockStatement':
      case 'SwitchStatement':
      case 'ForInStatement':
      case 'ForOfStatement':
      case 'ForStatement':
        return new RequireScope(this);
    }
    return this;
  }
}
