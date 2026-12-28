import { describe, expect, it } from 'vitest';
import { analyze } from '../src/rules/invalid-html-nesting/analyze.js';
import { createGraph } from '../src/rules/invalid-html-nesting/graph.js';

const ui = {
  'ui/button.tsx': `import { Slot } from '@radix-ui/react-slot';
export function Button({ asChild = false, variant, ...props }) {
  const Comp = asChild ? Slot : 'button';
  return <Comp data-variant={variant} {...props} />;
}`,
  'ui/tooltip.tsx': `import { Tooltip } from 'radix-ui';
export function TooltipTrigger({ className, ...props }) {
  return <Tooltip.Trigger className={className} {...props} />;
}`,
  'ui/index.ts': `export * from './button';
export { TooltipTrigger as Trigger } from './tooltip';`,
};

function check(source: string, modules: Record<string, string> = {}) {
  const graph = createGraph(new Map(Object.entries({ 'App.tsx': source, ...modules })));
  return [...analyze(graph, 'App.tsx').values()];
}

function expectIssue(findings: ReturnType<typeof check>, location: string, tags: string) {
  expect(findings).toHaveLength(1);
  const prefix = location + ' ' + tags + ' ';
  expect(findings[0]!.message.slice(0, prefix.length)).toBe(prefix);
  return findings[0]!;
}

describe('Radix and local wrappers', () => {
  it('reports the call site and both host definitions through a barrel and rest spreads', () => {
    const result = check(`import { Trigger, Button } from './ui';
export const App = () => (
  <Trigger>
    <Button variant="outline">Save</Button>
  </Trigger>
);`, ui);
    const issue = expectIssue(result, '4:5', '<button> inside <button>');
    expect(issue.message).toContain('"ui/tooltip.tsx":3:10 -> "ui/button.tsx":4:10');
  });

  it('forwards asChild from a wrapper and avoids inventing a second button', () => {
    expect(check(`import { Trigger, Button } from './ui';
export default <Trigger asChild><Button>Save</Button></Trigger>;`, ui)).toEqual([]);
  });

  it('preserves outer ancestry through both asChild and a local Slot', () => {
    expectIssue(check(`import { Trigger, Button } from './ui';
export default <button><Trigger asChild><Button asChild>
  <a href="/">Home</a>
</Button></Trigger></button>;`, ui), '3:3', '<a> inside <button>');
  });

  it('handles a direct Tooltip trigger around a local button with default props', () => {
    expectIssue(check(`import { Trigger as Open } from '@radix-ui/react-tooltip';
import { Button } from './ui';
export default <Open>
  <Button />
</Open>;`, ui), '4:3', '<button> inside <button>');
  });

  it('uses the final explicit asChild value after a spread', () => {
    expectIssue(check(`import * as Dialog from '@radix-ui/react-dialog';
export const App = props => <Dialog.Trigger {...props} asChild={false}>
  <button />
</Dialog.Trigger>;`), '3:3', '<button> inside <button>');
  });

  it('does not assume that asChild survives a later unknown spread', () => {
    expect(check(`import { DialogTrigger as Open } from '@radix-ui/react-dialog';
export const App = props => <Open asChild={false} {...props}><button /></Open>;`)).toEqual([]);
  });

  it('disconnects ancestry at a Radix portal but still checks its descendants', () => {
    const result = check(`import * as Dialog from '@radix-ui/react-dialog';
export default <form><Dialog.Root><Dialog.Portal>
  <Dialog.Content><form><p>
    <div />
  </p></form></Dialog.Content>
</Dialog.Portal></Dialog.Root></form>;`);
    expectIssue(result, '4:5', '<div> inside <p>');
  });

  it('recognizes the host of a namespace import re-exported by a local module', () => {
    expectIssue(check(`import { Modal } from './ui';
export default <Modal.Description>
  <section />
</Modal.Description>;`, {
      'ui.ts': "export * as Modal from '@radix-ui/react-dialog';",
    }), '3:3', '<section> inside <p>');
  });

  it('uses the props a wrapper actually renders and ignores discarded children', () => {
    const result = check(`import { Panel } from './panel';
export default <Panel title={
  <button>Help</button>
}><button>Ignored</button></Panel>;`, {
      'panel.tsx': 'export const Panel = props => <button>{props.title}</button>;',
    });
    expectIssue(result, '3:3', '<button> inside <button>');
  });
});

describe('React and Next composition', () => {
  it('follows a renamed Next Link through a local re-export and a React fragment', () => {
    expectIssue(check(`import { Navigate } from './router';
import React from 'react';
export default <Navigate href="/"><React.Fragment>
  <a href="/more">More</a>
</React.Fragment></Navigate>;`, {
      'router.ts': "export { default as Navigate } from 'next/link';",
    }), '4:3', '<a> inside <a>');
  });

  it('accepts the single child anchor rendered by legacy Next Link', () => {
    expect(check(`import Link from 'next/link';
export default <Link href="/" legacyBehavior><a>Home</a></Link>;`)).toEqual([]);
  });

  it('keeps the caller location through memo, forwardRef and a prop alias', () => {
    const result = check(`import Action from './action';
export default <Action>
  <button>Remove</button>
</Action>;`, {
      'action.tsx': `import React, { memo } from 'react';
export default memo(React.forwardRef(({ children: label }, ref) => (
  <button ref={ref}>{label}</button>
)));`,
    });
    expectIssue(result, '3:3', '<button> inside <button>');
    expect(result[0]!.message).toContain('"action.tsx":3:3 -> 3:3');
  });

  it('checks descendants of createPortal independently from the caller', () => {
    const result = check(`import { createPortal } from 'react-dom';
export default <button>{createPortal(<button>
  <button />
</button>, document.body)}</button>;`);
    expectIssue(result, '3:3', '<button> inside <button>');
  });

  it('follows a component created with an aliased React factory', () => {
    expectIssue(check(`import { createElement as h } from 'react';
import { Button } from './ui';
export default h('button', null,
  h(Button, { variant: 'outline' }, 'Save')
);`, ui), '4:3', '<button> inside <button>');
  });

  it('handles children supplied by the automatic JSX runtime', () => {
    expectIssue(check(`import { jsx } from 'react/jsx-runtime';
export default jsx('form', { children:
  jsx('form', {})
});`), '3:3', '<form> inside <form>');
  });

  it('does not infer hosts by local name or an unrelated library export', () => {
    expect(check(`import { Trigger } from 'other-ui';
import Link from './link';
const Button = ({ children }) => <span>{children}</span>;
export default <>
  <Trigger><button /></Trigger>
  <Link><a href="/">Home</a></Link>
  <Button><button /></Button>
</>;`, {
      'link.tsx': 'export default function Link(props) { return <span {...props} />; }',
    })).toEqual([]);
  });

  it('respects a function parameter shadowing an imported Next Link', () => {
    expect(check(`import Link from 'next/link';
export function App({ Link }) { return <Link><a href="/">Home</a></Link>; }`)).toEqual([]);
  });

  it('does not report an internal dependency violation at every usage site', () => {
    expect(check(`import Card from './card';
export default <><Card /><Card /></>;`, {
      'card.tsx': 'export default () => <p><div /></p>;',
    })).toEqual([]);
  });
});

describe('literal asynchronous imports', () => {
  it.each(["import { lazy as load } from 'react'", "import load from 'next/dynamic'"])(
    'follows a default component through %s without running the loader', declaration => {
      const result = check(declaration + `;
const Action = load(() => import('./action'));
export default <button><Action /></button>;`, {
        'action.tsx': 'export default () => <button />;',
      });
      expectIssue(result, '3:24', '<button> inside <button>');
    },
  );
});
