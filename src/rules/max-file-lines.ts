import { createFilter } from '../config.js';
import type { FileRule } from './engine.js';

export function countLines(source: Buffer): number {
  let lines = 0;
  for (let i = 0; i < source.length; i++) {
    if (source[i] === 13) {
      lines++;
      if (source[i + 1] === 10) i++;
    } else if (source[i] === 10) {
      lines++;
    }
  }
  // A final terminator closes the last line without starting another one.
  const last = source.at(-1);
  if (last !== undefined && last !== 10 && last !== 13) lines++;
  return lines;
}

export function maxFileLines(max: number, level: FileRule['level'], exclude: string[]): FileRule {
  return {
    id: 'RK001',
    name: 'max-file-lines',
    level,
    summary: `exceeded the ${max}-line limit.`,
    guidance: 'Split the listed files and stage the changes again.',
    matches: createFilter(exclude),
    check({ source }) {
      const lines = countLines(source);
      return lines > max ? [`${lines} lines (+${lines - max})`] : [];
    },
  };
}
