import { createRequire } from 'node:module';
import type { Reference } from '../path-case/references.js';

const require = createRequire(import.meta.url);

export function styleReferences(path: string, source: string): Reference[] {
  const scss = /\.scss$/i.test(path);
  const syntax: typeof import('postcss-scss') = scss ? require('postcss-scss') : require('postcss');
  const parseValue: typeof import('postcss-value-parser') = require('postcss-value-parser');
  // The staged stylesheet is the only input. Never load source maps from disk.
  const root = syntax.parse(source, { map: false });
  const references: Reference[] = [];

  root.walk(node => {
    if (node.type !== 'decl' && node.type !== 'atrule') return;
    const text = node.type === 'decl'
      ? node.raws.value?.raw ?? node.value
      : node.raws.params?.raw ?? node.params;
    if (!/url\(/i.test(text)) return;
    const prefix = node.type === 'decl'
      ? node.prop.length + (node.raws.between?.length ?? 1)
      : 1 + node.name.length + (node.raws.afterName?.length ?? 0);
    let { line, column } = node.positionInside(prefix);
    let cursor = 0;

    parseValue(text).walk(fn => {
      if (fn.type !== 'function' || fn.value.toLowerCase() !== 'url') return;
      if (fn.unclosed) throw node.error('Unclosed url()', { index: prefix + fn.sourceIndex });
      const first = fn.nodes[0];
      if (!first) return false;
      const quoted = first.type === 'string';
      if (quoted && fn.nodes.length !== 1) return false;
      // Uppercase URL() may tokenize unquoted paths into several parts.
      const start = first.sourceIndex + (quoted ? 1 : 0);
      const value = quoted ? first.value : text.slice(start, fn.sourceEndIndex - 1 - fn.after.length);
      if (!value || value.includes('\\') || value.includes('#{')) return false;
      if (!quoted && (/[\s()'"]/.test(value) || (scss && value.includes('$')))) return false;

      // SCSS converts inline comments to block comments. Track positions in
      // the parsed value so the next line's columns remain accurate.
      while (cursor < start) {
        if (text[cursor++] === '\n') {
          line++;
          column = 1;
        } else column++;
      }
      references.push({ kind: 'style', value, line, column });
      return false;
    });
  });
  return references;
}
