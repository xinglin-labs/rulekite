import type * as t from '@babel/types';

// Values describe syntax, never objects or executable functions from the consumer.
export type Scalar = string | number | boolean | null | undefined;
export interface Unknown {
  kind: 'unknown';
  inverse?: Unknown;
  fields?: Map<string, Unknown>;
  comparison?: { binding: Unknown; literal: Scalar };
  logical?: { test: Unknown; yes: Unknown | boolean; no: Unknown | boolean };
}
export interface Choice { kind: 'choice'; test: Unknown; yes: Value; no: Value; truth?: boolean | Unknown }
export interface Props { kind: 'object'; fields: Map<string, Value>; spread: boolean }
export interface List {
  kind: 'list';
  items: Value[];
  // A callback over an unknown collection describes possible rows, not a count.
  symbolicLength?: Unknown;
  variableSize?: boolean;
  conditions?: Unknown[][];
}
export interface Library { kind: 'library'; source: string; name: string }
export interface Namespace { kind: 'namespace'; file: string }
export interface Closure {
  kind: 'function';
  node: t.Function;
  scope: Scope;
}
export interface Site { path: string; line: number; column: number }
export interface Element { kind: 'element'; tag: Value; props: Props; site: Site }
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

export function equality(binding: Unknown, literal: Scalar) {
  const test = symbolFor(binding, 'equals:' + typeof literal + ':' + String(literal));
  test.comparison = { binding, literal };
  return test;
}

// A binding cannot have two distinct literal values on the same path.
export function knownBranch(branches: ReadonlyMap<Unknown, boolean>, test: Unknown): boolean | undefined {
  const known = branches.get(test);
  if (known !== undefined || !branches.size) return known;
  const expected = test.comparison;
  if (expected) {
    const positive = branches.get(expected.binding);
    if (positive !== undefined && positive !== Boolean(expected.literal)) return false;
  }
  if (!expected && !test.fields) return;
  for (const [other, matches] of branches) {
    if (!matches || !other.comparison) continue;
    const { binding, literal } = other.comparison;
    if (binding === test) return Boolean(literal);
    if (binding === expected?.binding) return literal === expected.literal;
  }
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
    const yes = value.yes === value.test ? true : truth(value.yes);
    const no = value.no === value.test ? false : truth(value.no);
    if (yes === no) value.truth = yes;
    else if (yes === true && no === false) value.truth = value.test;
    else if (yes === false && no === true) value.truth = inverse(value.test);
    else {
      value.truth = unknown();
      // For AND/OR, only one path needs the next condition. Keep the
      // short-circuit path instead of inventing an unrelated boolean.
      if (typeof yes === 'boolean' || typeof no === 'boolean') {
        value.truth.logical = { test: value.test, yes, no };
      }
    }
    return value.truth;
  }
  return Boolean(value);
}

export function choose(test: boolean | Unknown, yes: Value, no: Value): Value {
  if (typeof test === 'boolean') return test ? yes : no;
  if (test.inverse) return choose(test.inverse, no, yes);
  if (test.logical && yes !== no) {
    const branch = test.logical;
    return choose(branch.test, choose(branch.yes, yes, no), choose(branch.no, yes, no));
  }
  return yes === no ? yes : { kind: 'choice', test, yes, no };
}

export function list(items: Value[]): List {
  return { kind: 'list', items };
}

export function guardedItem(source: List, index: number, value: Value): Value {
  const conditions = source.conditions?.[index];
  if (conditions) for (const test of conditions) value = choose(test, value, null);
  return value;
}

export type Read = (() => Value) & { predicate?: Unknown };
export class Scope {
  private captured?: Scope;
  private aliases?: Set<string>;
  writes?: Set<string>;

  constructor(
    readonly path: string, readonly parent?: Scope,
    readonly structural: boolean = parent?.structural ?? true,
    private names = new Map<string, Read>(), readonly live: Scope = this,
  ) {}

  // Initializers may be evaluated lazily, but they read their declaration's
  // bindings. Share the table until a write. Closures still observe live names.
  capture() {
    return this.captured ??= new Scope(this.path, this.parent, this.structural, this.names, this.live);
  }

  assign(name: string, value: Value) {
    if (this.captured) {
      this.names = new Map(this.names);
      this.captured = undefined;
    }
    if (!this.names.has(name)) (this.writes ??= new Set()).add(name);
    this.set(name, value);
  }

  trackAlias(name: string, source: string) {
    (this.aliases ??= new Set()).add(name).add(source);
  }

  // Keep writes local to this branch. Only force potential direct aliases,
  // and verify identity since either name may have been rebound.
  replaceList(name: string, previous: List | Choice, next: Value) {
    const names = new Set([name]);
    for (let scope: Scope | undefined = this; scope; scope = scope.parent) {
      if (scope.aliases) for (const key of scope.aliases) {
        const candidate = this.get(key);
        // The two names can have separate choice wrappers after an if.
        if (candidate === previous || (is(previous, 'choice') && is(candidate, 'choice') &&
            previous.test === candidate.test && previous.yes === candidate.yes && previous.no === candidate.no)) {
          names.add(key);
        }
      }
    }
    for (const key of names) this.assign(key, next);
  }

  child(structural = this.structural) {
    return new Scope(this.path, this, structural);
  }

  bind(name: string, get: Read) {
    this.names.set(name, get);
  }

  set(name: string, value: Value) {
    this.bind(name, () => value);
  }

  get(name: string, predicate = false): Value {
    const local = this.names.get(name);
    if (local) {
      const value = local();
      // Associate repeated boolean guards with this binding, including
      // its negation, without changing the concrete value passed as a prop.
      if (predicate && typeof value === 'boolean') return local.predicate ??= unknown();
      return value;
    }
    if (this.parent) return this.parent.get(name, predicate);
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
  for (const name in node) {
    if (name === 'loc' || name === 'extra' || name.endsWith('Comments')) continue;
    const value: unknown = node[name as keyof typeof node];
    if (Array.isArray(value)) {
      for (const item of value) if (item && typeof item.type === 'string') fn(item);
    } else if (value && typeof value === 'object' && 'type' in value) {
      fn(value as t.Node);
    }
  }
}
