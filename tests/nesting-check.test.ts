import { readdirSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { useStagedRepo } from './staged-repo.js';

const { git, stage, check, path } = useStagedRepo();
const invalid = 'export default () => <button>\n  <button />\n</button>;';
const valid = 'export default () => <button>Save</button>;';
const span = 'export default () => <span>Save</span>;';
const page = `import Action from './action';
export default () => <button>
  <Action />
</button>;`;

function blocked(finding: string) {
  const { status, output } = check();
  expect(status, output).toBe(1);
  expect(output).toContain('RuleKite [error] invalid-html-nesting');
  expect(output).toContain(finding);
  expect(output.match(/Commit blocked/g)).toHaveLength(1);
  return output;
}

function clean() {
  const { status, output } = check();
  expect(status, output).toBe(0);
  expect(output).not.toContain('invalid-html-nesting');
}

describe('invalid-html-nesting staged checks', () => {
  it('blocks the first commit by default without modifying the index or creating a cache', () => {
    stage('src/Page.tsx', invalid);
    writeFileSync(path('src/Page.tsx'), valid);
    writeFileSync(path('rulekite.jsonc'), '{"rules":{"invalid-html-nesting":{"level":"off"}}}');
    const index = git('ls-files', '--stage');
    const files = readdirSync(path('.'), { recursive: true }).sort();
    const result = blocked('"src/Page.tsx": 2:3 <button> inside <button>');
    expect(result).toContain('stage the changes again');
    expect(git('ls-files', '--stage')).toBe(index);
    expect(readdirSync(path('.'), { recursive: true }).sort()).toEqual(files);

    stage('src/Page.tsx', valid);
    writeFileSync(path('src/Page.tsx'), invalid);
    clean();
  });

  it('combines staged global and rule exclusions, skips generated files and respects warn and off', () => {
    const configure = (level: string) => stage('rulekite.jsonc', JSON.stringify({
      files: { exclude: ['vendor/'] },
      rules: { 'invalid-html-nesting': { level, exclude: ['src/legacy.tsx'] } },
    }));
    configure('warn');
    writeFileSync(path('rulekite.jsonc'), '{}');
    stage('vendor/view.tsx', invalid);
    stage('src/legacy.tsx', invalid);
    stage('src/generated.tsx', '// @generated\n' + invalid);
    stage('src/view.tsx', invalid);
    const { status, output } = check();
    expect(status, output).toBe(0);
    expect(output).toContain('RuleKite [warn] invalid-html-nesting');
    expect(output).toContain('"src/view.tsx": 2:3 <button> inside <button>');
    expect(output).not.toMatch(/vendor|legacy|generated|Commit blocked/);
    configure('off');
    clean();
  });

  it('can run as the only rule and count only web files in a mixed repository', () => {
    stage('rulekite.jsonc', JSON.stringify({
      rules: Object.fromEntries([
        'max-file-lines', 'asset-path-case', 'import-path-case', 'lowercase-directories',
      ].map(name => [name, { level: 'off' }])),
    }));
    stage('server/Main.java', 'class Main { String html = "<p><div /></p>"; }');
    stage('server/log.js', 'console.log("<button><button /></button>");');
    stage('mobile/package.json', '{"dependencies":{"react-native":"*","react":"*"}}');
    stage('mobile/App.tsx', invalid);
    stage('web/package.json', '{"dependencies":{"react-dom":"*"}}');
    stage('web/Page.native.tsx', invalid);
    stage('web/Page.tsx', valid);
    const { status, output } = check();
    expect(status, output).toBe(0);
    expect(output).toContain('1 staged file checked');
    stage('web/Page.tsx', invalid);
    const report = blocked('"web/Page.tsx": 2:3 <button> inside <button>');
    expect(report).not.toMatch(/server|mobile|native/);
  });

  it('checks historical violations in the entire edited file, even on a comment-only change', () => {
    stage('src/old.tsx', invalid);
    git('commit', '-qm', 'Add a legacy page');
    stage('src/old.tsx', invalid + '\n// TODO: adjust copy');
    blocked('"src/old.tsx": 2:3 <button> inside <button>');
  });

  it('reports nesting alongside other rules and blocks only once', () => {
    stage('rulekite.jsonc', '{"rules":{"max-file-lines":{"options":{"max":1}}}}');
    stage('src/Page.tsx', invalid);
    expect(blocked('"src/Page.tsx": 2:3 <button> inside <button>')).toContain('RuleKite [error] max-file-lines');
  });
});

describe('unmodified callers compared with HEAD', () => {
  it('checks indirect consumers of a changed helper across a barrel using only staged blobs', () => {
    stage('src/tag.ts', "export const tag = 'span';");
    stage('src/control.tsx', "import { tag as Tag } from './tag'; export default () => <Tag />;");
    stage('src/action.ts', "export { default } from './control';");
    stage('src/Page.tsx', page + '\nconst legacy = <p><div /></p>;');
    git('commit', '-qm', 'Add a page and a shared control');

    stage('src/tag.ts', "export const tag = 'button';");
    writeFileSync(path('src/tag.ts'), "export const tag = 'span';");
    writeFileSync(path('src/Page.tsx'), valid);
    const result = blocked('"src/Page.tsx": 3:3 <button> inside <button>');
    expect(result).toContain('"src/control.tsx":');
    expect(result).not.toContain('<div> inside <p>');
    stage('src/tag.ts', "export const tag = 'strong';");
    clean();
  });

  it('catches a changed asChild branch used only by an unmodified caller', () => {
    const action = `import { Slot } from 'radix-ui';
export default function Action({ asChild = false, ...props }) {
  const Host = asChild ? Slot.Root : 'button';
  return <Host {...props} />;
}`;
    stage('src/action.tsx', action);
    stage('src/Page.tsx', `import Action from './action';
import Link from 'next/link';
export default () => <Action asChild>
  <Link href="/profile">Profile</Link>
</Action>;`);
    git('commit', '-qm', 'Delegate the host to the link');
    stage('src/action.tsx', action.replace('Slot.Root', "'a'"));
    blocked('"src/Page.tsx": 4:3 <a> inside <a>');
  });

  it('checks a polymorphic wrapper when only the unchanged caller determines its host', () => {
    const action = 'export default ({ as: Tag }) => <Tag><span /></Tag>;';
    stage('src/action.tsx', action);
    stage('src/Page.tsx', `import Action from './action';
export default () => (
  <Action as="button" />
);`);
    git('commit', '-qm', 'Use a button host');
    stage('src/action.tsx', action.replace('span', 'button'));
    blocked('"src/Page.tsx": 3:3 <button> inside <button>');
  });

  it('allows an unchanged caller violation after unrelated edits and relocated host definitions', () => {
    stage('src/action.tsx', valid);
    stage('src/Page.tsx', page);
    git('commit', '-qm', 'Add a caller with an existing violation');
    stage('src/action.tsx', '\n\n' + valid.replace('Save', 'Submit'));
    clean();
  });

  it('detects a new violation even when another one at a different call site was fixed', () => {
    stage('src/action.tsx', valid);
    stage('src/other.tsx', span);
    stage('src/Page.tsx', `import Action from './action';
import Other from './other';
export default () => <button>
  <Action />
  <Other />
</button>;`);
    git('commit', '-qm', 'Add two controls with one violation');
    stage('src/action.tsx', span);
    stage('src/other.tsx', valid);
    const result = blocked('"src/Page.tsx": 5:3 <button> inside <button>');
    expect(result).not.toContain('"src/Page.tsx": 4:3');
  });

  it('honors exclusions on unchanged callers affected by a staged component change', () => {
    stage('src/action.tsx', span);
    stage('src/Page.tsx', page);
    stage('src/ignored.tsx', page);
    git('commit', '-qm', 'Add two consumers');
    stage('rulekite.jsonc', '{"rules":{"invalid-html-nesting":{"exclude":["src/ignored.tsx"]}}}');
    stage('src/action.tsx', valid);
    expect(blocked('"src/Page.tsx": 3:3 <button> inside <button>')).not.toContain('ignored.tsx');
  });

  it('checks a staged alias change even when no script contents changed', () => {
    const config = (folder: string) => JSON.stringify({ compilerOptions: { paths: { '@/*': [folder + '/*'] } } });
    stage('tsconfig.json', config('plain'));
    stage('plain/action.tsx', span);
    stage('interactive/action.tsx', valid);
    stage('src/Page.tsx', page.replace('./action', '@/action'));
    git('commit', '-qm', 'Use the plain action');
    stage('tsconfig.json', config('interactive'));
    writeFileSync(path('tsconfig.json'), config('plain'));
    expect(blocked('"src/Page.tsx": 3:3 <button> inside <button>')).toContain('"interactive/action.tsx":');
  });

  it('rechecks a workspace import when only the package export changes', () => {
    const manifest = (file: string) => JSON.stringify({ name: '@demo/ui', exports: { './action': './' + file } });
    stage('packages/ui/package.json', manifest('text.tsx'));
    stage('packages/ui/text.tsx', span);
    stage('packages/ui/control.tsx', valid);
    stage('src/Page.tsx', page.replace('./action', '@demo/ui/action'));
    git('commit', '-qm', 'Expose the text renderer');
    stage('packages/ui/package.json', manifest('control.tsx'));
    expect(blocked('"src/Page.tsx": 3:3 <button> inside <button>')).toContain('"packages/ui/control.tsx":');
  });

  it.each(['delete', 'rename'])('detects fallback to an index module after a %s', operation => {
    stage('src/action.tsx', span);
    stage('src/action/index.tsx', valid);
    stage('src/Page.tsx', page);
    git('commit', '-qm', 'Prefer the direct module');
    git('update-index', '--force-remove', 'src/action.tsx');
    if (operation === 'rename') stage('src/label.tsx', span);
    writeFileSync(path('src/action.tsx'), span);
    expect(blocked('"src/Page.tsx": 3:3 <button> inside <button>')).toContain('"src/action/index.tsx":');
  });
});

describe('configuration and repository boundaries', () => {
  it.each(['"level":"silent"', '"options":{"cache":true}', '"aliases":{}'])(
    'rejects invalid rule configuration %s', option => {
      stage('rulekite.jsonc', '{"rules":{"invalid-html-nesting":{' + option + '}}}');
      const result = check();
      expect(result.status).toBe(2);
      expect(result.output).toContain('rules.invalid-html-nesting');
    },
  );

  it('leaves a Java-only change alone', () => {
    stage('src/Main.java', 'class Main { String sample = "<p><div /></p>"; }');
    clean();
  });

  it('does not mistake server templates or a native app for web JSX', () => {
    stage('src/handler.ts', 'const html = "<p><div /></p>";');
    stage('native/package.json', '{"dependencies":{"expo":"*"}}');
    stage('native/App.tsx', invalid);
    clean();
  });

  it('reports a shared composition once across multiple pages', () => {
    stage('button.tsx', 'export const Button = ({as: Tag, children}) => <span>{children}</span>');
    stage('panel.tsx', 'import {Button} from "./button"; export const Panel = () => <Button as="button"><button/></Button>');
    for (const name of ['First', 'Second']) {
      stage(name + '.tsx', 'import {Panel} from "./panel"; export default <Panel id="id"/>');
    }
    git('commit', '-qm', 'Add a shared panel');
    stage('button.tsx', 'export const Button = ({as: Tag, children}) => <Tag>{children}</Tag>');
    const output = blocked('"panel.tsx"');
    expect(output.match(/<button> inside <button>/g)).toHaveLength(1);
  });
});
