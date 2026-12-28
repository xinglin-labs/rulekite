import { describe, expect, it } from 'vitest';
import { externalComponent } from '../src/rules/invalid-html-nesting/external.js';

describe('external HTML element boundaries', () => {
  it.each([
    ['react', 'Fragment'],
    ['react', 'default.Fragment'],
    ['react', 'StrictMode'],
    ['react', 'Suspense'],
    ['react', 'Profiler'],
    ['react/jsx-runtime', 'Fragment'],
    ['react/jsx-dev-runtime', 'Fragment'],
    ['radix-ui', 'Tooltip.Provider'],
    ['radix-ui', 'Dialog.Root'],
    ['@radix-ui/react-dialog', 'Dialog'],
    ['@radix-ui/react-tooltip', 'TooltipProvider'],
    ['@radix-ui/react-dropdown-menu', 'Sub'],
    ['@radix-ui/react-slot', 'Slottable'],
  ])('preserves ancestry through %s %s', (source, name) => {
    expect(externalComponent(source, name, {}, true)).toBe('#transparent');
  });

  it.each([
    ['react-dom', 'createPortal'],
    ['react-dom', 'default.createPortal'],
    ['@radix-ui/react-portal', 'Root'],
    ['@radix-ui/react-portal', 'Portal'],
    ['@radix-ui/react-popover', 'PopoverPortal'],
    ['@radix-ui/react-dialog', 'Portal'],
    ['radix-ui', 'Portal.Root'],
    ['radix-ui', 'Tooltip.Portal'],
    ['radix-ui', 'Toast.Root'],
    ['radix-ui', 'Select.SelectPortal'],
    ['radix-ui', 'DropdownMenu.Portal'],
  ])('disconnects ancestry at %s %s', (source, name) => {
    expect(externalComponent(source, name, { asChild: true }, true)).toBe('#portal');
  });

  it.each([
    ['@radix-ui/react-slot', 'Root'],
    ['@radix-ui/react-slot', 'Slot'],
    ['radix-ui', 'Slot.Root'],
    ['radix-ui', 'Slot.Slot'],
  ])('reuses the child element for %s %s', (source, name) => {
    expect(externalComponent(source, name, {}, true)).toBe('#slot');
  });
});

describe('Radix primitive defaults', () => {
  it.each([
    ['@radix-ui/react-dialog', 'DialogTrigger', 'button'],
    ['@radix-ui/react-tooltip', 'Trigger', 'button'],
    ['@radix-ui/react-popover', 'Close', 'button'],
    ['@radix-ui/react-popover', 'Content', 'div'],
    ['@radix-ui/react-dropdown-menu', 'DropdownMenuTrigger', 'button'],
    ['@radix-ui/react-select', 'Trigger', 'button'],
    ['@radix-ui/react-select', 'SelectValue', 'span'],
    ['@radix-ui/react-accordion', 'AccordionHeader', 'h3'],
    ['@radix-ui/react-alert-dialog', 'AlertDialogCancel', 'button'],
    ['@radix-ui/react-dialog', 'Description', 'p'],
    ['@radix-ui/react-dialog', 'Title', 'h2'],
    ['@radix-ui/react-switch', 'Root', 'button'],
    ['@radix-ui/react-radio-group', 'RadioGroupItem', 'button'],
    ['@radix-ui/react-navigation-menu', 'Link', 'a'],
    ['@radix-ui/react-primitive', 'Primitive.button', 'button'],
    ['@radix-ui/react-primitive', 'Root.a', 'a'],
    ['radix-ui', 'Tooltip.Trigger', 'button'],
    ['radix-ui', 'Dialog.DialogTrigger', 'button'],
    ['radix-ui', 'Dialog.Content', 'div'],
    ['radix-ui', 'AlertDialog.Description', 'p'],
    ['radix-ui', 'DropdownMenu.Item', 'div'],
    ['radix-ui', 'Popover.Trigger', 'button'],
    ['radix-ui', 'Checkbox.Root', 'button'],
    ['radix-ui', 'Collapsible.Trigger', 'button'],
    ['radix-ui', 'HoverCard.Trigger', 'a'],
    ['radix-ui', 'Select.Item', 'div'],
    ['radix-ui', 'Select.Trigger', 'button'],
    ['radix-ui', 'ContextMenu.Trigger', 'span'],
    ['radix-ui', 'Tabs.Trigger', 'button'],
    ['radix-ui', 'Label.Root', 'label'],
    ['radix-ui', 'Form.Root', 'form'],
    ['radix-ui', 'Form.Control', 'input'],
    ['radix-ui', 'Form.Submit', 'button'],
    ['radix-ui', 'Toolbar.Link', 'a'],
    ['radix-ui', 'ToggleGroup.Item', 'button'],
    ['radix-ui', 'Toggle.Root', 'button'],
    ['radix-ui', 'Menubar.Trigger', 'button'],
    ['radix-ui', 'NavigationMenu.Trigger', 'button'],
  ])('recognizes %s %s and handles asChild', (source, name, tag) => {
    expect(externalComponent(source, name, {}, false)).toBe(tag);
    expect(externalComponent(source, name, { asChild: false }, true)).toBe(tag);
    expect(externalComponent(source, name, { asChild: true }, true)).toBe('#slot');
    expect(externalComponent(source, name, {}, true)).toBeUndefined();
    expect(externalComponent(source, name, { asChild: undefined }, false)).toBeUndefined();
  });

  it('uses JSX truthiness and preserves uncertainty for opaque values', () => {
    const shape = (asChild: unknown) => externalComponent('radix-ui', 'Tooltip.Trigger', { asChild }, false);
    expect(shape(null)).toBe('button');
    expect(shape('')).toBe('button');
    expect(shape('false')).toBe('#slot');
    expect(shape({ kind: 'unknown' })).toBeUndefined();
  });
});

describe('Next.js', () => {
  it('distinguishes the automatic Link anchor from legacy child cloning', () => {
    expect(externalComponent('next/link', 'default', {}, false)).toBe('a');
    expect(externalComponent('next/link', 'default', { asChild: true }, false)).toBe('a');
    expect(externalComponent('next/link', 'default', { legacyBehavior: true }, false)).toBe('#slot');
    expect(externalComponent('next/link', 'default', { legacyBehavior: false }, true)).toBe('a');
    expect(externalComponent('next/link', 'default', {}, true)).toBeUndefined();
    expect(externalComponent('next/link', 'default', { legacyBehavior: undefined }, false)).toBeUndefined();
  });

  it('retains fixed form and image elements through prop spreads', () => {
    expect(externalComponent('next/form', 'default', {}, true)).toBe('form');
    expect(externalComponent('next/image', 'default', {}, true)).toBe('img');
  });
});

it.each([
  ['./link', 'default'],
  ['next/navigation', 'Link'],
  ['next/link', 'Link'],
  ['react', 'createPortal'],
  ['my-dialog', 'DialogTrigger'],
  ['radix-ui', 'Trigger'],
  ['radix-ui', 'Slot.SlotSlottable'],
  ['radix-ui', 'NavigationMenu.Content'],
  ['@radix-ui/react-tooltip', 'DialogTrigger'],
  ['@radix-ui/react-tooltip', 'default'],
  ['@radix-ui/react-dialog', 'Action'],
  ['@radix-ui/react-primitive', 'Primitive.table'],
  ['@radix-ui/react-primitive', 'Primitive.button.Other'],
  ['@radix-ui/react-dialog', 'constructor'],
  ['radix-ui', '__proto__.Trigger'],
])('does not guess a shape for %s %s', (source, name) => {
  expect(externalComponent(source, name, { asChild: true }, false)).toBeUndefined();
});
