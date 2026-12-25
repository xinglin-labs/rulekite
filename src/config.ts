import { getNodeValue, parseTree, printParseErrorCode, type Node, type ParseError } from 'jsonc-parser';
import picomatch from 'picomatch';

const sourceFile = /\.(?:tsx?|jsx?|s?css)$/i;
const defaultExcludes = [
  '**/{generated,__generated__,vendor,vendored,third_party,third-party}/**',
  '**/{migration,migrations,__snapshots__,node_modules,.next,dist,coverage}/**',
  '**/*.{generated,gen,snap}.*',
];

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function assertNoLegacyConfig(manifest: string, file = 'package.json'): void {
  let pkg: unknown;
  try {
    pkg = JSON.parse(manifest);
  } catch {
    throw new Error('Invalid JSON in ' + file + '.');
  }
  if (!isObject(pkg)) throw new Error('Expected an object in ' + file + '.');
  if (Object.hasOwn(pkg, 'rulekite')) {
    throw new Error('Move the top-level rulekite settings from package.json to rulekite.jsonc manually, then remove the old field.');
  }
}

function invalid(message: string): never {
  throw new Error('Invalid rulekite.jsonc: ' + message);
}

function rejectDuplicateKeys(node: Node): void {
  if (node.type !== 'object') return;
  const keys = new Set<string>();
  for (const property of node.children ?? []) {
    const [key, value] = property.children!;
    const name: string = key!.value;
    if (keys.has(name)) invalid('duplicate property ' + JSON.stringify(name) + '.');
    keys.add(name);
    rejectDuplicateKeys(value!);
  }
}

function parseConfig(text: string): unknown {
  const errors: ParseError[] = [];
  const source = text.replace(/^\uFEFF/, '');
  const root = parseTree(source, errors, { allowTrailingComma: true });
  const error = errors[0];
  if (error) {
    const line = source.slice(0, error.offset).split(/\r\n?|\n/).length;
    invalid(printParseErrorCode(error.error) + ' on line ' + line + '.');
  }
  if (!root) invalid('expected an object.');
  rejectDuplicateKeys(root);
  return getNodeValue(root);
}

function section(value: unknown, path: string, keys: string[]): Record<string, unknown> {
  if (value === undefined) return {};
  if (!isObject(value)) invalid((path || 'root') + ' must be an object.');
  const unknown = Object.keys(value).find(key => !keys.includes(key));
  if (unknown !== undefined) {
    invalid('unknown option ' + JSON.stringify(path ? path + '.' + unknown : unknown) + '.');
  }
  return value;
}

function exclusions(value: unknown, path: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) invalid(path + ' must be an array of repository-relative paths.');
  return value.map(pattern => {
    if (typeof pattern !== 'string' || !pattern.trim()) invalid(path + ' requires non-empty strings.');
    const relative = pattern.replace(/^\.\//, '');
    if (!relative || /^[!/]|^[A-Za-z]:|\\/.test(relative) || relative.split('/').includes('..')) {
      invalid(path + ' requires repository-relative paths. Received ' + JSON.stringify(pattern) + '.');
    }
    return relative.endsWith('/') ? relative + '**' : relative;
  });
}

export type Level = 'off' | 'warn' | 'error';

interface Config {
  hooks: { autoInstall?: boolean };
  files: { exclude: string[] };
  rules: {
    'max-file-lines': { level: Level; exclude: string[]; options: { max: number } };
  };
}

export function readConfig(source?: string): Config {
  const config = section(source === undefined ? {} : parseConfig(source), '', ['$schema', 'hooks', 'files', 'rules']);
  if (config.$schema !== undefined && typeof config.$schema !== 'string') invalid('$schema must be a string.');
  const { autoInstall } = section(config.hooks, 'hooks', ['autoInstall']);
  if (autoInstall !== undefined && typeof autoInstall !== 'boolean') invalid('hooks.autoInstall must be a boolean.');
  const files = section(config.files, 'files', ['exclude']);
  const rules = section(config.rules, 'rules', ['max-file-lines']);
  const path = 'rules.max-file-lines';
  const rule = section(rules['max-file-lines'], path, ['level', 'exclude', 'options']);
  const { level = 'error' } = rule;
  if (level !== 'off' && level !== 'warn' && level !== 'error') invalid(path + '.level must be off, warn or error.');
  const { max = 500 } = section(rule.options, path + '.options', ['max']);
  if (typeof max !== 'number' || !Number.isInteger(max) || max < 1) {
    invalid(path + '.options.max must be a positive integer.');
  }
  return {
    hooks: { autoInstall },
    files: { exclude: exclusions(files.exclude, 'files.exclude') },
    rules: {
      'max-file-lines': { level, exclude: exclusions(rule.exclude, path + '.exclude'), options: { max } },
    },
  };
}

export function isSourceFile(path: string): boolean {
  return sourceFile.test(path);
}

export function createFilter(exclude: string[], matches = isSourceFile) {
  // Next.js route groups and dynamic segments are literal directory names.
  const patterns = exclude.map(pattern => pattern.replace(/[()[\]]/g, '\\$&'));
  const ignored = picomatch([...defaultExcludes, ...patterns], {
    dot: true,
    nonegate: true,
    noext: true,
    strictBrackets: true,
  });
  return (path: string) => matches(path) && !ignored(path);
}

// Only trust explicit generator markers in the leading comment.
export function isGenerated(source: Buffer): boolean {
  const header = source.subarray(0, 2048).toString('utf8').trimStart();
  const comment = header.match(/^(?:\/\*[\s\S]*?(?:\*\/|$)|(?:\/\/[^\r\n]*(?:\r?\n|$))+)/)?.[0];
  if (!comment) return false;
  return comment.split(/\r?\n/).some(line => {
    const text = line.replace(/^\s*(?:\/\/|\/?\*+)\s*/, '');
    return /^(?:@generated\b|code generated\b.*do not edit\b|auto[- ]generated\b)/i.test(text);
  });
}
