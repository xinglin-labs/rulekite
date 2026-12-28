import { posix } from 'node:path';
import { parse, type ParseError } from 'jsonc-parser';
import { isDeclarationFile } from '../../path-case/scripts.js';

export function isScript(path: string) {
  return /\.(?:[cm]?[jt]s|[jt]sx)$/i.test(path) && !isDeclarationFile(path);
}

type Fields = Record<string, unknown>;

export function fields(value: unknown): Fields {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Fields : {};
}

interface Project {
  baseUrl?: string;
  paths?: Fields;
  pathsBase?: string;
  jsxImportSource?: string;
}

interface Manifest {
  fields: Fields;
  dependencies: Set<string>;
}

const webSignals = ['react-dom', 'next', 'react-native-web', '@remix-run/react', 'gatsby'];
const nativeSignals = ['react-native', 'expo'];
const otherSignals = ['preact', 'solid-js', 'vue', 'inferno', '@builder.io/qwik'];
const has = (set: Set<string>, names: string[]) => names.some(name => set.has(name));

function config(text: string) {
  const errors: ParseError[] = [];
  const value: unknown = parse(text.replace(/^\uFEFF/, ''), errors, { allowTrailingComma: true });
  return errors.length ? {} : fields(value);
}

// Only leading comment directives select a JSX runtime. A package banner
// must never let the search escape into a string or a later code comment.
function jsxImportSource(source: string): string | undefined {
  if (!source.includes('@jsxImportSource')) return;
  const leading = /\s*(?:\/\*([\s\S]*?)\*\/|\/\/([^\r\n]*)|#![^\r\n]*)/y;
  let comment;
  while ((comment = leading.exec(source))) {
    const value = (comment[1] ?? comment[2])?.match(/^[ \t*]*@jsxImportSource[ \t]+([^\s*]+)/m);
    if (value) return value[1];
  }
}

// Every path here is relative to the Git root. Never read a checkout or execute project config.
export function readSettings(files: ReadonlyMap<string, string>) {
  const manifests = new Map<string, Manifest>();
  const names = new Map<string, string[]>();
  const configs = new Map<string, Fields>();
  for (const [file, text] of files) {
    if (!file.endsWith('.json')) continue;
    const json = config(text);
    if (posix.basename(file) !== 'package.json') {
      configs.set(file, json);
      continue;
    }
    const root = posix.dirname(file);
    const dependencies = new Set(['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']
      .flatMap(key => Object.keys(fields(json[key]))));
    manifests.set(root, { fields: json, dependencies });
    if (typeof json.name === 'string') names.set(json.name, [...names.get(json.name) ?? [], root]);
  }

  const projects = new Map<string, Project>();
  function load(file: string, depth = 0): Project {
    const known = projects.get(file);
    if (known) return known;
    const json = configs.get(file);
    const result: Project = {};
    if (!json || depth > 32) return result;
    projects.set(file, result);
    const dir = posix.dirname(file);
    for (const parent of Array.isArray(json.extends) ? json.extends : [json.extends]) {
      if (typeof parent !== 'string' || !parent.startsWith('.')) continue;
      const base = posix.join(dir, parent);
      Object.assign(result, load(configs.has(base) ? base : base + '.json', depth + 1));
    }
    const opts = fields(json.compilerOptions);
    if (typeof opts.baseUrl === 'string') result.baseUrl = posix.join(dir, opts.baseUrl);
    if (opts.paths !== undefined) {
      result.pathsBase = dir;
      result.paths = fields(opts.paths);
    }
    if (typeof opts.jsxImportSource === 'string') result.jsxImportSource = opts.jsxImportSource;
    return result;
  }

  type Context = { projects: Project[]; dependencies?: Set<string> };
  const contexts = new Map<string, Context>();
  function context(file: string) {
    const dir = posix.dirname(file);
    const known = contexts.get(dir);
    if (known) return known;
    const result: Context = { projects: [] };
    // A shared module may be consumed under more than one ancestor's path mapping.
    for (let d = dir; ; d = posix.dirname(d)) {
      result.dependencies ??= manifests.get(d)?.dependencies;
      for (const filename of ['tsconfig.json', 'jsconfig.json']) {
        const path = posix.join(d, filename);
        if (!configs.has(path)) continue;
        result.projects.push(load(path));
        const refs = configs.get(path)!.references;
        if (Array.isArray(refs)) for (const ref of refs) {
          const target = fields(ref).path;
          if (typeof target !== 'string') continue;
          const resolved = posix.join(d, target);
          if (configs.has(resolved)) result.projects.push(load(resolved));
        }
      }
      if (d === posix.dirname(d)) break;
    }
    contexts.set(dir, result);
    return result;
  }

  function isWeb(path: string, containsJSX: () => boolean, mayUseFactory: () => boolean) {
    const source = files.get(path);
    if (!source || !isScript(path) || /\.(?:native|ios|android)\.[^.]+$/i.test(path)) return false;
    const { projects, dependencies } = context(path);
    const runtime = jsxImportSource(source) ?? projects[0]?.jsxImportSource;
    if (runtime && otherSignals.some(pkg => pkg === runtime || runtime.startsWith(pkg + '/'))) return false;
    const web = /\.web\.[^.]+$/i.test(path) || /['"](?:react-dom|next)(?:\/|['"])/.test(source);
    if (!web && dependencies && !has(dependencies, webSignals)) {
      if (has(dependencies, nativeSignals)) return false;
      if (has(dependencies, otherSignals) && !dependencies.has('react') && runtime !== 'react') return false;
    }
    // Plain JS often contains HTML strings or comparisons. Require actual JSX
    // before treating it as a page. A React factory may also occur without JSX.
    return /\.[jt]sx$/i.test(path)
      || (!/\.[cm]?ts$/i.test(path) && /<[\w>]/.test(source) && containsJSX())
      || mayUseFactory();
  }

  return { manifests, names, context, isWeb };
}
