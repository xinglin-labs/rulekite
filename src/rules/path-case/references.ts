import type { SourceFile } from '../engine.js';
import { createPathIndex } from './paths.js';
import { parseScript, type Program } from './scripts.js';

export interface Reference {
  kind: 'url' | 'import' | 'style';
  value: string;
  line: number;
  column: number;
}

export function decode(source: Buffer) {
  return new TextDecoder('utf-8', { fatal: true }).decode(source);
}

export function createPathContext(paths: () => Iterable<string>, parsed?: (path: string, program: Program) => void) {
  // Rules run consecutively for one file. Drop its syntax tree when moving to the next script.
  let cached: { file: SourceFile; program: Program } | undefined;
  return {
    index: createPathIndex(paths),
    script(file: SourceFile) {
      if (cached?.file !== file) {
        cached = { file, program: parseScript(file.path, decode(file.source)) };
        parsed?.(file.path, cached.program);
      }
      return cached.program;
    },
  };
}

export type PathContext = ReturnType<typeof createPathContext>;

export function readReferences(rule: string, path: string, read: () => Reference[]): Reference[] {
  try {
    return read();
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    const details = error as Error & {
      reason?: string;
      line?: number;
      column?: number;
      loc?: { line: number; column: number };
    };
    const line = details.loc?.line ?? details.line;
    const column = details.loc ? details.loc.column + 1 : details.column;
    const location = line ? ':' + line + ':' + column : '';
    const reason = details.reason ?? details.message.split('\n')[0]!.replace(/ \(\d+:\d+\)$/, '');
    throw new Error(
      rule + ' could not parse ' + JSON.stringify(path) + location + ': ' + reason +
      '\nFix the syntax or exclude the file in rules.' + rule + '.exclude.',
      { cause: error },
    );
  }
}
