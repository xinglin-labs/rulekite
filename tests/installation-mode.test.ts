import { describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { readExcludes } from '../src/config.js';
import { updateManifest } from '../src/init/manifest.js';
import { configurePnpm, pnpmVersion } from '../src/init/pnpm.js';

const modern = 'pnpm@12.14.0';
const old = 'pnpm@10.12.4';
const version = '0.3.0';
const scripts = { prepare: 'echo before', postinstall: 'echo after' };

function update(pkg: object, migrate = false) {
  return updateManifest(JSON.stringify({ packageManager: modern, ...pkg }), version, migrate);
}

describe('project installation mode', () => {
  it.each([old, 'pnpm@11.9.0', 'pnpm@12.13.9', 'pnpm@12.14.0-rc.1'])(
    'uses a guarded prepare on %s by default', packageManager => {
      const { text, automatic } = update({ packageManager, scripts });
      expect(automatic).toBe(false);
      expect(JSON.parse(text).scripts.prepare).toMatch(/^echo before && .*rulekite\/setup/);
      expect(JSON.parse(text).scripts.postinstall).toBe(scripts.postinstall);
      expect(configurePnpm('', packageManager)).not.toContain('sideEffectsCache');
    },
  );

  it.each([modern, 'pnpm@12.14.0+sha512.1234', 'pnpm@12.29.0', 'pnpm@13.0.0'])(
    'leaves existing scripts and excludes intact on %s', packageManager => {
      const { text, automatic } = update({ packageManager, scripts, rulekite: { exclude: ['dist/'] } });
      expect(automatic).toBe(true);
      expect(JSON.parse(text)).toMatchObject({
        scripts, devDependencies: { rulekite: version, lefthook: '2.3.3' },
        rulekite: { autoInstall: true, exclude: ['dist/'] },
      });
      expect(readExcludes(text)).toEqual(['dist/**']);
      expect(updateManifest(text, version).text).toBe(text);
    },
  );

  it('adds no scripts to a new automatic project', () => {
    expect(JSON.parse(update({}).text)).not.toHaveProperty('scripts');
  });

  it('uses the invoking pnpm when no version is pinned', () => {
    vi.stubEnv('npm_config_user_agent', 'pnpm/12.14.0 npm/? node/v24.24.0 linux arm64');
    try {
      expect(pnpmVersion().selectiveCache).toBe(true);
      expect(pnpmVersion(old).selectiveCache).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
    expect(pnpmVersion('pnpm@10.12.4').allowBuilds).toBe(false);
    expect(pnpmVersion('pnpm@10.26.0').allowBuilds).toBe(true);
  });

  it('only removes a previous installer on explicit migration', () => {
    const previous = JSON.parse(update({ packageManager: old, scripts }).text);
    previous.packageManager = modern;
    previous.devDependencies.rulekite = '0.2.1';
    const compatible = update(previous);
    expect(compatible.automatic).toBe(false);
    expect(JSON.parse(compatible.text).scripts).toEqual(previous.scripts);
    const next = update(previous, true);
    expect(JSON.parse(next.text)).toMatchObject({
      devDependencies: { rulekite: version }, scripts, rulekite: { autoInstall: true },
    });
    expect(next.dependenciesChanged).toBe(true);
    expect(updateManifest(next.text, version, true).text).toBe(next.text);
  });

  it('preserves other script keys when removing the entire previous prepare', () => {
    const result = update({ scripts: { ...scripts, prepare: 'rulekite setup' } }, true);
    expect(JSON.parse(result.text).scripts).toEqual({ postinstall: scripts.postinstall });
  });

  it('rejects ambiguous or conflicting installers and invalid options', () => {
    expect(() => update({ scripts: { prepare: 'rulekite setup && echo done' } }, true)).toThrow(/prepare/);
    expect(() => update({ scripts: { postinstall: 'lefthook install' } })).toThrow(/postinstall/);
    expect(() => update({ rulekite: { autoInstall: 'true' } })).toThrow(/boolean/);
    expect(() => update({ dependencies: { rulekite: '0.2.1' } })).toThrow(/devDependencies/);
    expect(() => update({ rulekite: { autoInstall: true }, scripts: { prepare: 'rulekite setup' } })).toThrow(/migrate/);
  });
});

describe('pnpm workspace configuration', () => {
  it('grants only the main package and excludes only its build', () => {
    const text = configurePnpm('', modern, true);
    expect(parse(text)).toEqual({
      allowBuilds: { rulekite: true, lefthook: false }, sideEffectsCache: { exclude: ['rulekite'] },
    });
    expect(configurePnpm(text, modern, true)).toBe(text);
  });

  it('retains comments, line endings, permissions and cache exclusions', () => {
    const source = '# Keep\r\nallowBuilds:\r\n  sharp: true\r\nsideEffectsCache:\r\n  read: false\r\n  exclude: [sqlite3]\r\n';
    const text = configurePnpm(source, modern, true);
    expect(text).toContain('# Keep\r\n');
    expect(parse(text)).toEqual({
      allowBuilds: { sharp: true, rulekite: true, lefthook: false },
      sideEffectsCache: { read: false, exclude: ['sqlite3', 'rulekite'] },
    });
    expect(configurePnpm(text, modern, true)).toBe(text);
  });

  it('preserves a disabled cache and handles the previous boolean form', () => {
    expect(parse(configurePnpm('sideEffectsCache: false\n', modern, true)).sideEffectsCache).toBe(false);
    expect(parse(configurePnpm('sideEffectsCache: true\n', modern, true)).sideEffectsCache.exclude).toEqual(['rulekite']);
  });

  it('supports explicit opt-in on older versions without replacing other permissions', () => {
    const text = configurePnpm('onlyBuiltDependencies: [sharp]\n', old, true, true);
    expect(parse(text)).toEqual({ onlyBuiltDependencies: ['sharp', 'rulekite'], sideEffectsCache: false });
    expect(configurePnpm(text, old, true)).toBe(text);
    expect(parse(configurePnpm('', 'pnpm@11.9.0', true, true))).toEqual({
      allowBuilds: { rulekite: true, lefthook: false }, sideEffectsCache: false,
    });
  });

  it('requires an explicit migration to replace a negative build decision', () => {
    const source = 'allowBuilds:\n  rulekite: false\n';
    expect(() => configurePnpm(source, modern, true)).toThrow(/allowBuilds/);
    expect(parse(configurePnpm(source, modern, true, true)).allowBuilds.rulekite).toBe(true);
  });

  it('does not grant broad approval for a version-constrained or unsupported policy', () => {
    expect(() => configurePnpm('onlyBuiltDependencies: [rulekite@0.2.1]', old, true)).toThrow(/version-specific/);
    expect(() => configurePnpm('allowBuilds: {}', old, true)).toThrow(/onlyBuiltDependencies/);
  });

  it.each(['allowBuilds: { rulekite@0.2.1: false }', 'allowBuilds: { rulekite: invalid }',
    'permissions: {}', 'onlyBuiltDependencies: [example]', 'allowBuilds: true',
    'allowBuilds: { lefthook: true }', 'sideEffectsCache: { exclude: invalid }',
    'allowBuilds: &base { example: true }', 'invalid: [',
  ])('rejects conflicting or unsafe auto policies %#', source => {
    expect(() => configurePnpm(source, modern, true)).toThrow();
  });
});
