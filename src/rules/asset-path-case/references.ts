import { scriptReferences } from './scripts.js';
import { styleReferences } from './styles.js';

export interface Reference {
  kind: 'url' | 'import' | 'style';
  value: string;
  line: number;
  column: number;
}

export function references(path: string, source: Buffer): Reference[] {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(source);
    return /\.s?css$/i.test(path) ? styleReferences(path, text) : scriptReferences(path, text);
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
      'RK002 (asset-path-case) could not parse ' + JSON.stringify(path) + location + ': ' + reason +
      '\nFix the syntax or exclude the file in rules.asset-path-case.exclude.',
      { cause: error },
    );
  }
}
