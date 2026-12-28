import { posix } from 'node:path';
import { fields, isScript, readSettings } from './settings.js';

function wildcard(pattern: string, value: string): string | undefined {
  const star = pattern.indexOf('*');
  if (star < 0) return pattern === value ? '' : undefined;
  const start = pattern.slice(0, star);
  const end = pattern.slice(star + 1);
  if (value.startsWith(start) && value.endsWith(end) && start.length + end.length <= value.length) {
    return value.slice(start.length, value.length - end.length);
  }
}

function matchMapping(mapping: Record<string, unknown>, value: string) {
  if (Object.hasOwn(mapping, value)) return { targets: mapping[value], match: '' };
  let length = -1;
  let result;
  for (const [key, targets] of Object.entries(mapping)) {
    const match = wildcard(key, value);
    if (match === undefined || key.indexOf('*') <= length) continue;
    length = key.indexOf('*');
    result = { targets, match };
  }
  return result;
}

// A bundler can choose a different runtime condition than Node. Keep all staged
// implementations for reverse traversal, never infer a tag from an ambiguous edge.
function exportTargets(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(exportTargets);
  return Object.entries(fields(value)).flatMap(([key, item]) => key === 'types' ? [] : exportTargets(item));
}

function packageTargets(pkg: Record<string, unknown>, suffix: string): string[] {
  if (pkg.exports === undefined) {
    if (suffix) return [suffix];
    return [pkg.module, pkg.main].filter((s): s is string => typeof s === 'string');
  }
  const entries = fields(pkg.exports);
  if (!Object.keys(entries).some(key => key.startsWith('.'))) {
    return suffix ? [] : exportTargets(pkg.exports);
  }
  const route = matchMapping(entries, suffix ? './' + suffix : '.');
  return route ? exportTargets(route.targets).map(t => t.replaceAll('*', () => route.match)) : [];
}

export function createResolver(files: ReadonlyMap<string, string>) {
  const { manifests, names, context, isWeb } = readSettings(files);
  const stems = new Map<string, string[]>();
  for (const path of files.keys()) {
    if (!isScript(path)) continue;
    const stem = path.slice(0, -posix.extname(path).length);
    stems.set(stem, [...stems.get(stem) ?? [], path]);
  }

  function direct(target: string): string[] {
    if (files.has(target)) return isScript(target) ? [target] : [];
    const ext = posix.extname(target);
    if (/^\.[cm]?js$/.test(ext)) {
      const base = target.slice(0, -ext.length);
      const replacements = ext === '.js' ? ['.ts', '.tsx'] : [ext.slice(0, -2) + 'ts'];
      return replacements.map(s => base + s).filter(path => files.has(path) && isScript(path));
    }
    return stems.get(target) ?? [];
  }

  function lookup(target: string): string[] {
    const exact = direct(target);
    if (exact.length) return exact;
    const dir = target.replace(/\/$/, '');
    const pkg = manifests.get(dir)?.fields;
    if (pkg) {
      const roots = packageTargets(pkg, '').flatMap(t => direct(posix.join(dir, t)));
      if (roots.length) return roots;
    }
    return stems.get(posix.join(dir, 'index')) ?? [];
  }

  function resolve(from: string, specifier: string): string[] {
    if (!specifier || /^(?:\/|[a-zA-Z]+:)|[\\\0]/.test(specifier)) return [];
    if (/^\.\.?(?:\/|$)/.test(specifier)) {
      const path = posix.join(posix.dirname(from), specifier);
      if (specifier === '.' || specifier === '..') return lookup(path + '/');
      return lookup(path);
    }
    const result = new Set<string>();
    for (const project of context(from).projects) {
      let matched = false;
      const mapping = project.paths && matchMapping(project.paths, specifier);
      if (mapping && Array.isArray(mapping.targets)) {
        const base = project.baseUrl ?? project.pathsBase!;
        for (const template of mapping.targets) {
          if (typeof template !== 'string' || template.startsWith('/')) continue;
          const hits = lookup(posix.join(base, template.replace('*', () => mapping.match)));
          if (!hits.length) continue;
          matched = true;
          hits.forEach(path => result.add(path));
          break;
        }
      }
      if (!matched && project.baseUrl !== undefined) {
        lookup(posix.join(project.baseUrl, specifier)).forEach(path => result.add(path));
      }
    }

    if (result.size) return [...result];
    const name = specifier.match(/^(?:@[^/]+\/)?[^/]+/)?.[0];
    if (name) {
      const suffix = specifier.slice(name.length + 1);
      for (const dir of names.get(name) ?? []) {
        const manifest = manifests.get(dir)!.fields;
        const targets = packageTargets(manifest, suffix);
        if (!targets.length && manifest.exports === undefined) targets.push('index');
        for (const target of targets) {
          lookup(posix.join(dir, target)).forEach(path => result.add(path));
        }
      }
    }
    return [...result];
  }

  // Imports from the same directory use the same path mappings and package
  // context. Reuse that resolution during reverse traversal and evaluation.
  const directories = new Map<string, Map<string, string[]>>();
  function candidates(from: string, specifier: string): string[] {
    const dir = posix.dirname(from);
    let entries = directories.get(dir);
    if (!entries) directories.set(dir, entries = new Map());
    const known = entries.get(specifier);
    if (known) return known;
    const targets = resolve(from, specifier);
    entries.set(specifier, targets);
    return targets;
  }

  return { candidates, isWeb };
}
