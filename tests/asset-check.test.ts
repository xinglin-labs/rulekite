import { mkdirSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { useStagedRepo } from './staged-repo.js';

const { git, stage, check, path } = useStagedRepo();

describe('asset-path-case staged checks', () => {
  it('uses the complete index and complete staged source even when disk paths match the wrong reference', () => {
    stage('public/Icons/My Logo.PNG');
    const line = 'const logo = "/icons/my%20logo.png?v=2#large";';
    stage('src/page.tsx', line);
    git('commit', '-qm', 'Existing asset and reference');
    expect(check().status).toBe(0);
    stage('src/page.tsx', line + '\nexport default () => <img src={logo}/>;');
    mkdirSync(path('public/icons'), { recursive: true });
    writeFileSync(path('public/icons/my logo.png'), '');
    writeFileSync(path('src/page.tsx'), 'const logo = "/Icons/My%20Logo.PNG";');
    const before = git('ls-files', '--stage');
    const mismatch = check();
    expect(mismatch.status).toBe(1);
    expect(mismatch.output).toContain('RuleKite [error] asset-path-case');
    expect(mismatch.output).toContain('"src/page.tsx": 1:15');
    expect(mismatch.output).toContain('"/Icons/My%20Logo.PNG?v=2#large"');
    expect(git('ls-files', '--stage')).toBe(before);
    stage('src/page.tsx', 'const logo = "/Icons/My%20Logo.PNG";');
    expect(check().status).toBe(0);
    git('update-index', '--force-remove', 'public/Icons/My Logo.PNG');
    stage('public/icons/my logo.png');
    expect(check().output).toContain('"/icons/my%20logo.png"');
    git('update-index', '--force-remove', 'public/icons/my logo.png');
    expect(check().status).toBe(0);
  });

  it('reports runtime fallback paths without treating ambient namespaces or asset declarations as imports', () => {
    stage('public/logo.svg');
    stage('src/logo.svg');
    stage('src/Logo.svg.d.ts', "export namespace Branding { const logo = '/Logo.svg'; }");
    const imports = "import logo from './logo.svg';";
    stage('src/view.tsx', imports + "export const icon = <img src={logo ?? '/Logo.svg'} />;");
    const result = check();
    expect(result.status).toBe(1);
    expect(result.output).toContain('"src/view.tsx"');
    expect(result.output).toContain('Use "/logo.svg"');
    expect(result.output).not.toContain('import-path-case');
    expect(result.output).not.toContain('Logo.svg.d.ts');
    stage('src/view.tsx', imports + "export const icon = <img src={logo ?? '/logo.svg'} />;");
    expect(check().status).toBe(0);
  });

  it('checks logical results and default props in the staged file', () => {
    stage('public/Logo.svg');
    const bad = "const Icon = ({ src = '/logo.svg' }) => <img src={ok && '/logo.svg' || src}/>;";
    const good = bad.replaceAll('/logo.svg', '/Logo.svg');
    stage('src/icon.tsx', bad);
    writeFileSync(path('src/icon.tsx'), good);
    const result = check();
    expect(result.status).toBe(1);
    expect(result.output.match(/Use "\/Logo\.svg"/g)).toHaveLength(2);
    stage('src/icon.tsx', good);
    expect(check().status).toBe(0);
  });

  it('handles aliases, root paths and stylesheet-relative URLs while retaining excluded targets', () => {
    stage('rulekite.jsonc', JSON.stringify({
      files: { exclude: ['static/', 'assets/', 'src/ignored.ts'] },
      rules: {
        'lowercase-directories': { exclude: ['src/Fonts/'] },
        'asset-path-case': {
          level: 'warn',
          options: { publicDir: 'static', aliases: { '@': 'assets' }, extensions: ['...', '.pdf'] },
        },
      },
    }));
    stage('src/ignored.ts', 'invalid : (');
    stage('src/generated.js', '// @generated\nconst = ;');
    stage('assets/Book.PDF');
    stage('static/Marker.svg');
    stage('src/Fonts/Test.woff2');
    stage('src/main.ts', "import book from '@/book.pdf';\nconst menu = [{ icon: '/marker.svg' }];");
    stage('src/style.scss', '.icon { src: url("./fonts/test.woff2?v=1") }');
    writeFileSync(path('rulekite.jsonc'), '{}');
    const result = check();
    expect(result.status).toBe(0);
    expect(result.output).toContain('RuleKite [warn] asset-path-case');
    expect(result.output).toContain('"@/Book.PDF"');
    expect(result.output).toContain('"/Marker.svg"');
    expect(result.output).toContain('"./Fonts/Test.woff2?v=1"');
    expect(result.output).not.toContain('Commit blocked');
  });

  it('reports every candidate once without blocking an exact match or an unrelated path', () => {
    stage('public/Icon.svg');
    stage('public/icon.svg');
    stage('public/Link.svg', 'Icon.svg', '120000');
    stage('src/view.jsx', 'const files = ["/Icon.svg", "/ICON.SVG", "/missing.svg", "/link.svg"];');
    const result = check();
    expect(result.status).toBe(1);
    expect(result.output.match(/matches multiple files/g)).toHaveLength(1);
    expect(result.output).toContain('"public/Icon.svg", "public/icon.svg"');
    expect(result.output).not.toMatch(/missing\.svg|link\.svg|use "/);
    stage('src/view.jsx', 'const files = ["/Icon.svg", "/icon.svg"];');
    expect(check().status).toBe(0);
  });

  it('keeps rule exclusions, levels and findings independent', () => {
    stage('src/Logo.png');
    stage('src/view.js', "import logo from './logo.png';\nexport default logo;");
    const configure = (lineLevel: string, assetLevel: string, exclude: string[] = []) => {
      stage('rulekite.jsonc', JSON.stringify({
        rules: {
          'max-file-lines': { level: lineLevel, options: { max: 1 } },
          'asset-path-case': { level: assetLevel, exclude },
        },
      }));
      return check();
    };
    const both = configure('error', 'warn');
    expect(both.status).toBe(1);
    expect(both.output).toContain('RuleKite [error] max-file-lines');
    expect(both.output).toContain('RuleKite [warn] asset-path-case');
    expect(both.output).toContain('"./Logo.png"');
    expect(both.output.match(/Commit blocked/g)).toHaveLength(1);
    const excluded = configure('warn', 'error', ['src/view.js']);
    expect(excluded.status).toBe(0);
    expect(excluded.output).toContain('RuleKite [warn] max-file-lines');
    expect(excluded.output).not.toContain('asset-path-case');
    expect(configure('off', 'error').status).toBe(1);
  });

  it.each([['src/bad.tsx', 'const x = <Broken'], ['src/bad.css', '.class {']])(
    'fails closed on a parse error in %s only when applicable', (path, source) => {
      stage(path, source);
      const configure = (asset: object) => stage('rulekite.jsonc', JSON.stringify({
        rules: { 'asset-path-case': asset, 'import-path-case': { level: 'off' } },
      }));
      configure({ level: 'warn' });
      const result = check();
      expect(result.status).toBe(2);
      expect(result.output).toContain('RuleKite: asset-path-case could not parse ' + JSON.stringify(path));
      expect(result.output).toContain('rules.asset-path-case.exclude');
      configure({ exclude: [path] });
      expect(check()).toMatchObject({ status: 0, output: expect.stringContaining('1 staged file') });
      configure({ level: 'off' });
      expect(check().status).toBe(0);
    },
  );
});
