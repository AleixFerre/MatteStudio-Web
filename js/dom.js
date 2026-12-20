// Tiny DOM helpers. Text always goes in as text nodes: nothing from the API is ever parsed as HTML.

/**
 * h('a', { href: '#/', class: 'card' }, 'text', otherNode)
 * Attributes: `class`, `dataset` (object), `on` (object of event listeners), anything else via setAttribute.
 * Children: strings/numbers become text, null/false are skipped, arrays are flattened.
 */
export function h(tag, attrs, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs || {})) {
    if (value == null || value === false) continue;
    if (name === 'class') node.className = value;
    else if (name === 'dataset') Object.assign(node.dataset, value);
    else if (name === 'on') for (const [type, fn] of Object.entries(value)) node.addEventListener(type, fn);
    else node.setAttribute(name, value === true ? '' : String(value));
  }
  append(node, children);
  return node;
}

function append(node, children) {
  for (const child of children) {
    if (child == null || child === false) continue;
    if (Array.isArray(child)) append(node, child);
    else node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

/** Saves a Blob as a file with the browser's normal download. */
export function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = h('a', { href: url, download: filename, hidden: true });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** A safe file name for a scene: its title in plain ASCII, or its id. */
export function matteFileName(scene) {
  const slug = String(scene.title || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase()
    .slice(0, 60);
  const safeId = String(scene.id || 'scene').replace(/[^A-Za-z0-9-]/g, '');
  return `${slug || safeId || 'scene'}.matte`;
}

/** A spinner plus a text, for loading states. */
export function loading(text) {
  return h('p', { class: 'state state-loading' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), text);
}
