import { getSiteOverride } from "../settings/site-overrides";
import { composeFontFamily, hasEffectiveFallback, parseFamilies, usesSerifFallback } from "../fonts/font-family";
import { collectCandidateElements, addCandidate, editingHost, isInShadowTree } from "../page/candidate-scan";
import { ElementLanguage } from "../page/element-language";
import type { FontSupport } from "../fonts/font-support";
import { isVariant, langToVariant } from "../language/tags";
import type { AppliedStyleState, ManagedStyles, ManagedSummary, StyleAction } from "./managed-styles";
import { MixedLanguage } from "./mixed-language";
import type { ExtendedDetection } from "../page/page-language";
import type { Settings, Variant } from "../shared/types";

interface PendingEntry {
  element: HTMLElement;
  existing: AppliedStyleState | undefined;
  variant: Variant;
  baseFamily: string;
}

export interface FallbackRun {
  detection: ExtendedDetection;
  fullScan: boolean;
  roots?: HTMLElement[];
  elements?: HTMLElement[];
  /** Unmanaged owners already confirmed to have eligible direct CJK text. */
  newOwners?: HTMLElement[];
}

/**
 * Applies advanced-mode fallbacks after page language detection has finished.
 *
 * This class owns the complete style pipeline: collect direct CJK candidates,
 * resolve an element variant, remove the extension's old style, batch all
 * computed-style reads, then batch the replacement writes. Keeping those
 * phases together prevents accidental read/write interleaving during future
 * maintenance.
 */
export class FallbackController {
  constructor(
    private readonly managedStyles: ManagedStyles,
    private readonly fontSupport: FontSupport,
    private readonly getSettings: () => Settings,
    private readonly classifyChinese: (text: string) => "sc" | "tc",
    private readonly mixedLanguage: MixedLanguage,
    private readonly requestFullScan: () => void
  ) {}

  get detectedLocalVariants(): ReadonlySet<Variant> {
    return this.mixedLanguage.detectedVariants;
  }

  /**
   * A specific root CJK language is the website's explicit choice. With trust
   * enabled, leave all of its content and font selection to the browser.
   */
  leavesPageToBrowser(detection: ExtendedDetection): boolean {
    return detection.reason !== "Site override" && this.getSettings().trustCjkLang &&
      isVariant(langToVariant(document.documentElement?.lang || ""));
  }

  restoreMixedLanguage(): void {
    this.mixedLanguage.restoreAll();
  }

  apply({
    detection,
    fullScan,
    roots = [],
    elements = [],
    newOwners = []
  }: FallbackRun): ManagedSummary {
    const pageVariant = detection.variant;
    const settings = this.getSettings();
    const hostOverride = getSiteOverride(settings);
    const forceOverride = detection.reason === "Site override";
    const declaredRoot = langToVariant(document.documentElement?.lang || "");
    const mixedEligible = settings.mixedLanguageDetection && hostOverride === "auto" &&
      !declaredRoot && !forceOverride;

    // A SPA can lose its CJK page result without replacing the DOM. Its old
    // mixed-language wrappers must be removed even though style work stops.
    if (!mixedEligible || !pageVariant) this.mixedLanguage.restoreAll();
    if (detection.reason === "Disabled for this site" || !pageVariant) {
      this.managedStyles.restoreAll();
      this.managedStyles.rules.prune();
      return { count: 0, variants: [], fonts: [] };
    }

    if (this.leavesPageToBrowser(detection)) {
      this.managedStyles.restoreAll();
      this.managedStyles.rules.prune();
      return { count: 0, variants: [], fonts: [] };
    }

    const candidates = this.collectCandidates(fullScan, roots, elements);
    for (const owner of newOwners) candidates.add(owner);
    this.mixedLanguage.prepare(candidates, fullScan, pageVariant, mixedEligible, [...roots, ...elements, ...newOwners]);
    const elementLanguage = new ElementLanguage(settings, this.classifyChinese);
    const affected = this.managedStyles.affected(fullScan, roots, elements);
    const entries = this.resolveEntries(
      candidates, affected, elementLanguage, pageVariant, forceOverride, this.mixedLanguage.isActive
    );

    // This consumes the change notice that the delayed font refresh relies on,
    // so a partial run must request the scan of all other elements itself.
    if (entries.length && this.fontSupport.refreshCustomFonts() && !fullScan) this.requestFullScan();

    // A former direct text owner can now be the new owner's parent. Remove
    // its obsolete fallback before reading styles inherited by the new child.
    for (const element of affected) this.managedStyles.restore(element);

    // Extension styles were removed in resolveEntries. All computed-style
    // reads can now happen together against the website's own font stacks.
    for (const entry of entries) {
      entry.baseFamily = getComputedStyle(entry.element).fontFamily;
    }

    const actions = this.createStyleActions(entries, settings);
    for (const action of actions) this.managedStyles.commit(action);
    return this.managedStyles.summary();
  }

  private collectCandidates(
    fullScan: boolean,
    roots: HTMLElement[],
    elements: HTMLElement[]
  ): Set<HTMLElement> {
    const candidates = new Set<HTMLElement>();
    if (fullScan) {
      collectCandidateElements(document.body, candidates);
      return candidates;
    }
    for (const root of roots) collectCandidateElements(root, candidates);
    for (const element of elements) {
      addCandidate(candidates, element);
      // Losing its own CJK text removes this owner's fallback, which unmanaged
      // descendants may have been inheriting.
      if (!candidates.has(element) && this.managedStyles.has(element)) {
        collectCandidateElements(element, candidates);
      }
    }
    return candidates;
  }

  private resolveEntries(
    candidates: ReadonlySet<HTMLElement>,
    affected: Set<HTMLElement>,
    elementLanguage: ElementLanguage,
    pageVariant: Variant,
    forceOverride: boolean,
    mixedActive: boolean
  ): PendingEntry[] {
    const entries: PendingEntry[] = [];
    for (const element of candidates) {
      // A trusted, specific CJK lang already gives the browser enough regional
      // context. A manual site override is the only rule allowed to supersede it.
      if (!forceOverride && elementLanguage.browserHandlesLanguageFor(element)) {
        if (this.managedStyles.has(element)) this.managedStyles.restore(element);
        affected.delete(element);
        continue;
      }

      // Without an active mixed-page decision, every element needing CSS uses
      // the single page variant. A bare descendant lang=zh does not silently
      // turn the ordinary path into per-element SC/TC font selection.
      const variant = forceOverride || !mixedActive ? pageVariant : (
        elementLanguage.explicitVariantFor(element) ||
        this.mixedLanguage.variantFor(element) ||
        pageVariant
      );
      const existing = this.managedStyles.get(element);
      this.managedStyles.prepareForRead(element, existing);
      entries.push({ element, existing, variant, baseFamily: "" });
      affected.delete(element);
    }
    return entries;
  }

  private createStyleActions(entries: PendingEntry[], settings: Settings): StyleAction[] {
    const actions: StyleAction[] = [];
    // A run can touch hundreds of elements with the same computed stack. Keep
    // these decisions local to the run so later website CSS or font changes
    // are always read and evaluated again.
    const plans = new Map<string, { fallback: string; skip: boolean; uncovered: RegExp | null }>();
    const composedValues = new Map<string, string>();
    for (const entry of entries) {
      const { element, existing, variant, baseFamily } = entry;
      const planKey = JSON.stringify([baseFamily, variant]);
      let plan = plans.get(planKey);
      if (!plan) {
        const families = parseFamilies(baseFamily);
        const fallback = this.fontForVariant(variant, usesSerifFallback(families), settings);
        const alreadyHandled = !fallback || hasEffectiveFallback(families, fallback, variant);
        const preservation = alreadyHandled ? false : this.fontSupport.preservationFor(families, settings, variant);
        plan = { fallback, skip: alreadyHandled || preservation === true,
          uncovered: preservation instanceof RegExp ? preservation : null };
        plans.set(planKey, plan);
      }
      if (plan.skip || (plan.uncovered && !this.hasUncoveredText(element, plan.uncovered))) {
        if (existing) this.managedStyles.restore(element);
        continue;
      }

      const inheritedFallbacks = this.managedStyles.inheritedFallbacksFor(element, variant);
      const valueKey = JSON.stringify([planKey, inheritedFallbacks]);
      let appliedValue = composedValues.get(valueKey);
      if (appliedValue === undefined) {
        appliedValue = composeFontFamily(baseFamily, plan.fallback, variant, inheritedFallbacks);
        composedValues.set(valueKey, appliedValue);
      }
      const inlineFallback = isInShadowTree(element) ||
        element.style.getPropertyPriority("font-family") === "important";
      const originalInlineValue = inlineFallback ? element.style.getPropertyValue("font-family") : "";
      const originalInlinePriority = inlineFallback ? element.style.getPropertyPriority("font-family") : "";
      if (existing) this.managedStyles.restore(element);
      actions.push({
        element,
        variant,
        appliedValue,
        inlineFallback,
        originalInlineValue,
        originalInlinePriority,
        fallback: plan.fallback
      });
    }
    return actions;
  }

  /** Only tiny declared font sets need text checks; read descendants only for editors. */
  private hasUncoveredText(element: HTMLElement, pattern: RegExp): boolean {
    if (editingHost(element) === element) return pattern.test(element.textContent || "");
    if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
      return pattern.test(element.value || element.placeholder || "");
    }
    for (let node = element.firstChild; node; node = node.nextSibling) {
      if (node.nodeType === Node.TEXT_NODE && pattern.test(node.nodeValue || "")) return true;
    }
    return false;
  }

  private fontForVariant(variant: Variant, serif: boolean, settings: Settings): string {
    if (variant === "jp") {
      return String((serif && settings.fontJPSerif) || settings.fontJP || "").trim();
    }
    if (variant === "tc") {
      return String((serif && settings.fontTCSerif) || settings.fontTC || "").trim();
    }
    return String((serif && settings.fontSCSerif) || settings.fontSC || "").trim();
  }
}
