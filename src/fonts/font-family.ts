/**
 * Pure font-stack policy for advanced mode.
 *
 * This module parses CSS family lists and decides where a configured regional
 * fallback belongs. It does not inspect installed fonts, rendered glyphs, or
 * the DOM; FontSupport and FallbackController make those separate decisions.
 * The site-provided stack remains the input rather than a platform template.
 */

// Generic families hand selection to the browser; entries after the first one
// are not treated as reachable explicit families by this insertion policy.
// Bare "FangSong" is a named family, not the draft generic(fangsong).
// The former emoji generic was dropped from CSS Fonts 4; preserve it as an
// explicit family name if a site still includes it in a font stack.
const GENERIC_FAMILIES = new Set([
  "serif", "sans-serif", "monospace", "cursive", "fantasy", "system-ui",
  "ui-serif", "ui-sans-serif", "ui-monospace", "ui-rounded",
  "math"
]);
const SERIF_FAMILIES = new Set(["serif", "ui-serif"]);

export function normalizeFamily(name: string): string {
  return name.trim().replace(/^["']|["']$/g, "").trim();
}

// Based on Windows CJK entries in Ubuntu 24.04 fontconfig 2.15.0's
// 40/65-nonlatin.conf and Fedora 44 fontconfig 2.17.0's 40/69-nonlatin.conf.
// Localized spellings identify the same families; this is not a fontconfig resolver.
const WINDOWS_CJK_FAMILIES: Record<Variant, readonly string[]> = {
  sc: ["Microsoft YaHei", "Microsoft YaHei UI", "微软雅黑", "微软雅黑 UI",
    "SimSun", "NSimSun", "宋体", "新宋体"],
  tc: ["Microsoft JhengHei", "Microsoft JhengHei UI", "微軟正黑體", "微軟正黑體 UI",
    "MingLiU", "PMingLiU", "細明體", "新細明體"],
  jp: ["MS Gothic", "MS Mincho", "ＭＳ ゴシック", "ＭＳ 明朝",
    "Yu Gothic UI", "Meiryo", "メイリオ", "Meiryo UI", "MS UI Gothic", "ＭＳ ＵＩゴシック"]
};
const windowsFamilyKey = (name: string): string => normalizeFamily(name).normalize("NFKC").toLowerCase();
const windowsCjkVariants = new Map<string, Variant>(
  (Object.entries(WINDOWS_CJK_FAMILIES) as [Variant, readonly string[]][])
    .flatMap(([variant, names]) => names.map((name) => [windowsFamilyKey(name), variant] as const))
);

export function windowsCjkVariantForFamily(family: string): Variant | null {
  return windowsCjkVariants.get(windowsFamilyKey(family)) ?? null;
}

// Regional Windows and macOS families that websites commonly name in CSS
// stacks, checked against Microsoft's Windows 11 and Apple's macOS font lists.
// Decorative families rarely written into web stacks are omitted. Names match
// exactly after NFKC and an optional Hiragino-style weight suffix (" W3").
// Whether a family is installed is FontSupport's question, answered from the
// browser font list. Named Fangsong faces stay with isFangsongFamily().
const PLATFORM_CJK_FAMILIES: Record<Variant, readonly string[]> = {
  sc: [...WINDOWS_CJK_FAMILIES.sc, "SimHei", "黑体", "KaiTi", "楷体",
    "STHeiti", "STXihei", "STSong", "STKaiti", "华文黑体", "华文细黑", "华文宋体", "华文楷体"],
  tc: [...WINDOWS_CJK_FAMILIES.tc, "DFKai-SB", "標楷體", "LiHei Pro", "LiSong Pro", "Apple LiGothic",
    "Hiragino Sans TC"],
  jp: [...WINDOWS_CJK_FAMILIES.jp, "MS PGothic", "MS PMincho", "ＭＳ Ｐゴシック", "ＭＳ Ｐ明朝", "Osaka",
    "BIZ UDGothic", "BIZ UDPGothic", "ヒラギノ角ゴ Pro", "ヒラギノ角ゴ ProN", "ヒラギノ角ゴシック",
    "ヒラギノ明朝 Pro", "ヒラギノ明朝 ProN", "ヒラギノ丸ゴ Pro", "ヒラギノ丸ゴ ProN",
    "游ゴシック", "游ゴシック体", "游明朝", "游明朝体"]
};
const platformCjkVariants = new Map<string, Variant>(
  (Object.entries(PLATFORM_CJK_FAMILIES) as [Variant, readonly string[]][])
    .flatMap(([variant, names]) => names.map((name) => [windowsFamilyKey(name), variant] as const))
);
const platformCjkVariantForKey = (key: string): Variant | null =>
  platformCjkVariants.get(key) ?? platformCjkVariants.get(key.replace(/\s+w\d$/, "")) ?? null;

/** Split a computed CSS family list without splitting commas inside quotes. */
export function parseFamilies(value: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quote = "";
  for (const char of value || "") {
    if ((char === '"' || char === "'") && (!quote || quote === char)) {
      quote = quote ? "" : char;
      current += char;
    } else if (char === "," && !quote) {
      if (current.trim()) parts.push(normalizeFamily(current));
      current = "";
    } else {
      current += char;
    }
  }
  if (current.trim()) parts.push(normalizeFamily(current));
  return parts;
}

/** Quote an explicit family for a newly composed CSS declaration. */
export function quoteFamily(name: string): string {
  const escaped = name.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return `"${escaped}"`;
}

/** Recognize named Chinese Fangsong faces across Windows, macOS, and Linux. */
export function isFangsongFamily(family: string): boolean {
  return /fang[\s-]?song|仿宋|fandol[\s-]?fang/i.test(normalizeFamily(family));
}

function conflictsWithVariant(family: string, desiredVariant: Variant): boolean {
  const variant = regionalVariantForFamily(family);
  return (variant !== null && variant !== desiredVariant) ||
    (desiredVariant === "jp" && isFangsongFamily(family));
}

/** An existing choice is useful only before generic and wrong-region fonts. */
export function hasEffectiveFallback(
  families: readonly string[], fallback: string, desiredVariant?: Variant
): boolean {
  const existingIndex = families.findIndex((family) => family.toLowerCase() === fallback.toLowerCase());
  if (existingIndex < 0) return false;
  const firstGeneric = families.findIndex(isGenericFamily);
  if (firstGeneric >= 0 && existingIndex > firstGeneric) return false;
  return !desiredVariant || !families.slice(0, existingIndex).some((family) =>
    conflictsWithVariant(family, desiredVariant)
  );
}

/**
 * Recognize a region from a known family name, not from its glyph coverage.
 * Null also covers Latin and region-neutral CJK families, which must not be
 * guessed into SC, TC, or JP merely because they occur in a website stack.
 */
export function regionalVariantForFamily(family: string): Variant | null {
  const listed = platformCjkVariantForKey(windowsFamilyKey(family));
  if (listed) return listed;
  const value = normalizeFamily(family).toLowerCase();
  const regionalFamily = /cjk|source\s*han|noto/.test(value);
  if (/hiragino.*\bgb\b|sf\s*pro\s*sc/.test(value)) return "sc";
  if ((regionalFamily && /\b(?:jp|japanese)\b/.test(value)) ||
      /hiragino|yu\s*(?:gothic|mincho)|meiryo|ms\s*(?:gothic|mincho)|ipa(?:gothic|mincho)|takao/.test(value)) {
    return "jp";
  }
  if ((regionalFamily && /\b(?:tc|hk|traditional)\b/.test(value)) ||
      /pingfang\s*(?:tc|hk)|(?:heiti|songti|kaiti|fangsong)\s*tc|jhenghei|mingliu|pmingliu/.test(value)) {
    return "tc";
  }
  if ((regionalFamily && /\b(?:sc|simplified)\b/.test(value)) ||
      /pingfang\s*sc|(?:heiti|songti|kaiti|fangsong)\s*sc|yahei|dengxian|sim(?:sun|hei|kai)/.test(value)) {
    return "sc";
  }
  return null;
}

/**
 * Insert one configured fallback while retaining the website's explicit fonts.
 *
 * If a wrong-region CJK family is reachable before the first generic, move
 * the selected family ahead of all recognized regional families in that prefix.
 * A named Fangsong face is Chinese-style and counts as a conflict for Japanese,
 * even without a regional suffix. Keep unrecognized families (including Latin
 * and region-neutral web fonts) ahead of it. Without a conflict, insert
 * just before the first generic, or append when there is none. Families after
 * the first generic are not reordered.
 *
 * excludedFamilies removes a fallback inherited from an ancestor that the
 * extension previously styled for another variant. An already-present
 * selected family is left alone only when it precedes both the first generic
 * and every conflicting regional family. Presence alone does not make it
 * reachable for CJK glyphs or give it the intended regional precedence.
 */
export function composeFontFamily(
  baseFamily: string,
  fallback: string,
  desiredVariant?: Variant,
  excludedFamilies: readonly string[] = []
): string {
  const excluded = new Set(excludedFamilies.map((family) => family.toLowerCase()));
  const parsed = parseFamilies(baseFamily);
  let families = parsed.filter((family) => !excluded.has(family.toLowerCase()));
  if (hasEffectiveFallback(families, fallback, desiredVariant)) {
    // An inherited foreign fallback must still be removed from the output.
    return families.length === parsed.length ? baseFamily : serializeFamilies(families);
  }
  if (families.some((family) => family.toLowerCase() === fallback.toLowerCase())) {
    // Reinsert one copy at its effective position instead of appending another.
    families = families.filter((family) => family.toLowerCase() !== fallback.toLowerCase());
  }
  const isRegionalForOrdering = (family: string): boolean =>
    regionalVariantForFamily(family) !== null ||
    (desiredVariant === "jp" && isFangsongFamily(family));
  const regionalInsertion = desiredVariant
    ? families.findIndex((family) => conflictsWithVariant(family, desiredVariant))
    : -1;
  const genericInsertion = families.findIndex((family) => GENERIC_FAMILIES.has(family.toLowerCase()));
  let output: string[];
  if (regionalInsertion >= 0) {
    // Only the prefix before the first generic participates in regional
    // ordering. Preserve the remaining tail exactly where the site put it.
    const reachableEnd = genericInsertion < 0 ? families.length : genericInsertion;
    const reachable = families.slice(0, reachableEnd);
    const latin = reachable.filter((family) => !isRegionalForOrdering(family));
    const regional = reachable.filter(isRegionalForOrdering);
    output = [...latin, fallback, ...regional, ...families.slice(reachableEnd)];
  } else {
    output = [...families];
    output.splice(genericInsertion < 0 ? output.length : genericInsertion, 0, fallback);
  }
  return serializeFamilies(output);
}

function serializeFamilies(families: readonly string[]): string {
  return families
    .map((family) => GENERIC_FAMILIES.has(family.toLowerCase()) ? family : quoteFamily(family))
    .join(", ");
}

export function isGenericFamily(family: string): boolean {
  return GENERIC_FAMILIES.has(family.toLowerCase());
}

/** The first generic chooses Serif or Sans; a later serif does not override it. */
export function usesSerifFallback(families: readonly string[]): boolean {
  const generic = families.find(isGenericFamily);
  return generic ? SERIF_FAMILIES.has(generic.toLowerCase()) : false;
}
import type { Variant } from "../shared/types";
