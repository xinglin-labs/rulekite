import { isMap, isSeq, parseDocument, visit, type Document } from 'yaml';

export function pnpmVersion(declared?: string) {
  const match = declared
    ? /^pnpm@(\d+)\.(\d+)\.\d+(?:\+\S+)?$/.exec(declared)
    : /^pnpm\/(\d+)\.(\d+)\.\d+(?: |$)/.exec(process.env.npm_config_user_agent ?? '');
  const major = Number(match?.[1] ?? 0);
  const minor = Number(match?.[2] ?? 0);
  return {
    major,
    allowBuilds: major > 10 || (major === 10 && minor >= 26),
    selectiveCache: major > 12 || (major === 12 && minor >= 14),
  };
}

function excludeBuild(doc: Document) {
  const cache = doc.get('sideEffectsCache');
  if (cache === false) return;
  if (cache === undefined || cache === true) doc.set('sideEffectsCache', doc.createNode({}));
  else if (!isMap(cache)) throw new Error('Expected a boolean or mapping for sideEffectsCache.');
  const path = ['sideEffectsCache', 'exclude'];
  const list = doc.getIn(path);
  if (list === undefined) doc.setIn(path, ['rulekite']);
  else if (!isSeq(list)) throw new Error('Expected a list for sideEffectsCache.exclude.');
  else if (!list.toJSON().includes('rulekite')) list.add('rulekite');
}

function legacyApproval(doc: Document) {
  const key = 'onlyBuiltDependencies';
  const list = doc.get(key);
  if (list !== undefined && !isSeq(list)) throw new Error('Expected an onlyBuiltDependencies list.');
  const ignored = doc.get('ignoredBuiltDependencies');
  if (ignored !== undefined && (!isSeq(ignored) || ignored.toJSON().includes('rulekite'))) {
    throw new Error('Review ignoredBuiltDependencies before enabling RuleKite.');
  }
  if (list?.toJSON().some((name: unknown) => /^(rulekite|lefthook)@/.test(String(name)))) {
    throw new Error('Review version-specific pnpm build permissions before initializing RuleKite.');
  }
  if (!list) doc.set(key, ['rulekite']);
  else {
    if (list.toJSON().includes('lefthook')) throw new Error('Disable the Lefthook install script first.');
    if (!list.toJSON().includes('rulekite')) list.add('rulekite');
  }
}

export function configurePnpm(source: string, declared?: string, automatic = false, migrate = false) {
  const version = pnpmVersion(declared);
  const doc = parseDocument(source, { prettyErrors: false });
  if (doc.errors.length || doc.warnings.length || (doc.contents && !isMap(doc.contents))) {
    throw new Error('Cannot safely edit pnpm-workspace.yaml.');
  }

  const legacy = doc.has('onlyBuiltDependencies') || doc.has('ignoredBuiltDependencies');
  const custom = ['permissions', 'neverBuiltDependencies', 'onlyBuiltDependenciesFile',
    'dangerouslyAllowAllBuilds'].some(key => doc.has(key));
  if (custom || (legacy && (version.major >= 11 || doc.has('allowBuilds')))) {
    if (automatic) throw new Error('Review the existing pnpm build policy before enabling automatic installation.');
    return source;
  }
  if (automatic && version.major < 10) throw new Error('Specify a supported pnpm version first.');
  if (automatic && doc.has('allowBuilds') && !version.allowBuilds) {
    throw new Error('This pnpm version requires onlyBuiltDependencies. Review allowBuilds first.');
  }
  const useMap = doc.has('allowBuilds') || (!legacy && (version.allowBuilds || !version.major));
  if (!automatic && !useMap) return source;
  visit(doc, {
    Collection(_, node) {
      if (node.anchor || (isMap(node) && node.has('<<'))) {
        throw new Error('Cannot safely edit shared pnpm settings.');
      }
    },
  });
  const before = JSON.stringify(doc.toJS());
  if (useMap) {
    const policy = doc.get('allowBuilds');
    if (policy !== undefined && !isMap(policy)) throw new Error('Expected an allowBuilds mapping.');
    if (isMap(policy) && policy.items.some(({ key }) => /^(rulekite|lefthook)@/.test(String(key)))) {
      throw new Error('Review version-specific pnpm build permissions before initializing RuleKite.');
    }
    const lefthook = doc.getIn(['allowBuilds', 'lefthook']);
    const rulekite = doc.getIn(['allowBuilds', 'rulekite']);
    for (const decision of [lefthook, rulekite]) {
      if (decision !== undefined && typeof decision !== 'boolean' && decision !== 'set this to true or false') {
        throw new Error('Review the existing rulekite and lefthook build settings first.');
      }
    }
    if (automatic && (lefthook === true || (rulekite === false && !migrate))) {
      throw new Error('Automatic setup requires allowBuilds.rulekite: true and allowBuilds.lefthook: false.');
    }
    if (typeof lefthook !== 'boolean') doc.setIn(['allowBuilds', 'lefthook'], false);
    if (automatic || typeof rulekite !== 'boolean') doc.setIn(['allowBuilds', 'rulekite'], automatic);
  } else {
    legacyApproval(doc);
  }

  if (automatic) {
    if (version.selectiveCache) excludeBuild(doc);
    else {
      if (isMap(doc.get('sideEffectsCache'))) throw new Error('Cannot replace custom sideEffectsCache settings.');
      doc.set('sideEffectsCache', false);
    }
  }
  if (JSON.stringify(doc.toJS()) === before) return source;
  const next = doc.toString({ lineWidth: 0 });
  return source.includes('\r\n') ? next.replaceAll('\n', '\r\n') : next;
}
