import { isMap, parseDocument } from 'yaml';

// Project prepare owns installation. pnpm 11 otherwise fails a fresh install
// on Lefthook's unapproved postinstall, even after prepare has succeeded.
export function configurePnpm(source: string, packageManager?: string): string {
  const doc = parseDocument(source, { prettyErrors: false });
  if (doc.errors.length || doc.warnings.length || (doc.contents && !isMap(doc.contents))) {
    throw new Error('Cannot safely edit pnpm-workspace.yaml.');
  }
  if (doc.has('permissions') || doc.has('onlyBuiltDependencies') ||
      doc.has('ignoredBuiltDependencies') || doc.has('neverBuiltDependencies') ||
      doc.has('onlyBuiltDependenciesFile') || doc.has('dangerouslyAllowAllBuilds')) {
    return source;
  }
  const major = Number(packageManager?.match(/^pnpm@(\d+)/)?.[1]);
  if (major && major < 11 && !doc.has('allowBuilds')) return source;
  const policy = doc.get('allowBuilds');
  if (policy !== undefined && !isMap(policy)) {
    throw new Error('Expected allowBuilds to be a mapping in pnpm-workspace.yaml.');
  }
  if (isMap(policy) && typeof policy.get('lefthook') === 'boolean') return source;
  doc.setIn(['allowBuilds', 'lefthook'], false);
  const next = doc.toString({ lineWidth: 0 });
  return source.includes('\r\n') ? next.replaceAll('\n', '\r\n') : next;
}
