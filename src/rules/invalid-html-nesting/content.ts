// HTML categories and parent constraints: https://html.spec.whatwg.org/multipage/indices.html#elements-3
export interface ElementInfo {
  tag: string;
  // null means absent. An unknown value or a later spread cannot prove attribute presence.
  attrs: Readonly<Record<string, string | boolean | number | null | undefined>>;
  spread?: boolean;
}

interface Violation {
  ancestor: number;
  kind: string;
  reason: string;
  fix: string;
}

function names(list: string) {
  return new Set(list.split(' '));
}

const empty = names('area base br col embed hr iframe img input link meta source selectedcontent track wbr');
const textOnly = names('title textarea script style rp');
const headings = names('h1 h2 h3 h4 h5 h6 hgroup');
const sections = names('article aside nav section header footer');
const interactive = names('button details embed iframe label select textarea');
const media = names('audio video');
const labelable = names('button meter output progress select textarea');
const canvasInputs = names('checkbox radio button submit reset image');
const noSelf = names('a form label dfn meter progress noscript');
const transparent = names('a audio video object canvas del ins map slot noscript');
const phrasingParents = names(
  'abbr b bdi bdo button cite code data datalist dfn em h1 h2 h3 h4 h5 h6 i kbd label legend mark meter ' +
  'output p pre progress q rt ruby s samp small span strong sub summary sup time u var',
);
const nonPhrasing = names(
  'address article aside blockquote details dialog div dl fieldset figure footer form h1 h2 h3 h4 h5 h6 ' +
  'header hgroup hr main menu nav ol p pre search section table ul',
);
const tableStructure = names('table thead tbody tfoot tr colgroup');
const allowedChildren = new Map<string, Set<string>>([
  ['html', names('head body')],
  ['head', names('base title link meta style noscript script template')],
  ['hgroup', names('p h1 h2 h3 h4 h5 h6 script template')],
  ...['ol', 'ul', 'menu'].map(tag => [tag, names('li script template')] as const),
  ['dl', names('dt dd div script template')],
  ['picture', names('source img script template')],
  ['table', names('caption colgroup thead tbody tfoot script template')],
  ['colgroup', names('col template')],
  ...['thead', 'tbody', 'tfoot'].map(tag => [tag, names('tr script template')] as const),
  ['tr', names('td th script template')],
  ['select', names('button option optgroup hr div noscript script template')],
  ['optgroup', names('legend option div noscript script template')],
]);

const requiredParents = new Map<string, Set<string>>([
  ['head', names('html')], ['body', names('html')], ['base', names('head')],
  ['li', names('ul ol menu')], ['summary', names('details')], ['figcaption', names('figure')],
  ['legend', names('fieldset optgroup')], ['rt', names('ruby')], ['rp', names('ruby')],
  ['source', names('picture audio video')], ['track', media],
  ['col', names('colgroup')], ['tr', names('thead tbody tfoot')],
  ['td', names('tr')], ['th', names('tr')],
  ...['caption', 'colgroup', 'thead', 'tbody', 'tfoot'].map(tag => [tag, names('table')] as const),
]);

function restrictsFocus({ tag }: ElementInfo, index: number, ancestors: readonly ElementInfo[]) {
  return tag === 'button' || tag === 'a' || tag === 'option' ||
    (tag === 'legend' && ancestors[index - 1]?.tag === 'optgroup');
}

// During JSX parsing only the host is known. Rendering can also rule out irrelevant ancestors.
export function usesHostAttribute(tag: string, key: string, ancestors?: readonly ElementInfo[]) {
  switch (key.toLowerCase()) {
    case 'tabindex': return !tag.startsWith('#') && (!ancestors || ancestors.some(restrictsFocus));
    case 'id': return (tag === 'input' || labelable.has(tag)) && (!ancestors || ancestors.some(a => a.tag === 'label'));
    case 'for': case 'htmlfor': return tag === 'label';
    case 'href': return tag === 'a';
    case 'type': return tag === 'input';
    case 'controls': return tag === 'img' || media.has(tag);
    case 'usemap': return tag === 'img';
    case 'src': return media.has(tag);
    case 'datetime': return tag === 'time';
    case 'span': return tag === 'colgroup';
    case 'multiple': case 'size': return tag === 'select';
    case 'label': case 'value': return tag === 'option';
    default: return false;
  }
}

function attribute(node: ElementInfo, name: string) {
  return Object.hasOwn(node.attrs, name) ? node.attrs[name] : node.spread ? undefined : null;
}

function present(node: ElementInfo, name: string): boolean {
  const value = attribute(node, name);
  return typeof value === 'string' || typeof value === 'number';
}

function isInteractive(node: ElementInfo) {
  if (node.tag === 'a') return present(node, 'href');
  if (node.tag === 'img' && present(node, 'usemap')) return true;
  if (node.tag === 'img' || media.has(node.tag)) {
    const value = attribute(node, 'controls');
    return !!value;
  }
  if (node.tag === 'input') {
    const type = attribute(node, 'type');
    return type !== undefined && String(type).toLowerCase() !== 'hidden';
  }
  return interactive.has(node.tag);
}

function disallowedInCanvas(child: ElementInfo) {
  if (!isInteractive(child) || ['a', 'button'].includes(child.tag)) return false;
  if (child.tag === 'img') return attribute(child, 'usemap') === null;
  if (child.tag === 'input') return !canvasInputs.has(String(attribute(child, 'type')).toLowerCase());
  if (child.tag === 'select') {
    const multiple = attribute(child, 'multiple');
    return multiple !== undefined && !multiple && Number(attribute(child, 'size')) <= 1;
  }
  return true;
}

function descendant(
  ancestors: readonly ElementInfo[], index: number, child: ElementInfo,
): Violation | undefined {
  const outer = ancestors[index]!;
  const tag = outer.tag;
  const inner = child.tag;
  const issue = (kind: string, reason: string, fix: string) => ({ ancestor: index, kind, reason, fix });
  if (tag === inner && noSelf.has(tag)) {
    return issue('self', `A <${tag}> element cannot contain another <${tag}>.`, 'Separate them into siblings.');
  }

  if (restrictsFocus(outer, index, ancestors)) {
    if (isInteractive(child)) {
      return issue('interactive', 'Interactive descendants are not allowed here.', 'Move the control outside or use one control.');
    }
    if (present(child, 'tabindex')) {
      return issue('tabindex', 'Descendants cannot specify tabIndex, even -1.', 'Remove tabIndex or move the focus target outside.');
    }
  }
  if (tag === 'option' && (inner === 'datalist' || inner === 'object')) {
    return issue('option-descendant', 'Options cannot contain this element.', 'Use a text label for the option.');
  }
  if (tag === 'canvas' && disallowedInCanvas(child)) {
    return issue('canvas-interactive', 'This control is not allowed in canvas fallback content.', 'Move the control outside the canvas.');
  }
  if (tag === 'label' && (labelable.has(inner) || (inner === 'input' && isInteractive(child)))) {
    const target = attribute(outer, Object.hasOwn(outer.attrs, 'htmlfor') ? 'htmlfor' : 'for');
    const id = attribute(child, 'id');
    if (typeof target === 'string' && id !== undefined && (id === null || String(id) !== target)) {
      return issue('label-target', 'The label targets a different control.', 'Match htmlFor to the nested control id or move it outside.');
    }
  }
  if ((tag === 'header' || tag === 'footer') && (inner === 'header' || inner === 'footer')) {
    return issue('nested-header', 'Headers and footers cannot contain headers or footers.', 'Use a <div> for the inner group.');
  }
  if ((tag === 'address' || tag === 'dt' || tag === 'th') &&
      (sections.has(inner) || headings.has(inner) || (tag === 'address' && inner === 'address'))) {
    return issue('section', `This element is forbidden inside <${tag}>.`, 'Move the section or heading outside.');
  }
  if (tag === 'caption' && inner === 'table') {
    return issue('caption-table', 'A table caption cannot contain a table.', 'Move the nested table outside the caption.');
  }
  if (media.has(tag) && media.has(inner)) {
    return issue('media', 'Media elements cannot contain other media elements.', 'Use sibling players or <source> elements.');
  }
  if (inner === 'main' && !['html', 'body', 'form', 'div'].includes(tag) && !tag.includes('-')) {
    return issue('main-ancestor', 'The main landmark has a restricted ancestor chain.', 'Place <main> directly under <body> or a top-level <div>.');
  }
}

function structural(
  ancestors: readonly ElementInfo[], child: ElementInfo, index: number,
): Violation | undefined {
  const parent = ancestors[index]!;
  const tag = parent.tag;
  const outer = ancestors[index - 1]?.tag;
  const inner = child.tag;
  const issue = (kind: string, reason: string, fix: string) => ({ ancestor: index, kind, reason, fix });

  // Inter-element ASCII whitespace is ignored when checking the HTML content model.
  if (inner === '#space') return;
  if (tableStructure.has(tag) && inner === '#text') {
    return issue('table-text', 'Text here can change the parsed table tree.', 'Remove the text or put it inside a table cell.');
  }
  if (tag === 'table' && (inner === 'tr' || inner === 'col')) {
    const group = inner === 'tr' ? 'tbody' : 'colgroup';
    return issue('implied-group', `HTML parsing inserts an implicit <${group}>.`, `Wrap <${inner}> in an explicit <${group}>.`);
  }

  if (tag === 'time' && attribute(parent, 'datetime') === null && inner !== '#text') {
    return issue('time-content', 'A time element without dateTime requires plain text.', 'Set dateTime or remove the child markup.');
  }
  if (tag === 'noscript' && outer === 'head' && !['link', 'meta', 'style'].includes(inner)) {
    return issue('head-fallback', 'A head fallback only accepts link, meta, or style.', 'Move other fallback content to the body.');
  }
  if (tag === 'div' && outer === 'dl') {
    if (!['dt', 'dd', 'script', 'template'].includes(inner)) {
      return issue('description-group', 'A group in a description list must contain terms and descriptions.', 'Use <dt> and <dd>.');
    }
    return;
  }
  if ((inner === 'dd' || inner === 'dt') && tag !== 'dl' && !(tag === 'div' && index === 0)) {
    return issue('description-item', 'A description list item requires a <dl>.', 'Put it in a <dl> directly or in a <div> group within it.');
  }
  if (tag === 'colgroup' && present(parent, 'span') && inner === 'col') {
    return issue('column-span', 'A column group with span cannot contain columns.', 'Remove span or the child columns.');
  }
  if (media.has(tag) && inner === 'source' && present(parent, 'src')) {
    return issue('media-source', 'A player with src cannot contain <source>.', 'Remove src from the player or remove the nested source.');
  }
  if (inner === 'html') return issue('nested-html', 'Only the document root can be <html>.', 'Remove the nested document shell.');
  const parents = requiredParents.get(inner);
  if (parents && !parents.has(tag)) {
    return issue('required-parent', `<${inner}> requires a different parent.`, 'Put it directly inside ' + tags(parents) + '.');
  }
  const children = allowedChildren.get(tag);
  if (children && !children.has(inner)) {
    return issue('restricted-child', `<${tag}> has a restricted child model.`, 'Use ' + tags(children) + ' here.');
  }
}

function tags(options: Set<string>) {
  return Array.from(options, tag => '<' + tag + '>').join(' or ');
}

function selectContent(
  ancestors: readonly ElementInfo[], child: ElementInfo, index: number,
): Violation | undefined {
  const parent = ancestors[index]!;
  const tag = parent.tag;
  const inner = child.tag;
  const issue = (kind: string, reason: string, fix: string) => ({ ancestor: index, kind, reason, fix });

  // In a customizable select, a div can group options without changing their content model.
  let group = index;
  while (ancestors[group]?.tag === 'div') group--;
  const groupTag = ancestors[group]?.tag;
  if (groupTag === 'select' || groupTag === 'optgroup') {
    if (inner === 'button' && tag === 'select') {
      if (!!attribute(parent, 'multiple') || Number(attribute(parent, 'size')) > 1) {
        return issue('select-button', 'Only a drop-down select may contain a button.', 'Remove the button from this list box.');
      }
    } else if ((inner === 'legend' && tag !== 'optgroup') || inner === 'button' ||
        (!allowedChildren.get(groupTag)!.has(inner) && inner !== '#space')) {
      return issue('select-group', 'Select groups must contain option content.', 'Use <option> for each choice.');
    }
  } else if ((inner === 'optgroup' || (inner === 'option' && tag !== 'datalist')) && group >= 0) {
    return issue('choice-parent', 'This choice has no valid parent.', 'Put choices in a <select> or an <option> in a <datalist>.');
  }
  if (inner === 'selectedcontent') {
    const button = ancestors.findLastIndex(a => a.tag === 'button');
    if (button > 0 && ancestors[button - 1]?.tag !== 'select') {
      return issue('selected-content', 'The button is not a child of a select.', 'Place selectedcontent in the select trigger button.');
    }
  }
  if (tag === 'option') {
    if (present(parent, 'label') && present(parent, 'value') && inner !== '#space') {
      return issue('option-empty', 'An option with both label and value must be empty.', 'Remove its children or its label attribute.');
    }
    if (inner !== '#text' && inner !== '#space') {
      if (present(parent, 'label') || ancestors.some(a => a.tag === 'datalist') ||
          (inner !== 'div' && nonPhrasing.has(inner))) {
        return issue('option-child', 'The option does not allow this child.', 'Use a text label.');
      }
      // Earlier Firefox and WebKit parsers can discard markup inside a select option.
      if (ancestors.some(a => a.tag === 'select')) {
        return issue('option-hydration', 'Older select parsers can drop option markup during hydration.', 'Use plain text for the option.');
      }
    }
  }
}

export function invalidNesting(ancestors: readonly ElementInfo[], child: ElementInfo): Violation | undefined {
  const index = ancestors.length - 1;
  const parent = ancestors[index];
  if (!parent || parent.tag === 'template') return;
  const tag = child.tag;
  if (empty.has(parent.tag)) {
    return { ancestor: index, kind: 'void', reason: 'This element cannot have children.', fix: 'Move the content outside the element.' };
  }
  if (textOnly.has(parent.tag) && tag !== '#text' && tag !== '#space') {
    return { ancestor: index, kind: 'text-only', reason: 'Only text is allowed here.', fix: 'Replace this child with plain text.' };
  }
  // React may hoist metadata into head, so a JSX parent is not proof of its final location.
  if (tag === 'title' || tag === 'meta' || tag === 'link') return;
  let container = index;
  for (let i = index; i >= 0 && ancestors[i]!.tag !== 'template'; i--) {
    const violation = descendant(ancestors, i, child);
    if (violation) return violation;
    if (i === container && transparent.has(ancestors[i]!.tag)) container--;
  }
  const direct = structural(ancestors, child, index) ?? selectContent(ancestors, child, index);
  if (direct) return direct;
  const enclosing = ancestors[container]?.tag;
  if (!enclosing || !nonPhrasing.has(tag) || !phrasingParents.has(enclosing)) return;
  if ((enclosing === 'summary' || enclosing === 'legend') && headings.has(tag) && index === container &&
      !(enclosing === 'legend' && ancestors[container - 1]?.tag === 'optgroup')) return;
  return {
    ancestor: container, kind: 'phrasing',
    reason: `<${enclosing}> only accepts phrasing content here.`,
    fix: 'Use a <span> for inline content or move the block outside.',
  };
}
