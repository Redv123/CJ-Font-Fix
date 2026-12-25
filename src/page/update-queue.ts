import {
  addCandidate, CJK_TEXT_RE, closestComposed, collectCandidateElements, composedParentElement, EXCLUDED, isInsideBody
} from "./candidate-scan";

export interface PendingPageUpdate {
  fullScan: boolean;
  redetectLanguage: boolean;
  roots: HTMLElement[];
  elements: HTMLElement[];
}

/**
 * Coalesces DOM work before the content application runs.
 *
 * Insertion is constant-time even for a large MutationObserver burst. At
 * consume time, ancestor checks discard roots and elements already covered by
 * a queued subtree. A full scan still subsumes all local work.
 */
export class UpdateQueue {
  private readonly roots = new Set<HTMLElement>();
  private readonly elements = new Set<HTMLElement>();
  // New text awaiting correction before paint. A full scan does not subsume it,
  // because that scan runs later.
  private readonly newTextRoots = new Set<HTMLElement>();
  private readonly newTextOwners = new Set<HTMLElement>();
  private fullScan = true;
  private redetectLanguage = true;

  get hasWork(): boolean {
    return this.fullScan || this.redetectLanguage || this.roots.size > 0 || this.elements.size > 0;
  }

  /** Bound work performed immediately after a user interaction. */
  isSmallLocalUpdate(): boolean {
    if (this.fullScan || this.redetectLanguage || !this.hasWork) return false;
    return this.isSmallUpdate(this.roots, this.elements);
  }

  /** Unrelated animation or feed updates must not delay small clicked content. */
  takeSmallInteractionUpdate(target: Element): PendingPageUpdate | null {
    if (this.fullScan || this.redetectLanguage || !this.elements.size || target.getRootNode() instanceof ShadowRoot) return null;
    let previousCount = 0;
    for (let scope: Element | null = target; scope && scope !== document.body && scope !== document.documentElement;
      scope = composedParentElement(scope)) {
      const roots = new Set(Array.from(this.elements).filter((element) => element.isConnected && scope.contains(element)));
      if (roots.size === previousCount) continue;
      previousCount = roots.size;
      if (roots.size > 128) return null;
      if (!this.isSmallUpdate(roots, new Set())) continue;
      const selected = Array.from(roots).filter((root) => !this.hasQueuedAncestor(root, false, roots));
      for (const root of roots) this.elements.delete(root);
      return { fullScan: false, redetectLanguage: false, roots: selected, elements: [] };
    }
    return null;
  }

  private isSmallUpdate(roots: ReadonlySet<HTMLElement>, elements: ReadonlySet<HTMLElement>): boolean {
    if (roots.size + elements.size > 128) return false;
    let nodes = 0;
    let characters = 0;
    let containsCjk = false;
    const fits = (node: Node): boolean => {
      if (++nodes > 128 || (node instanceof Element && node.shadowRoot)) return false;
      const text = node.nodeType === Node.TEXT_NODE ? node.nodeValue || "" :
        node instanceof HTMLElement && (node.tagName === "INPUT" || node.tagName === "TEXTAREA")
          ? (node as HTMLInputElement).value || (node as HTMLInputElement).placeholder || "" : "";
      characters += text.length;
      if (characters > 10000) return false;
      if (!containsCjk && CJK_TEXT_RE.test(text)) {
        const owner = node instanceof Element ? node : node.parentElement;
        containsCjk = !closestComposed(owner, EXCLUDED);
      }
      return true;
    };
    for (const root of roots) {
      if (!root.isConnected || this.hasQueuedAncestor(root, false, roots)) continue;
      if (!fits(root)) return false;
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_ALL);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!fits(node)) return false;
      }
    }
    for (const element of elements) {
      if (!element.isConnected || this.hasQueuedAncestor(element, true, roots)) continue;
      if (!fits(element)) return false;
      for (const child of element.childNodes) if (!fits(child)) return false;
    }
    return containsCjk;
  }

  /**
   * Take every unmanaged text owner that appeared since the last call. All of
   * it is about to be painted, so there is no size limit: an owner left for the
   * scheduler would be visibly shown in the website's font first.
   *
   * Added subtrees handled completely here also leave the scheduled queue. They
   * stay when `keepScans` is set, or when managed content in or above them can
   * change what the new owners inherit once the queue is processed.
   */
  takeNewTextOwners(isManaged: (element: HTMLElement) => boolean, keepScans: boolean): HTMLElement[] {
    const fresh = new Set<HTMLElement>();
    const settledRoots = new Set<HTMLElement>();
    for (const root of this.newTextRoots) {
      if (!root.isConnected || this.hasQueuedAncestor(root, false, this.newTextRoots)) continue;
      let settled = !keepScans && !this.hasManagedAncestor(root, isManaged);
      for (const owner of collectCandidateElements(root)) {
        if (isManaged(owner)) settled = false;
        else fresh.add(owner);
      }
      if (settled) settledRoots.add(root);
    }
    if (settledRoots.size) {
      for (const root of this.newTextRoots) {
        if (this.hasQueuedAncestor(root, true, settledRoots)) this.roots.delete(root);
      }
    }
    for (const element of this.newTextOwners) {
      // A streamed owner is usually corrected already; skip rereading its text.
      if (element.isConnected && !isManaged(element)) addCandidate(fresh, element);
    }
    this.newTextRoots.clear();
    this.newTextOwners.clear();
    for (const element of fresh) {
      // Text inside an editor resolves to its editing host, often managed already.
      if (isManaged(element)) { fresh.delete(element); continue; }
      if (this.elements.has(element) && !this.hasManagedAncestor(element, isManaged)) this.elements.delete(element);
    }
    return Array.from(fresh);
  }

  private hasManagedAncestor(element: HTMLElement, isManaged: (element: HTMLElement) => boolean): boolean {
    for (let current = composedParentElement(element); current; current = composedParentElement(current)) {
      if (isManaged(current as HTMLElement)) return true;
    }
    return false;
  }

  requestFullScan(redetectLanguage = false): void {
    this.fullScan = true;
    if (redetectLanguage) this.redetectLanguage = true;
    this.roots.clear();
    this.elements.clear();
  }

  requestLanguageDetection(): void {
    this.redetectLanguage = true;
  }

  queueElement(node: Node | null, newText = false): void {
    const element = node?.nodeType === Node.TEXT_NODE ? node.parentElement : node;
    if (!(element instanceof HTMLElement) || !isInsideBody(element)) return;
    if (newText) this.newTextOwners.add(element);
    if (!this.fullScan) this.elements.add(element);
  }

  queueRoot(node: Node | null, added = false): void {
    const root = node?.nodeType === Node.TEXT_NODE ? node.parentElement : node;
    if (!(root instanceof HTMLElement) || !isInsideBody(root)) return;
    if (added) this.newTextRoots.add(root);
    if (!this.fullScan) this.roots.add(root);
  }

  consume(): PendingPageUpdate {
    const roots = this.fullScan ? [] : Array.from(this.roots).filter((root) =>
      root.isConnected && !this.hasQueuedAncestor(root, false)
    );
    const elements = this.fullScan ? [] : Array.from(this.elements).filter((element) =>
      element.isConnected && !this.hasQueuedAncestor(element, true)
    );
    const update = {
      fullScan: this.fullScan,
      redetectLanguage: this.redetectLanguage,
      roots,
      elements
    };
    this.fullScan = false;
    this.redetectLanguage = false;
    this.roots.clear();
    this.elements.clear();
    this.newTextRoots.clear();
    this.newTextOwners.clear();
    return update;
  }

  private hasQueuedAncestor(element: HTMLElement, includeSelf: boolean, roots: ReadonlySet<HTMLElement> = this.roots): boolean {
    let current: Element | null = includeSelf ? element : composedParentElement(element);
    while (current) {
      if (roots.has(current as HTMLElement)) return true;
      current = composedParentElement(current);
    }
    return false;
  }
}
