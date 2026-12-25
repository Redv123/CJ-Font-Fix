import { afterEach, describe, expect, it, vi } from "vitest";
import { UpdateQueue } from "../src/page/update-queue";

class TestNode {
  static readonly TEXT_NODE = 3;
  readonly nodeType = 1;
  parentElement: TestElement | null = null;
  readonly childNodes: TestNode[] = [];
  isConnected = true;
  root: object | null = null;

  get firstChild(): TestNode | null {
    return this.childNodes[0] || null;
  }

  getRootNode(): object {
    return this.root || document;
  }
}

class TestElement extends TestNode {
  shadowRoot: null = null;

  closest(): null { return null; }

  matches(): boolean { return false; }

  contains(node: TestNode): boolean {
    let current: TestNode | null = node;
    while (current) {
      if (current === this) return true;
      current = current.parentElement;
    }
    return false;
  }
}
class TestHTMLElement extends TestElement {}
class TestShadowRoot {
  constructor(readonly host: TestHTMLElement) {}
}

function browserTree(): TestHTMLElement {
  const body = new TestHTMLElement();
  const documentStub = {
    body,
    contains(element: TestElement): boolean {
      let current: TestElement | null = element;
      while (current) {
        if (current === body) return true;
        current = current.parentElement;
      }
      return false;
    }
  };
  Object.assign(body, { root: documentStub });
  Object.assign(body, { contains: documentStub.contains });
  vi.stubGlobal("Node", TestNode);
  vi.stubGlobal("Element", TestElement);
  vi.stubGlobal("HTMLElement", TestHTMLElement);
  vi.stubGlobal("ShadowRoot", TestShadowRoot);
  vi.stubGlobal("document", documentStub);
  return body;
}

function childOf(parent: TestHTMLElement): TestHTMLElement {
  const child = new TestHTMLElement();
  child.parentElement = parent;
  parent.childNodes.push(child);
  child.root = parent.root;
  return child;
}

function queueRoot(queue: UpdateQueue, element: TestHTMLElement): void {
  queue.queueRoot(element as unknown as Node);
}

function queueElement(queue: UpdateQueue, element: TestHTMLElement): void {
  queue.queueElement(element as unknown as Node);
}

afterEach(() => vi.unstubAllGlobals());

function installWalker(): void {
  vi.stubGlobal("NodeFilter", {
    SHOW_ALL: -1, SHOW_ELEMENT: 1, SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2, FILTER_SKIP: 3
  });
  vi.stubGlobal("HTMLInputElement", class {});
  vi.stubGlobal("HTMLTextAreaElement", class {});
  Object.assign(document, {
    createTreeWalker(root: TestNode, _show: number, filter?: { acceptNode(node: TestNode): number }) {
      const pending = [...root.childNodes].reverse();
      return { nextNode: () => {
        for (let node = pending.pop(); node; node = pending.pop()) {
          pending.push(...[...node.childNodes].reverse());
          if (!filter || filter.acceptNode(node) === 1) return node;
        }
        return null;
      } };
    }
  });
}

describe("small updates after interaction", () => {
  const addText = (owner: TestHTMLElement, value: string) => {
    const text = Object.assign(new TestNode(), { nodeType: 3, nodeValue: value, parentElement: owner });
    owner.childNodes.push(text);
    return text;
  };
  const addRoot = (queue: UpdateQueue, element: TestHTMLElement) => queue.queueRoot(element as unknown as Node, true);

  it("takes every new text owner regardless of size without queuing the same subtree again", () => {
    const body = browserTree();
    installWalker();
    const container = childOf(body);
    const paragraphs = Array.from({ length: 300 }, () => childOf(container));
    for (const paragraph of paragraphs) addText(paragraph, "文".repeat(100));
    const queue = new UpdateQueue();
    queue.consume();
    addRoot(queue, container);
    expect(queue.takeNewTextOwners(() => false, false)).toEqual(paragraphs);
    expect(queue.takeNewTextOwners(() => false, false)).toEqual([]);
    expect(queue.consume().roots).toEqual([]);
  });

  it("keeps the scan when mixed detection or managed content can change the result", () => {
    const body = browserTree();
    installWalker();
    const parent = childOf(body);
    const container = childOf(parent);
    const known = childOf(container);
    const fresh = childOf(container);
    addText(known, "已经修正的回复");
    addText(fresh, "新的中文回复");
    const queue = new UpdateQueue();
    queue.consume();
    addRoot(queue, container);
    expect(queue.takeNewTextOwners(() => false, true)).toEqual([known, fresh]);
    expect(queue.consume().roots).toEqual([container]);
    for (const managed of [known, parent]) {
      addRoot(queue, container);
      queue.takeNewTextOwners((element) => element === managed as unknown as HTMLElement, false);
      expect(queue.consume().roots).toEqual([container]);
    }
    queue.queueElement(fresh as unknown as Node, true);
    queue.takeNewTextOwners((element) => element === parent as unknown as HTMLElement, false);
    expect(queue.consume().elements).toEqual([fresh]);
  });

  it("takes fresh direct text without consuming surrounding updates", () => {
    const body = browserTree();
    installWalker();
    const paragraph = childOf(body);
    addText(paragraph, "新しい返信です");
    const unrelated = childOf(body);
    const queue = new UpdateQueue();
    queue.consume();
    queueRoot(queue, unrelated);
    queue.queueElement(paragraph as unknown as Node, true);
    expect(queue.takeNewTextOwners(() => false, false)).toEqual([paragraph]);
    expect(queue.consume()).toMatchObject({ roots: [unrelated], elements: [] });
  });

  it("skips English, managed, and removed new text", () => {
    const body = browserTree();
    installWalker();
    const paragraph = childOf(body);
    const text = addText(paragraph, "English text");
    const queue = new UpdateQueue();
    queue.consume();
    addRoot(queue, paragraph);
    expect(queue.takeNewTextOwners(() => false, false)).toEqual([]);
    text.nodeValue = "新的中文回复";
    addRoot(queue, paragraph);
    expect(queue.takeNewTextOwners(() => true, false)).toEqual([]);
    addRoot(queue, paragraph);
    paragraph.isConnected = false;
    expect(queue.takeNewTextOwners(() => false, false)).toEqual([]);
  });

  it("still offers new text while a full scan or language detection is pending", () => {
    const body = browserTree();
    installWalker();
    const before = childOf(body);
    const after = childOf(body);
    addText(before, "扫描请求之前的回复");
    addText(after, "扫描请求之后的回复");
    const queue = new UpdateQueue();
    queue.consume();
    addRoot(queue, before);
    queue.requestFullScan(true);
    addRoot(queue, after);
    expect(queue.takeNewTextOwners(() => false, false)).toEqual([before, after]);
    expect(queue.consume()).toEqual({ fullScan: true, redetectLanguage: true, roots: [], elements: [] });
  });

  it("requires a local update with no pending language detection", () => {
    const body = browserTree();
    installWalker();
    const paragraph = childOf(body);
    paragraph.childNodes.push(Object.assign(new TestNode(), { nodeType: 3, nodeValue: "新增中文" }));
    const queue = new UpdateQueue();
    expect(queue.isSmallLocalUpdate()).toBe(false);
    queue.consume();
    expect(queue.isSmallLocalUpdate()).toBe(false);
    queueRoot(queue, paragraph);
    expect(queue.isSmallLocalUpdate()).toBe(true);
    queue.requestLanguageDetection();
    expect(queue.isSmallLocalUpdate()).toBe(false);
    expect(queue.consume()).toMatchObject({ redetectLanguage: true, roots: [paragraph] });
  });

  it("counts overlapping queued regions once, matching the scan that will run", () => {
    const body = browserTree();
    installWalker();
    const queue = new UpdateQueue();
    queue.consume();
    const outer = childOf(body);
    let parent = outer;
    for (let i = 0; i < 8; i++) {
      queueRoot(queue, parent);
      parent = childOf(parent);
    }
    for (let i = 0; i < 30; i++) {
      const child = childOf(parent);
      child.childNodes.push(Object.assign(new TestNode(), { nodeType: 3, nodeValue: "文".repeat(200) }));
      queueRoot(queue, child);
      queueElement(queue, child);
    }
    expect(queue.isSmallLocalUpdate()).toBe(true);
    expect(queue.consume()).toMatchObject({ roots: [outer], elements: [] });
  });

  it("leaves oversized updates queued for normal batching", () => {
    const body = browserTree();
    installWalker();
    const queue = new UpdateQueue();
    queue.consume();
    const large = childOf(body);
    large.childNodes.push(Object.assign(new TestNode(), { nodeType: 3, nodeValue: "中文" }));
    for (let i = 0; i < 129; i++) childOf(large);
    queueRoot(queue, large);
    expect(queue.isSmallLocalUpdate()).toBe(false);
    expect(queue.consume().roots).toEqual([large]);
    const long = childOf(body);
    long.childNodes.push(Object.assign(new TestNode(), { nodeType: 3, nodeValue: "文".repeat(10001) }));
    queueElement(queue, long);
    expect(queue.isSmallLocalUpdate()).toBe(false);
    expect(queue.consume().elements).toEqual([long]);
  });

  it("leaves pure English updates queued for normal batching", () => {
    const body = browserTree();
    installWalker();
    const paragraph = childOf(body);
    paragraph.childNodes.push(Object.assign(new TestNode(), { nodeType: 3, nodeValue: "An English description" }));
    const queue = new UpdateQueue();
    queue.consume();
    queueRoot(queue, paragraph);
    expect(queue.isSmallLocalUpdate()).toBe(false);
    expect(queue.consume().roots).toEqual([paragraph]);
  });

  it("takes small clicked content without consuming unrelated or ancestor invalidations", () => {
    const body = browserTree();
    installWalker();
    const widget = childOf(body);
    const button = childOf(widget);
    const content = childOf(widget);
    content.childNodes.push(Object.assign(new TestNode(), { nodeType: 3, nodeValue: "新增中文" }));
    const unrelated = childOf(body);
    const queue = new UpdateQueue();
    queue.consume();
    queueRoot(queue, widget);
    const pending = Array.from({ length: 180 }, () => childOf(unrelated));
    for (const element of pending) queueRoot(queue, element);
    queueElement(queue, content);
    expect(queue.isSmallLocalUpdate()).toBe(false);
    expect(queue.takeSmallInteractionUpdate(button as unknown as Element)).toEqual({
      fullScan: false, redetectLanguage: false, roots: [content], elements: []
    });
    expect(queue.consume()).toEqual({
      fullScan: false, redetectLanguage: false, roots: [widget, ...pending], elements: []
    });
  });

  it("retains English, oversized, and language-invalidated content for normal processing", () => {
    const body = browserTree();
    installWalker();
    const widget = childOf(body);
    const button = childOf(widget);
    const content = childOf(widget);
    const text = Object.assign(new TestNode(), { nodeType: 3, nodeValue: "English text" });
    content.childNodes.push(text);
    const queue = new UpdateQueue();
    queue.consume();
    queueElement(queue, content);
    expect(queue.takeSmallInteractionUpdate(button as unknown as Element)).toBeNull();
    text.nodeValue = "文".repeat(10001);
    expect(queue.takeSmallInteractionUpdate(button as unknown as Element)).toBeNull();
    text.nodeValue = "中文";
    queue.requestLanguageDetection();
    expect(queue.takeSmallInteractionUpdate(button as unknown as Element)).toBeNull();
    expect(queue.consume()).toMatchObject({ redetectLanguage: true, elements: [content] });
    for (let i = 0; i < 129; i++) childOf(content);
    queueElement(queue, content);
    expect(queue.takeSmallInteractionUpdate(button as unknown as Element)).toBeNull();
    expect(queue.consume().elements).toEqual([content]);
    queueElement(queue, content);
    queue.requestFullScan();
    expect(queue.takeSmallInteractionUpdate(button as unknown as Element)).toBeNull();
    expect(queue.consume().fullScan).toBe(true);
  });
});

describe("batched DOM update queue", () => {
  it("keeps only the outermost added roots while retaining unrelated direct updates", () => {
    const body = browserTree();
    const container = childOf(body);
    const first = childOf(container);
    const second = childOf(container);
    const sibling = childOf(body);
    const queue = new UpdateQueue();
    queue.consume();

    queueRoot(queue, first);
    queueRoot(queue, second);
    queueElement(queue, first);
    queueRoot(queue, container);
    queueElement(queue, sibling);

    expect(queue.consume()).toEqual({
      fullScan: false,
      redetectLanguage: false,
      roots: [container],
      elements: [sibling]
    });
  });

  it("collapses queued descendants across a shadow boundary", () => {
    const body = browserTree();
    const host = childOf(body);
    const shadowChild = new TestHTMLElement();
    shadowChild.root = new TestShadowRoot(host);
    const queue = new UpdateQueue();
    queue.consume();

    queueElement(queue, shadowChild);
    queueRoot(queue, host);

    const update = queue.consume();
    expect(update.roots).toEqual([host]);
    expect(update.elements).toEqual([]);
  });

  it("drops removed nodes and lets a full scan replace local work", () => {
    const body = browserTree();
    const removed = childOf(body);
    const remaining = childOf(body);
    const queue = new UpdateQueue();
    queue.consume();

    queueRoot(queue, removed);
    removed.isConnected = false;
    queueElement(queue, remaining);
    expect(queue.consume()).toEqual({
      fullScan: false,
      redetectLanguage: false,
      roots: [],
      elements: [remaining]
    });

    queueRoot(queue, remaining);
    queue.requestFullScan(true);
    expect(queue.consume()).toEqual({
      fullScan: true,
      redetectLanguage: true,
      roots: [],
      elements: []
    });
  });
});
