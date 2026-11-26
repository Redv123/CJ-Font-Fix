import { getSiteOverride } from "../settings/site-overrides";
import { CJK_TEXT_RE, EXCLUDED } from "./candidate-scan";
import { SC_CLUES, TC_CLUES } from "../language/chinese-clues";
import { analyzeCjkEvidence } from "../language/local-evidence";
import { isVariant, langToVariant } from "../language/tags";
import type { DetectionResult, Settings, SiteOverride, Variant } from "../shared/types";

export interface ExtendedDetection extends DetectionResult {
  changedElements?: number;
  appliedVariants?: Variant[];
  appliedFonts?: string[];
}

interface AutomaticDetectionCache {
  key: string;
  detection: ExtendedDetection;
}

// U+30FB is shared name punctuation in Chinese, not kana evidence.
const KANA_RE = /[\u3040-\u30fa\u30fc-\u30ff\u31f0-\u31ff\uff66-\uff9d]/gu;

/**
 * Resolve only a close browser zh/ja vote using independent Japanese text
 * segments. A Japanese title quoted inside Chinese prose is not page proof.
 */
function hasDominantJapaneseSegments(sample: string): boolean {
  let japaneseBlocks = 0;
  let japaneseCharacters = 0;
  let supportedBlocks = 0;
  let otherScClues = 0;
  let otherTcClues = 0;
  const seen = new Set<string>();

  // collectSample separates DOM text nodes with newlines. Keep repeated UI or
  // duplicate titles from counting as independent language evidence.
  for (const line of sample.split("\n")) {
    const segment = line.trim();
    if (!segment || seen.has(segment)) continue;
    // The shared local analyzer examines at most 500 characters. Never use
    // a truncated long paragraph as evidence for a whole-page override.
    if (segment.length > 500) return false;
    seen.add(segment);
    const evidence = analyzeCjkEvidence(segment, SC_CLUES, TC_CLUES);
    if (evidence.strongVariant === "jp" && evidence.kanaCount >= 3) {
      japaneseBlocks++;
      japaneseCharacters += evidence.cjkCount;
      if (evidence.japaneseCharacterClues > 0) supportedBlocks++;
    } else {
      if (evidence.strongVariant === "sc" || evidence.strongVariant === "tc") return false;
      otherScClues += evidence.scClues;
      otherTcClues += evidence.tcClues;
    }
  }

  return japaneseBlocks >= 2 && japaneseCharacters >= 40 && supportedBlocks >= 2 &&
    otherScClues < 4 && otherTcClues < 4;
}

/**
 * Produces one stable page-level variant from declarations and a capped sample.
 * The sample cache prevents unrelated DOM updates from repeatedly invoking the
 * asynchronous browser language detector.
 */
export class PageLanguageDetector {
  private sampleRoot: Element | null = null;
  private cache: AutomaticDetectionCache | null = null;
  private skipHiddenRegions = false;

  /** Prefer main content, or a shared article container on result-list pages. */
  collectSample(limit = 10000): string {
    // Re-evaluate the root when detection runs: a SPA can add more articles
    // after its first result without removing that first article.
    const hiddenRegions: Element[] = [];
    this.sampleRoot = this.chooseSampleRoot(hiddenRegions);
    const preferred = this.sampleRoot;
    if (!preferred) return document.title || "";
    const isHidden = (element: Element): boolean =>
      hiddenRegions.length > 0 && hiddenRegions.some((region) => region.contains(element));
    const readText = (root: Node, budget: number): { text: string; hasCjk: boolean } => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
          const parent = node.parentElement;
          if (!parent || parent.closest(EXCLUDED) || isHidden(parent)) return NodeFilter.FILTER_REJECT;
          const value = node.nodeValue?.replace(/\s+/g, " ").trim();
          return value ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
        }
      });
      let text = "";
      let hasCjk = false;
      while (text.length < budget) {
        const node = walker.nextNode();
        if (!node) break;
        const value = node.nodeValue?.trim() || "";
        hasCjk ||= CJK_TEXT_RE.test(value);
        text += `${value}\n`;
      }
      return { text, hasCjk };
    };

    const title = `${document.title || ""}\n`;
    const light = readText(preferred, limit - title.length);
    if (light.hasCjk) return (title + light.text).slice(0, limit);
    // Web components can hold all page prose in open shadow roots, which a
    // document TreeWalker skips. Sample them only when light DOM has no CJK.
    let shadowText = "";
    for (const shadowRoot of this.openShadowRoots(preferred)) {
      if (shadowText.length >= limit || isHidden(shadowRoot.host)) continue;
      shadowText += readText(shadowRoot, limit - shadowText.length).text;
    }
    return (title + shadowText + light.text).slice(0, limit);
  }

  private openShadowRoots(root: Element): ShadowRoot[] {
    const roots: ShadowRoot[] = [];
    // querySelectorAll stays within one tree, so each root is visited once.
    const enter = (shadowRoot: ShadowRoot | null | undefined): void => {
      if (!shadowRoot) return;
      roots.push(shadowRoot);
      visit(shadowRoot);
    };
    const visit = (scope: ParentNode): void => {
      if (typeof scope.querySelectorAll !== "function") return;
      for (const element of scope.querySelectorAll("*")) enter(element.shadowRoot);
    };
    enter(root.shadowRoot);
    visit(root);
    return roots;
  }

  /** Only candidate reading regions need style reads, never every text owner. */
  private regionIsHidden(region: Element): boolean {
    for (let current: Element | null = region; current; current = current.parentElement) {
      if (getComputedStyle(current).display === "none") return true;
    }
    return false;
  }

  reconsiderHiddenSample(changedAncestor?: Node): boolean {
    if (!this.sampleRoot) return false;
    if (changedAncestor && changedAncestor !== this.sampleRoot &&
        !changedAncestor.contains(this.sampleRoot)) return false;
    if (!this.regionIsHidden(this.sampleRoot)) return false;
    // Enable visibility-aware selection only after CJK arrives outside a
    // hidden old view. Ordinary English startup does not need style reads.
    this.skipHiddenRegions = true;
    return true;
  }

  private chooseSampleRoot(hiddenRegions: Element[] = []): Element | null {
    const visible = (region: Element): boolean => {
      if (!this.skipHiddenRegions) return true;
      if (!this.regionIsHidden(region)) return true;
      hiddenRegions.push(region);
      return false;
    };
    const firstVisible = (selector: string): Element | undefined => {
      const first = document.querySelector(selector);
      if (!first) return undefined;
      if (visible(first)) return first;
      return Array.from(document.querySelectorAll(selector)).find((region) => region !== first && visible(region));
    };
    const main = firstVisible("main") || firstVisible("[role='main']");
    if (main) return main;

    const articles = document.querySelectorAll("article");
    let first: Element | undefined;
    let second: Element | undefined;
    for (const article of articles) {
      if (!visible(article)) continue;
      if (!first) first = article;
      else { second = article; break; }
    }
    if (!first) return document.body;
    if (!second) return first;

    // Search-result cards often use one article per item. Their nearest shared
    // ancestor includes the results without pulling in a whole-page header.
    let shared = first.parentElement;
    while (shared && !shared.contains(second)) shared = shared.parentElement;
    return shared || document.body;
  }

  touchesSample(node: Node | null, includeAncestor = false): boolean {
    if (!this.sampleRoot || !node) return true;
    if (includeAncestor && node instanceof Element) {
      const primary = "main, [role='main']";
      if (node.matches(primary) || node.querySelector(primary)) return true;
      if (this.sampleRoot.tagName === "ARTICLE" &&
          (node.matches("article") || node.querySelector("article"))) return true;
    }
    let current = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
    while (current) {
      if (current === this.sampleRoot || this.sampleRoot.contains?.(current) ||
          (includeAncestor && current.contains?.(this.sampleRoot))) return true;
      const root = current.getRootNode?.();
      current = typeof ShadowRoot !== "undefined" && root instanceof ShadowRoot ? root.host : null;
    }
    return false;
  }

  sampleRootWasRemoved(mutation: MutationRecord): boolean {
    if (!this.sampleRoot || mutation.type !== "childList") return false;
    const removed = Array.from(mutation.removedNodes).some((node) =>
      node === this.sampleRoot || (node instanceof Element && node.contains(this.sampleRoot))
    );
    if (removed) this.sampleRoot = null;
    return removed;
  }

  /** A cached SPA view can stop being primary without leaving the DOM. */
  sampleRegionChanged(mutation: MutationRecord): boolean {
    if (!this.sampleRoot || mutation.type !== "attributes" || mutation.attributeName !== "role" ||
        !(mutation.target instanceof Element)) return false;
    if (mutation.target !== this.sampleRoot && mutation.target.getAttribute("role") !== "main") return false;
    if (this.chooseSampleRoot() === this.sampleRoot) return false;
    this.sampleRoot = null;
    return true;
  }

  async detect(
    settings: Settings,
    classifyChinese: (text: string) => "sc" | "tc",
    originalSimpleLang: string | null
  ): Promise<ExtendedDetection> {
    // Declared and manual choices have no automatic sample to invalidate.
    // Automatic detection installs the current region again in collectSample.
    this.sampleRoot = null;
    const htmlLang = settings.simpleMode && originalSimpleLang !== null
      ? originalSimpleLang
      : document.documentElement?.lang || "";
    const declared = langToVariant(htmlLang);
    const hostOverride: SiteOverride | "auto" = getSiteOverride(settings);
    let detection: ExtendedDetection = {
      htmlLang, detectedLanguage: "", reliable: false, variant: null, reason: ""
    };

    if (hostOverride === "off") {
      detection.reason = "Disabled for this site";
      return detection;
    }
    if (isVariant(hostOverride)) {
      detection.variant = hostOverride;
      detection.reason = "Site override";
      return detection;
    }
    if (settings.trustCjkLang && declared && declared !== "zh") {
      detection.variant = declared;
      detection.reason = "HTML lang";
      return detection;
    }

    const sample = this.collectSample();
    const automaticKey = JSON.stringify([
      htmlLang, sample, settings.defaultChinese, settings.trustCjkLang
    ]);
    if (this.cache?.key === automaticKey) {
      return { ...this.cache.detection };
    }
    const remember = (): ExtendedDetection => {
      this.cache = { key: automaticKey, detection: { ...detection } };
      return detection;
    };

    if (settings.trustCjkLang && declared === "zh") {
      const variant = classifyChinese(sample);
      detection.variant = variant;
      detection.reason = "HTML lang + Chinese script clues";
      return remember();
    }
    const compactSample = sample.replace(/\s+/g, "");
    const cjkCharCount = Array.from(compactSample).reduce(
      (count, char) => count + (CJK_TEXT_RE.test(char) ? 1 : 0), 0
    );
    const cjkRatio = cjkCharCount / Math.max(1, compactSample.length);
    const kanaCount = (sample.match(KANA_RE) || []).length;
    const kanaShare = kanaCount / Math.max(1, cjkCharCount);
    if (cjkCharCount === 0) {
      detection.reason = "No CJK text";
      return remember();
    }
    if (!sample || sample.length < 8) {
      detection.reason = "Not enough CJK text";
      return remember();
    }

    try {
      const result = await chrome.i18n.detectLanguage(sample);
      const best = result.languages?.[0];
      const chromeConfident = Boolean(result.isReliable) || (best?.percentage || 0) >= 60;
      detection.detectedLanguage = best?.language || "";
      detection.reliable = Boolean(result.isReliable);
      if (chromeConfident && best?.language?.toLowerCase().startsWith("ja") && cjkRatio >= 0.15) {
        detection.variant = "jp";
        detection.reason = "Chrome language detection";
        return remember();
      }
      const japaneseResult = result.languages?.find(({ language }) => language.toLowerCase().startsWith("ja"));
      // A close zh/ja vote needs corroboration from separate Japanese segments.
      // Kana totals alone can be dominated by titles on a Chinese page.
      if (best?.language?.toLowerCase().startsWith("zh") && japaneseResult &&
          (best.percentage || 0) - (japaneseResult.percentage || 0) <= 10 &&
          cjkRatio >= 0.15 && hasDominantJapaneseSegments(sample)) {
        detection.variant = "jp";
        detection.reason = "Japanese kana fallback";
        return remember();
      }
      const leadingChinese = best?.language?.toLowerCase().startsWith("zh") &&
        (chromeConfident || (best.percentage || 0) >= 40);
      if (leadingChinese && cjkRatio >= 0.15) {
        const variant = classifyChinese(sample);
        detection.variant = variant;
        detection.reason = "Chrome detection + Chinese script clues";
        return remember();
      }
    } catch (error) {
      console.debug("CJ Font Fallback: language detection failed", error);
    }

    if (kanaCount >= 4 && kanaShare >= 0.10 && cjkRatio >= 0.15) {
      detection.variant = "jp";
      detection.reason = "Japanese kana fallback";
      return remember();
    }
    if (cjkCharCount >= 3 && cjkRatio >= 0.15) {
      const variant = classifyChinese(sample);
      detection.variant = variant;
      detection.reason = "Chinese script clues fallback";
      return remember();
    }
    detection.reason = "CJK text is too sparse";
    return remember();
  }
}
