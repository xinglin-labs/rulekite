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

export function readExcludes(manifest: string, file = 'the staged package.json'): string[] {
  let pkg: unknown;
  try {
    pkg = JSON.parse(manifest);
  } catch {
    throw new Error('Invalid JSON in ' + file + '.');
  }
  if (!isObject(pkg)) throw new Error('Expected an object in ' + file + '.');
  const config = pkg.rulekite;
  if (config === undefined) return [];
  if (!isObject(config)) throw new Error('Expected rulekite to be an object in package.json.');
  const unknown = Object.keys(config).find(key => key !== 'exclude' && key !== 'autoInstall');
  if (unknown !== undefined) throw new Error('Unknown rulekite option: ' + JSON.stringify(unknown));
  if (config.autoInstall !== undefined && typeof config.autoInstall !== 'boolean') {
    throw new Error('Expected rulekite.autoInstall to be a boolean.');
  }
  const { exclude = [] } = config;
  if (!Array.isArray(exclude) || !exclude.every(p => typeof p === 'string' && p.trim())) {
    throw new Error('Expected rulekite.exclude to be an array of non-empty strings.');
  }
  return exclude.map(pattern => {
    const relative = pattern.replace(/^\.\//, '');
    if (!relative || /^[!\/]|^[A-Za-z]:|\\/.test(relative) || relative.split('/').includes('..')) {
      throw new Error('Expected a repository-relative exclusion: ' + JSON.stringify(pattern));
    }
    return relative.endsWith('/') ? relative + '**' : relative;
  });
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
