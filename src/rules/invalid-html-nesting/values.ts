import type * as t from '@babel/types';

// Values describe syntax, never objects or executable functions from the consumer.
export type Scalar = string | number | boolean | null | undefined;
export interface Unknown { kind: 'unknown'; inverse?: Unknown; fields?: Map<string, Unknown> }
export interface Choice { kind: 'choice'; test: Unknown; yes: Value; no: Value; truth?: boolean | Unknown }
export interface Props { kind: 'object'; fields: Map<string, Value>; spread: boolean }
export interface List { kind: 'list'; items: Value[] }
export interface Library { kind: 'library'; source: string; name: string }
export interface Namespace { kind: 'namespace'; file: string }
export interface Closure {
  kind: 'function';
  node: t.Function;
  scope: Scope;
}
export interface Site { path: string; line: number; column: number }
export interface Element { dynamic?: boolean; kind: 'element'; tag: Value; props: Props; site: Site }
export type Value = Scalar | Unknown | Choice | Props | List | Library | Namespace | Closure | Element;

export function is<K extends Exclude<Value, Scalar>['kind']>(
  value: Value, kind: K,
): value is Extract<Value, { kind: K }> {
  return value !== null && typeof value === 'object' && value.kind === kind;
}

export function unknown(): Unknown {
  return { kind: 'unknown' };
}

// Repeated reads of one unknown binding must select the same branch.
export function symbolFor(base: Unknown, name: string) {
  const fields = base.fields ??= new Map();
  if (!fields.has(name)) fields.set(name, unknown());
  return fields.get(name)!;
}

export function inverse(test: Unknown): Unknown {
  return test.inverse ?? { kind: 'unknown', inverse: test };
}

export function site(path: string, node: t.Node): Site {
  return { path, line: node.loc?.start.line ?? 1, column: (node.loc?.start.column ?? 0) + 1 };
}

export function props(spread = false): Props {
  return { kind: 'object', fields: new Map(), spread };
}

export function field(obj: Props, key: string): Value {
  if (obj.fields.has(key)) return obj.fields.get(key);
  return obj.spread ? unknown() : undefined;
}

export function merge(obj: Props, input: Value) {
  if (input == null) return;
  // A later spread may replace an earlier explicit value, but never the reverse.
  if (!is(input, 'object') || input.spread) {
    obj.fields.clear();
    obj.spread = true;
  }
  if (is(input, 'object')) for (const [key, value] of input.fields) obj.fields.set(key, value);
}

export function truth(value: Value): boolean | Unknown {
  if (is(value, 'unknown')) return value;
  if (is(value, 'choice')) {
    if (value.truth !== undefined) return value.truth;
    const yes = truth(value.yes);
    const no = truth(value.no);
    value.truth = yes === no ? yes : yes === true && no === false ? value.test :
      yes === false && no === true ? inverse(value.test) : unknown();
    return value.truth;
  }
  return Boolean(value);
}

export function choose(test: boolean | Unknown, yes: Value, no: Value): Value {
  if (typeof test === 'boolean') return test ? yes : no;
  if (test.inverse) return choose(test.inverse, no, yes);
  return yes === no ? yes : { kind: 'choice', test, yes, no };
}

export function list(items: Value[]): List {
  return { kind: 'list', items };
}

export type Read = () => Value;
export class Scope {
  private readonly names = new Map<string, Read>();
  constructor(readonly path: string, readonly parent?: Scope) {}

  child() {
    return new Scope(this.path, this);
  }

  bind(name: string, get: Read) {
    this.names.set(name, get);
  }

  set(name: string, value: Value) {
    this.bind(name, () => value);
  }

  get(name: string): Value {
    const local = this.names.get(name);
    if (local) return local();
    if (this.parent) return this.parent.get(name);
    if (name === 'undefined') return undefined;
    if (name === 'React') return { kind: 'library', source: 'react', name: '' };
    const result = unknown();
    this.set(name, result);
    return result;
  }
}

// Bindings are local to one analysis. Break definition cycles and defer unused imports.
export function lazy(get: Read): Read {
  let current: Value = unknown();
  let pending = true;
  return () => {
    if (pending) {
      pending = false;
      current = get();
    }
    return current;
  };
}

export function keyOf(node: t.Node | null | undefined): string | undefined {
  switch (node?.type) {
    case 'Identifier':
    case 'JSXIdentifier': return node.name;
    case 'StringLiteral':
    case 'NumericLiteral': return String(node.value);
  }
}

export function eachChild(node: t.Node, fn: (child: t.Node) => void) {
  for (const [name, value] of Object.entries(node)) {
    if (name === 'loc' || name === 'extra' || name.endsWith('Comments')) continue;
    if (Array.isArray(value)) {
      for (const item of value) if (item && typeof item.type === 'string') fn(item);
    } else if (value && typeof value === 'object' && 'type' in value) {
      fn(value as t.Node);
    }
  }
}
