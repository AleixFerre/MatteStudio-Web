// Small DOM helpers for the page scripts. Text always goes in as text nodes: nothing from the API is ever
// parsed as HTML (no innerHTML anywhere in the site).

export type Child = Node | string | number | null | undefined | false | Child[];
type Attrs = Record<string, string | number | boolean | null | undefined>;

/**
 * h('a', { href: '…', class: 'card' }, 'text', otherNode)
 * Attributes are set with setAttribute (`true` = present, null/false = left out).
 * Children: strings/numbers become text, null/false are skipped, arrays are flattened.
 */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs?: Attrs | null, ...children: Child[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs ?? {})) {
    if (value == null || value === false) continue;
    node.setAttribute(name, value === true ? '' : String(value));
  }
  append(node, children);
  return node;
}

function append(node: Node, children: Child[]): void {
  for (const child of children) {
    if (child == null || child === false) continue;
    if (Array.isArray(child)) append(node, child);
    else node.appendChild(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

/** The element with this id; throws if the page doesn't have it (a bug in the page, not in the data). */
export function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing #${id}`);
  return node as T;
}

/** A copy of a <template>'s first element. */
export function fromTemplate<T extends HTMLElement = HTMLElement>(id: string): T {
  const template = byId<HTMLTemplateElement>(id);
  const node = template.content.firstElementChild;
  if (!node) throw new Error(`Empty template #${id}`);
  return node.cloneNode(true) as T;
}

/** The element matching `selector` inside `root`; throws if it isn't there. */
export function part<T extends Element = HTMLElement>(root: ParentNode, selector: string): T {
  const node = root.querySelector<T>(selector);
  if (!node) throw new Error(`Missing ${selector}`);
  return node;
}

/** Saves a Blob as a file with the browser's normal download. */
export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = h('a', { href: url, download: filename, hidden: true });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** A spinner plus a text, for loading states. */
export function loading(text: string): HTMLElement {
  return h('p', { class: 'state state-loading' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), text);
}

/** Disables the buttons and inputs of a container while something runs. */
export function setBusy(container: HTMLElement, busy: boolean): void {
  container.setAttribute('aria-busy', String(busy));
  for (const control of container.querySelectorAll<HTMLButtonElement | HTMLInputElement>('button, input')) {
    control.disabled = busy;
  }
}
