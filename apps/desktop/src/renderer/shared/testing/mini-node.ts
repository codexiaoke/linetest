export interface MiniNode {
  nodeType: number;
  nodeName: string;
  tagName: string;
  namespaceURI: string;
  ownerDocument: MiniDocument | null;
  parentNode: MiniNode | null;
  childNodes: MiniNode[];
  style: Record<string, string>;
  attributes: Map<string, string>;
  nodeValue: string;
  readonly firstChild: MiniNode | null;
  readonly nextSibling: MiniNode | null;
  textContent: string;
  appendChild: (child: MiniNode) => MiniNode;
  removeChild: (child: MiniNode) => MiniNode;
  insertBefore: (child: MiniNode, before: MiniNode | null) => MiniNode;
  setAttribute: (name: string, value: string) => void;
  removeAttribute: (name: string) => void;
  load?: () => void;
  addEventListener: (type: string, listen: (event: object) => void) => void;
  removeEventListener: () => void;
  contains: (other: MiniNode | null) => boolean;
}

export interface MiniDocument {
  nodeType: number;
  nodeName: string;
  defaultView: object | null;
  documentElement: MiniNode | null;
  body: MiniNode | null;
  activeElement: MiniNode | null;
  createElement: (tag: string) => MiniNode | object;
  createTextNode: (text: string) => MiniNode;
  createComment: (text: string) => MiniNode;
  addEventListener: () => void;
  removeEventListener: () => void;
}

export function createMiniNode(tag: string, nodeType: number, doc: MiniDocument | null): MiniNode {
  const node: MiniNode = {
    nodeType,
    nodeName: tag.toUpperCase(),
    tagName: tag.toUpperCase(),
    namespaceURI: 'http://www.w3.org/1999/xhtml',
    ownerDocument: doc,
    parentNode: null,
    childNodes: [],
    style: {},
    attributes: new Map(),
    nodeValue: '',
    get firstChild() {
      return node.childNodes[0] ?? null;
    },
    get nextSibling() {
      if (!node.parentNode) return null;
      const index = node.parentNode.childNodes.indexOf(node);
      return index >= 0 ? (node.parentNode.childNodes[index + 1] ?? null) : null;
    },
    get textContent() {
      return node.nodeType === 3
        ? node.nodeValue
        : node.childNodes.map((child) => child.textContent).join('');
    },
    set textContent(value: string) {
      if (node.nodeType === 3) {
        node.nodeValue = String(value);
      } else {
        node.childNodes = value ? [createMiniText(String(value), node.ownerDocument)] : [];
      }
    },
    appendChild(child: MiniNode) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = node;
      node.childNodes.push(child);
      return child;
    },
    removeChild(child: MiniNode) {
      const index = node.childNodes.indexOf(child);
      if (index >= 0) {
        node.childNodes.splice(index, 1);
        child.parentNode = null;
      }
      return child;
    },
    insertBefore(child: MiniNode, before: MiniNode | null) {
      if (!before) return node.appendChild(child);
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = node;
      const index = node.childNodes.indexOf(before);
      node.childNodes.splice(index >= 0 ? index : node.childNodes.length, 0, child);
      return child;
    },
    setAttribute(name: string, value: string) {
      node.attributes.set(name, String(value));
    },
    removeAttribute(name: string) {
      node.attributes.delete(name);
    },
    addEventListener(type, listen) {
      if (type === 'load') node.load = () => listen({ type, target: node });
    },
    removeEventListener() {},
    contains(other: MiniNode | null) {
      let current = other;
      while (current) {
        if (current === node) return true;
        current = current.parentNode;
      }
      return false;
    },
  };
  return node;
}

export function createMiniText(text: string, doc: MiniDocument | null): MiniNode {
  const node = createMiniNode('#text', 3, doc);
  node.nodeValue = text;
  return node;
}
