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

function compileExclusions(exclude: string[]) {
  // Next.js route groups and dynamic segments are literal directory names.
  const patterns = exclude.map(pattern => pattern.replace(/[()[\]]/g, '\\$&'));
  return picomatch(patterns, {
    dot: true,
    nonegate: true,
    noext: true,
    strictBrackets: true,
  });
}

function exclusions(value: unknown, path: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) invalid(path + ' must be an array of repository-relative paths.');
  return value.map((pattern, index) => {
    if (typeof pattern !== 'string' || !pattern.trim()) invalid(path + ' requires non-empty strings.');
    const relative = pattern.replace(/^\.\//, '');
    if (!relative || /^[!/]|^[A-Za-z]:|\\/.test(relative) || relative.split('/').includes('..')) {
      invalid(path + ' requires repository-relative paths. Received ' + JSON.stringify(pattern) + '.');
    }
    const normalized = relative.endsWith('/') ? relative + '**' : relative;
    try {
      compileExclusions([normalized]);
    } catch {
      invalid(path + '[' + index + '] contains an invalid glob: ' + JSON.stringify(pattern) + '.');
    }
    return normalized;
  });
}

export type Level = 'off' | 'warn' | 'error';

const defaultExtensions = [
  '.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp', '.avif', '.ico', '.bmp',
  '.woff', '.woff2', '.ttf', '.otf', '.eot', '.mp4', '.webm', '.ogv', '.mov',
  '.mp3', '.wav', '.ogg', '.m4a', '.aac', '.flac',
];

function directory(value: unknown, path: string): string {
  if (typeof value !== 'string' || !value.trim() || /^(?:\/|[a-zA-Z]:)|\\|\0/.test(value) ||
      value.split('/').includes('..')) {
    invalid(path + ' must be a repository-relative directory using forward slashes.');
  }
  return value.split('/').filter(part => part && part !== '.').join('/');
}

function assetOptions(options: Record<string, unknown>) {
  const path = 'rules.asset-path-case.options';
  const { publicDir = 'public', extensions = ['...'], aliases } = options;
  if (!Array.isArray(extensions)) invalid(path + '.extensions must be an array.');
  const suffixes = extensions.flatMap(value => {
    if (value === '...') return defaultExtensions;
    if (typeof value !== 'string' || !/^\.[a-zA-Z0-9_-]+$/.test(value)) {
      invalid(path + '.extensions requires dot-prefixed extensions or "...".');
    }
    return value.toLowerCase();
  });
  return {
    publicDir: directory(publicDir, path + '.publicDir'),
    aliases: aliasMappings(path, aliases),
    extensions: new Set(suffixes),
  };
}

function aliasMappings(path: string, aliases: unknown = {}) {
  if (!isObject(aliases)) invalid(path + '.aliases must map aliases to directories.');
  const mappings: Record<string, string> = Object.create(null);
  for (const [name, target] of Object.entries(aliases)) {
    const key = name.replace(/\/$/, '');
    if (!key || /^[./]|[\s\\:?#]|\/\/|\/$|\/\.{1,2}(?:\/|$)/.test(key) || Object.hasOwn(mappings, key)) {
      invalid(path + '.aliases has an invalid or duplicate prefix ' + JSON.stringify(name) + '.');
    }
    mappings[key] = directory(target, path + '.aliases.' + name);
  }
  return mappings;
}

export type AssetOptions = ReturnType<typeof assetOptions>;

function ruleSettings(rules: Record<string, unknown>, name: string, keys: string[]) {
  const path = 'rules.' + name;
  const rule = section(rules[name], path, ['level', 'exclude', 'options']);
  const { level = 'error' } = rule;
  if (level !== 'off' && level !== 'warn' && level !== 'error') invalid(path + '.level must be off, warn or error.');
  return {
    level,
    exclude: exclusions(rule.exclude, path + '.exclude'),
    options: section(rule.options, path + '.options', keys),
  } as const;
}

export function readConfig(source?: string) {
  const config = section(source === undefined ? {} : parseConfig(source), '', ['$schema', 'hooks', 'files', 'rules']);
  if (config.$schema !== undefined && typeof config.$schema !== 'string') invalid('$schema must be a string.');
  const { autoInstall } = section(config.hooks, 'hooks', ['autoInstall']);
  if (autoInstall !== undefined && typeof autoInstall !== 'boolean') invalid('hooks.autoInstall must be a boolean.');
  const files = section(config.files, 'files', ['exclude']);
  const rules = section(config.rules, 'rules', [
    'max-file-lines', 'asset-path-case', 'import-path-case', 'invalid-html-nesting', 'lowercase-directories',
  ]);
  const lines = ruleSettings(rules, 'max-file-lines', ['max']);
  const { max = 500 } = lines.options;
  if (typeof max !== 'number' || !Number.isInteger(max) || max < 1) {
    invalid('rules.max-file-lines.options.max must be a positive integer.');
  }
  const imports = ruleSettings(rules, 'import-path-case', ['aliases']);
  const aliases = aliasMappings('rules.import-path-case.options', imports.options.aliases);
  const assets = ruleSettings(rules, 'asset-path-case', ['publicDir', 'aliases', 'extensions']);
  return {
    hooks: { autoInstall },
    files: { exclude: exclusions(files.exclude, 'files.exclude') },
    rules: {
      'max-file-lines': { ...lines, options: { max } },
      'asset-path-case': { ...assets, options: assetOptions(assets.options) },
      'import-path-case': { ...imports, options: { aliases } },
      'invalid-html-nesting': ruleSettings(rules, 'invalid-html-nesting', []),
      'lowercase-directories': ruleSettings(rules, 'lowercase-directories', []),
    },
  };
}

export function isSourceFile(path: string): boolean {
  return sourceFile.test(path);
}

export function createFilter(exclude: string[], matches = isSourceFile) {
  const ignored = compileExclusions([...defaultExcludes, ...exclude]);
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
