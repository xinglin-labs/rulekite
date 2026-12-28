type Props = Readonly<Record<string, unknown>>;

// An unknown spread can supply a missing prop. Later explicit assignments win.
// An explicit undefined here represents a value the evaluator couldn't resolve.
function flag(attrs: Props, spread: boolean, key: string): boolean | undefined {
  if (!Object.hasOwn(attrs, key)) return spread ? undefined : false;
  const value = attrs[key];
  if (value === null) return false;
  if (typeof value === 'boolean' || typeof value === 'string' || typeof value === 'number') return Boolean(value);
}

const menu = {
  Portal: '#portal', Content: 'div', Group: 'div', Label: 'div', Item: 'div', CheckboxItem: 'div',
  RadioGroup: 'div', RadioItem: 'div', ItemIndicator: 'span', Separator: 'div', Sub: '#transparent',
  SubTrigger: 'div', SubContent: 'div',
};
const dialog = {
  Root: '#transparent', Trigger: 'button', Portal: '#portal', Overlay: 'div', Content: 'div',
  Title: 'h2', Description: 'p',
};

// Radix Primitives (radix-ui 1.4.x). Model the element receiving the caller's
// children, including when mounted later. Only explicit portals reset ancestry.
// Components with context-dependent placement, e.g. NavigationMenu.Content,
// deliberately have no entry.
const primitives: Record<string, Record<string, string>> = {
  Accordion: { Root: 'div', Item: 'div', Header: 'h3', Trigger: 'button', Content: 'div' },
  AlertDialog: { ...dialog, Cancel: 'button', Action: 'button' },
  Avatar: { Root: 'span', Image: 'img', Fallback: 'span' },
  Checkbox: { Root: 'button', Indicator: 'span' },
  Collapsible: { Root: 'div', Trigger: 'button', Content: 'div' },
  ContextMenu: { ...menu, Root: '#transparent', Trigger: 'span' },
  Dialog: { ...dialog, Close: 'button' },
  Direction: { Provider: '#transparent' },
  DropdownMenu: { ...menu, Root: '#transparent', Trigger: 'button' },
  Form: { Root: 'form', Field: 'div', Label: 'label', Control: 'input', Message: 'span', Submit: 'button' },
  HoverCard: { Root: '#transparent', Trigger: 'a', Portal: '#portal', Content: 'div' },
  Label: { Root: 'label' },
  Menubar: { ...menu, Root: 'div', Menu: '#transparent', Trigger: 'button' },
  NavigationMenu: { Root: 'nav', Sub: 'div', Item: 'li', Trigger: 'button', Link: 'a' },
  Popover: { Root: '#transparent', Trigger: 'button', Portal: '#portal', Content: 'div', Close: 'button' },
  Portal: { Root: '#portal' },
  Progress: { Root: 'div', Indicator: 'div' },
  RadioGroup: { Root: 'div', Item: 'button', Indicator: 'span' },
  ScrollArea: { Root: 'div', Scrollbar: 'div', Thumb: 'div', Corner: 'div' },
  Select: {
    Root: '#transparent', Trigger: 'button', Value: 'span', Icon: 'span', Portal: '#portal',
    Content: 'div', Viewport: 'div', Group: 'div', Label: 'div', Item: 'div', ItemText: 'span',
    ItemIndicator: 'span', ScrollUpButton: 'div', ScrollDownButton: 'div', Separator: 'div',
  },
  Separator: { Root: 'div' },
  Slider: { Root: 'span', Track: 'span', Range: 'span' },
  Slot: { Root: '#slot', Slottable: '#transparent' },
  Switch: { Root: 'button', Thumb: 'span' },
  Tabs: { Root: 'div', List: 'div', Trigger: 'button', Content: 'div' },
  Toast: { Provider: '#transparent', Root: '#portal', Title: 'div', Description: 'div', Action: 'button', Close: 'button' },
  Toggle: { Root: 'button' },
  ToggleGroup: { Root: 'div', Item: 'button' },
  Toolbar: { Root: 'div', Separator: 'div', Button: 'button', Link: 'a', ToggleGroup: 'div', ToggleItem: 'button' },
  Tooltip: { Provider: '#transparent', Root: '#transparent', Trigger: 'button', Portal: '#portal', Content: 'div' },
  VisuallyHidden: { Root: 'span' },
};

// Both the aggregate package and individual modules export short and long
// names (Dialog.Trigger, Dialog.DialogTrigger, Trigger, DialogTrigger).
const radix = new Map<string, string>();
for (const [namespace, parts] of Object.entries(primitives)) {
  const pkg = '@radix-ui/react' + namespace.replace(/[A-Z]/g, c => '-' + c.toLowerCase());
  for (const [part, shape] of Object.entries(parts)) {
    const full = part === 'Root' ? namespace : namespace + part;
    const names = part === 'Slottable' ? [part] : [part, full];
    for (const name of names) {
      radix.set(pkg + ':' + name, shape);
      radix.set('radix-ui:' + namespace + '.' + name, shape);
    }
  }
}

const primitiveTags = new Set([
  'a', 'button', 'div', 'form', 'h2', 'h3', 'img', 'input', 'label', 'li', 'nav', 'ol', 'p', 'select', 'span', 'svg', 'ul',
]);

function radixShape(moduleName: string, exportName: string) {
  if (moduleName === '@radix-ui/react-primitive') {
    const tag = /^(?:Primitive|Root)\.([a-z0-9]+)$/.exec(exportName)?.[1];
    return tag && primitiveTags.has(tag) ? tag : undefined;
  }
  return radix.get(moduleName + ':' + exportName);
}

// Resolve only by the original module and export, never by a local JSX name.
export function externalComponent(
  moduleName: string, exportName: string, attrs: Props, spread: boolean,
): string | undefined {
  switch (moduleName) {
    case 'react':
      return /^(?:default\.)?(?:Fragment|StrictMode|Suspense|Profiler)$/.test(exportName) ? '#transparent' : undefined;
    case 'react/jsx-runtime':
    case 'react/jsx-dev-runtime':
      return exportName === 'Fragment' ? '#transparent' : undefined;
    case 'react-dom':
      return /^(?:default\.)?createPortal$/.test(exportName) ? '#portal' : undefined;
    case 'next/link': {
      if (exportName !== 'default') return;
      const legacy = flag(attrs, spread, 'legacyBehavior');
      return legacy === undefined ? undefined : legacy ? '#slot' : 'a';
    }
    case 'next/image':
      return exportName === 'default' ? 'img' : undefined;
    case 'next/form':
      return exportName === 'default' ? 'form' : undefined;
  }

  const shape = radixShape(moduleName, exportName);
  if (!shape || shape.startsWith('#')) return shape;
  const asChild = flag(attrs, spread, 'asChild');
  return asChild === undefined ? undefined : asChild ? '#slot' : shape;
}
