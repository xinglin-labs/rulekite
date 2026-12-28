import {
  choose, is, list, symbolFor, truth, unknown, type Closure, type List, type Unknown, type Value,
} from './values.js';

type Invoke = (fn: Closure, args: Value[]) => Value;

function append(result: List, item: Value, guards: Unknown[]) {
  if (guards.length) (result.conditions ??= [])[result.items.length] = guards;
  result.items.push(item);
}

// Rows are render candidates. A conditional row keeps its guard, but it
// cannot make an independently appended element conditional.
export function mutateList(source: Value, method: string, args: Value[], budget = { remaining: 512 }): Value {
  if (--budget.remaining < 0) return unknown();
  if (is(source, 'choice')) {
    const update = (branch: Value) => mutateList(branch, method, args, budget);
    return choose(source.test, update(source.yes), update(source.no));
  }
  if (!is(source, 'list')) return source;
  const result = list([]);
  result.variableSize = source.variableSize;
  if (method === 'unshift') result.items.push(...args);
  for (const [index, item] of source.items.entries()) {
    if (method === 'shift' && index === 0 || method === 'pop' && index === source.items.length - 1) continue;
    append(result, item, source.conditions?.[index] ?? []);
  }
  if (method === 'push') result.items.push(...args);
  return result.items.length > 512 ? unknown() : result;
}

export function arrayCall(
  input: Value, method: string, args: Value[], invoke: Invoke, step: () => boolean,
): Value {
  if (!step()) return unknown();
  if (is(input, 'choice')) {
    return choose(input.test,
      arrayCall(input.yes, method, args, invoke, step),
      arrayCall(input.no, method, args, invoke, step));
  }
  if (method === 'slice' && is(input, 'list') && args.every(n => typeof n === 'number')) {
    if (!args.length) return { ...input, items: [...input.items] };
    if (input.variableSize) return unknown();
    return list(input.items.slice(...args as number[]));
  }
  const callback = args[0];
  if (!is(callback, 'function') || !['map', 'flatMap', 'filter'].includes(method)) return unknown();
  if (!is(input, 'list') && !is(input, 'unknown')) return unknown();
  const source = is(input, 'list') ? input : list([unknown()]);
  const variableSize = is(input, 'unknown') || source.variableSize || !source.items.length;
  const result = list([]);
  result.variableSize = variableSize;
  if (method === 'map') {
    result.symbolicLength = is(input, 'list') ? input.symbolicLength ??= unknown() : symbolFor(input, 'key:length');
  }
  // A mapping callback describes its returned structure even on an empty
  // collection. Never bring back an element removed before the mapping.
  const rows = source.items.length ? source.items : [unknown()];
  for (const [i, row] of rows.entries()) {
    if (!step()) return unknown();
    const guards = source.conditions?.[i] ?? [];
    const output = invoke(callback, [row, variableSize ? unknown() : i, input]);
    if (method === 'filter') {
      const keep = truth(output);
      if (keep === false) continue;
      if (keep !== true) result.variableSize = true;
      append(result, row, keep === true ? guards : [...guards, keep]);
    } else if (method === 'flatMap' && is(output, 'list')) {
      if (output.variableSize) result.variableSize = true;
      for (const [index, value] of output.items.entries()) {
        append(result, value, guards.concat(output.conditions?.[index] ?? []));
      }
    } else append(result, output, guards);
    if (result.items.length > 512) return unknown();
  }
  return result;
}
