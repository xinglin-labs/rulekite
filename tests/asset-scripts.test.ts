import { describe, expect, it } from 'vitest';
import { scriptReferences as extract } from '../src/rules/asset-path-case/scripts.js';
import { parseScript } from '../src/rules/path-case/scripts.js';

function scriptReferences(path: string, source: string) {
  return extract(parseScript(path, source), path);
}

describe('static script asset references', () => {
  it('locates declaration and JSX paths at their first character with one-based positions', () => {
    const source = [
      "const file = '/icon/one.svg';",
      'const image = <Image src="/icon/two.svg" />;',
      "const next = <img src={'/icon/three.svg'} />;",
      'const usage = <Image src={file} />;',
    ].join('\r\n');
    expect(scriptReferences('component.tsx', source)).toEqual([
      { kind: 'url', value: '/icon/one.svg', line: 1, column: 15 },
      { kind: 'url', value: '/icon/two.svg', line: 2, column: 27 },
      { kind: 'url', value: '/icon/three.svg', line: 3, column: 25 },
    ]);
  });

  it('finds complete root URLs in typed data, static templates and expressions', () => {
    const source = [
      "const icons = { '/key.svg': { normal: '/icons/one.svg', hover: `/icons/two.svg` } } as const;",
      "const list = ['/three.png?rev=1#p', { nested: '/four.PNG' }] satisfies readonly unknown[];",
      "const generic = <T>(value: T) => value;",
      "const five = <string>'/five.jpg';",
      "const choose = selected ? '/six.png' : '/seven.png';",
      "const next = () => '/eight.png';",
      "function logo() { return '/nine.png'; }",
      "image.src = '/ten.gif';",
    ].join('\n');
    expect(scriptReferences('icons.ts', source).map(item => item.value)).toEqual([
      '/icons/one.svg', '/icons/two.svg', '/three.png?rev=1#p', '/four.PNG', '/five.jpg',
      '/six.png', '/seven.png', '/eight.png', '/nine.png', '/ten.gif',
    ]);
  });

  it('finds complete fallback URLs in JSX and declarations without treating fragments as assets', () => {
    const source = [
      "const image = <img src={avatar || '/avatar.svg'} />;",
      "const logo = value ?? '/logo.svg';",
      "const cover = (first ?? '/first.png') || (dark ? '/dark.png' : '/light.png');",
      "const dynamic = (avatar || '/prefix.svg') + suffix;",
      "const tail = value ?? prefix + '/end.svg';",
      "const other = format(value ?? '/argument.svg');",
    ].join('\n');
    expect(scriptReferences('profile.tsx', source).map(item => item.value)).toEqual([
      '/avatar.svg', '/logo.svg', '/first.png', '/dark.png', '/light.png',
    ]);
  });

  it('checks complete URLs returned by logical branches and destructuring defaults', () => {
    const source = [
      "const image = <img src={ok && '/avatar.svg' || '/fallback.svg'} />;",
      "function Icon({ src = '/icon.svg' }) { return <img src={src} /> }",
      "const Avatar = ({ nested: { path = '/nested.svg' } }) => <img src={path}/>;",
      "const [first = '/first.png'] = images;",
      "({ link = '/assigned.png' } = props);",
      "const test = '/test.svg' && suffix;",
      "const dynamic = (ok && '/prefix.svg') + suffix;",
      "const partial = (src = '/partial.svg' + suffix) => src;",
      "const text = format(ok && '/argument.svg');",
    ].join('\n');
    expect(scriptReferences('avatar.tsx', source).map(item => item.value)).toEqual([
      '/avatar.svg', '/fallback.svg', '/icon.svg', '/nested.svg', '/first.png', '/assigned.png',
    ]);
  });

  it('checks runtime constants in TypeScript namespaces and skips ambient declarations and types', () => {
    const source = [
      'namespace Branding {',
      "  export type Logo = '/type.svg';",
      "  export const logo = '/logo.svg';",
      '}',
      "namespace Branding.Dark { export const logo = image ?? '/dark.svg'; }",
      "declare namespace Ambient { const logo = '/ambient.svg'; }",
    ].join('\n');
    expect(scriptReferences('branding.ts', source).map(item => item.value)).toEqual(['/logo.svg', '/dark.svg']);
  });

  it('distinguishes static import specifiers from browser URLs', () => {
    const source = [
      "import { Icon } from '@/icons/Logo.svg';",
      "import './Side.png';",
      "import type Picture from './type.png';",
      "const lazy = import('/dynamic.svg');",
      "const alias = '@/icons/Logo.svg';",
      "const local = <img src='./relative.svg' />;",
    ].join('\n');
    expect(scriptReferences('a.tsx', source)).toEqual([
      { kind: 'import', value: '@/icons/Logo.svg', line: 1, column: 23 },
      { kind: 'import', value: './Side.png', line: 2, column: 9 },
    ]);
  });

  it('skips comments, type and key strings, unresolved expressions and unrelated text', () => {
    const source = [
      "// const image = '/comment.svg';",
      "/* const icon = '/comment.svg'; */",
      "type Icon = '/type.png';",
      "const dict = { ['/key.png']: value, '/another.png': value };",
      "const unknown = '/partial.png' + suffix;",
      "const tail = prefix + '/end.jpg';",
      "const dynamic = `/first.png${suffix}`;",
      "const tagged = tag`/styled.png`;",
      "const other = ['//cdn.example/a.png', 'https://example.com/a.png', 'data:image', 'some /text.png'];",
      "const embedded = <div className=\"bg-[url('/asset.png')]\" />;",
      "const style = { backgroundImage: \"url('/other.png')\" };",
    ].join('\n');
    expect(scriptReferences('a.tsx', source)).toEqual([]);
  });

  it.each(['.js', '.JSX', '.tsx'])('allows JSX in %s', extension => {
    const result = scriptReferences('a' + extension, 'export default () => <img src="/logo.png"/>');
    expect(result.map(item => item.value)).toEqual(['/logo.png']);
  });

  it('reports syntax errors to the caller', () => {
    expect(() => scriptReferences('broken.tsx', 'const value = <Broken')).toThrow();
  });
});
