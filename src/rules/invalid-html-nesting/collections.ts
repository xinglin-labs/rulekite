import {
  choose, is, list, symbolFor, truth, unknown, type Closure, type List, type Unknown, type Value,
} from './values.js';

type Invoke = (fn: Closure, args: Value[]) => Value;

function append(result: List, item: Value, guards: Unknown[]) {
  if (guards.length) (result.conditions ??= [])[result.items.length] = guards;
  result.items.push(item);
}

// Keep a row's conditions separate from its data. A later map may ignore the
// row entirely and return JSX, but only if the preceding filter kept that row.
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
    if (input.length) return unknown();
    return list(input.items.slice(...args as number[]));
  }
  const callback = args[0];
  if (!is(callback, 'function') || !['map', 'flatMap', 'filter'].includes(method)) return unknown();
  if (!is(input, 'list') && !is(input, 'unknown')) return unknown();
  const source = is(input, 'list') ? input : list([unknown()]);
  const length = is(input, 'list') ? input.length : symbolFor(input, 'key:length');
  const result = list([]);
  if (length) result.length = method === 'map' ? length : unknown();
  for (const [i, row] of source.items.entries()) {
    if (!step()) return unknown();
    const guards = source.conditions?.[i] ?? [];
    const output = invoke(callback, [row, length ? unknown() : i, input]);
    if (method === 'filter') {
      const keep = truth(output);
      if (keep === false) continue;
      if (keep !== true) result.length ??= unknown();
      append(result, row, keep === true ? guards : [...guards, keep]);
    } else if (method === 'flatMap' && is(output, 'list')) {
      if (output.length) result.length ??= unknown();
      for (const [index, value] of output.items.entries()) {
        append(result, value, guards.concat(output.conditions?.[index] ?? []));
      }
    } else append(result, output, guards);
    if (result.items.length > 512) return unknown();
  }
  return result.items.length ? result : list([]);
}
