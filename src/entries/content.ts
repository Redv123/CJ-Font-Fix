import { currentSiteDomain, getSiteOverride, initializeSiteDomain } from "../settings/site-overrides";
import { FallbackController } from "../fallback/controller";
import { ManagedStyles } from "../fallback/managed-styles";
import { MixedLanguage } from "../fallback/mixed-language";
import { SimpleMode } from "../fallback/simple-mode";
import { FontSupport } from "../fonts/font-support";
import { SC_CLUES, TC_CLUES } from "../language/chinese-clues";
import { analyzeCjkEvidence } from "../language/local-evidence";
import type { CjkEvidence } from "../language/local-evidence";
import { classifyChinese as classifyChineseText } from "../language/tags";
import { PageLanguageDetector } from "../page/page-language";
import type { ExtendedDetection } from "../page/page-language";
import { PageObserver } from "../page/page-observer";
import { subtreeContainsCjk } from "../page/candidate-scan";
import { UpdateQueue } from "../page/update-queue";
import type { PendingPageUpdate } from "../page/update-queue";
import { DEFAULTS, SETTINGS_STORAGE_KEYS, settingsFromStorage } from "../settings/defaults";
import { getPlatformOs } from "../shared/platform";
import type { ActionStateMessage, ContentMessage, Settings } from "../shared/types";

/**
 * Coordinates the content-script lifecycle.
 *
 * The application owns settings, run scheduling, page-level detection, and
 * extension messaging. DOM invalidation belongs to PageObserver; language,
 * font, and style policies remain in their respective feature modules.
 */
function startContentApplication(): void {
  "use strict";

  const updates = new UpdateQueue();
  const fontSupport = new FontSupport();
  const managedStyles = new ManagedStyles();
  const fontStackRules = managedStyles.rules;

  let settings: Settings = { ...DEFAULTS };
  let storedSettings: Record<string, unknown> = {};
  let detection: ExtendedDetection = { htmlLang: "", detectedLanguage: "", reliable: false, variant: null, reason: "" };
  let debounceTimer = 0;
  let lastRunAt = 0;
  let applying = false;
  let rerunRequested = false;
  let fontRefreshTimer = 0;
  let installedFontsLoaded = false;
  const languageDetector = new PageLanguageDetector();
  const simpleMode = new SimpleMode(() => {
    updates.requestFullScan(true);
    requestRunForQueuedWork();
  }, subtreeContainsCjk);

  function classifyChinese(text: string): "sc" | "tc" {
    return classifyChineseText(text, SC_CLUES, TC_CLUES, settings.defaultChinese);
  }

  function localEvidence(text: string): CjkEvidence {
    return analyzeCjkEvidence(text, SC_CLUES, TC_CLUES);
  }

  const mixedLanguage = new MixedLanguage(managedStyles, localEvidence);
  const fallbackController = new FallbackController(
    managedStyles,
    fontSupport,
    () => settings,
    classifyChinese,
    mixedLanguage,
    () => updates.requestFullScan()
  );

  const pageObserver = new PageObserver({
    settings: () => settings,
    detection: () => detection,
    updates,
    languageDetector,
    fontSupport,
    managedStyles,
    mixedLanguage,
    simpleMode,
    requestRun: requestRunForQueuedWork
  });

  function pageIsDormant(): boolean {
    return !detection.variant && detection.reason === "No CJK text";
  }

  // Simple mode and advanced fallback are mutually exclusive application
  // strategies. Switching modes first removes state owned by the other one.
  function applyFallbacks(fullScan: boolean, roots: HTMLElement[], elements: HTMLElement[]) {
    if (settings.simpleMode) {
      fallbackController.restoreMixedLanguage();
      managedStyles.restoreAll();
      fontStackRules.prune();
      if (detection.reason === "Disabled for this site" || !detection.variant) {
        simpleMode.restore();
      } else {
        simpleMode.apply(detection.variant);
      }
      return { count: 0, variants: [], fonts: [] };
    }
    return fallbackController.apply({ detection, fullScan, roots, elements });
  }

  // One run consumes a snapshot of queued work. At most one immediate second
  // pass is allowed; partial interaction work leaves the rest to the throttle.
  async function run(interactionUpdate?: PendingPageUpdate) {
    if (applying) {
      rerunRequested = true;
      return;
    }
    applying = true;
    let scheduleAgain = false;
    try {
      let passes = 0;
      do {
        rerunRequested = false;
        const update = interactionUpdate ?? updates.consume();
        let fullScan = update.fullScan;
        const redetect = update.redetectLanguage;
        const { roots, elements } = update;

        if (!settings.simpleMode) simpleMode.restore();
        const oldVariant = detection.variant;
        if (redetect) {
          detection = await languageDetector.detect(
            settings,
            classifyChinese,
            simpleMode.originalLangValue
          );
        }
        if (oldVariant !== detection.variant) fullScan = true;
        if (!settings.simpleMode && settings.preserveWebsiteFonts && detection.variant && !installedFontsLoaded) {
          await loadInstalledFonts();
        }
        const result = applyFallbacks(fullScan, roots, elements);
        if (settings.simpleMode && detection.variant) simpleMode.stopBootstrap();
        if (oldVariant !== detection.variant) {
          document.dispatchEvent(new CustomEvent("cjk-font-fallback-updated"));
        }
        detection.changedElements = result.count;
        detection.appliedVariants = result.variants;
        detection.appliedFonts = result.fonts;
        passes++;
      } while (!interactionUpdate && (rerunRequested || updates.hasWork) && passes < 2);
      reportActionState();
      scheduleAgain = rerunRequested || updates.hasWork;
    } finally {
      lastRunAt = Date.now();
      applying = false;
      if (scheduleAgain) {
        rerunRequested = false;
        scheduleRun(0);
      }
    }
  }

  function scheduleRun(delay = 60) {
    if (debounceTimer) return;
    const remainingCooldown = Math.max(0, 220 - (Date.now() - lastRunAt));
    debounceTimer = setTimeout(async () => {
      debounceTimer = 0;
      await run();
    }, Math.max(delay, remainingCooldown));
  }


  // Newly inserted text is corrected here, before the browser can paint it,
  // using the current page result. This neither waits for nor postpones the
  // scheduled run, so continuous output cannot starve the remaining work.
  function correctNewText(): void {
    if (settings.simpleMode || !settings.dynamicDetection || !detection.variant ||
        (settings.preserveWebsiteFonts && !installedFontsLoaded) ||
        fallbackController.leavesPageToBrowser(detection)) return;
    const newOwners = updates.takeNewTextOwners(
      (element) => managedStyles.has(element), settings.mixedLanguageDetection
    );
    if (!newOwners.length) return;
    const result = fallbackController.apply({ detection, fullScan: false, newOwners });
    detection.changedElements = result.count;
    detection.appliedVariants = result.variants;
    detection.appliedFonts = result.fonts;
  }

  // Callers do not run recursively while a run is awaiting page detection.
  // They mark a follow-up pass instead.
  function requestRunForQueuedWork() {
    correctNewText();
    if (applying) rerunRequested = true;
    else scheduleRun();
  }

  document.addEventListener("click", (event) => {
    const target = detection.variant
      ? event.composedPath().find((node): node is HTMLElement => node instanceof HTMLElement)
      : undefined;
    // Let page handlers finish inserting content before checking queued work.
    queueMicrotask(() => {
      if (applying || settings.simpleMode || !settings.dynamicDetection ||
          !detection.variant || settings.mixedLanguageDetection) return;
      let interactionUpdate: PendingPageUpdate | undefined;
      if (!updates.isSmallLocalUpdate()) {
        interactionUpdate = target ? updates.takeSmallInteractionUpdate(target) ?? undefined : undefined;
        if (!interactionUpdate) return;
      }
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = 0;
      // A partial interaction pass leaves unrelated work on the normal timer.
      void run(interactionUpdate);
    });
  });

  function reportActionState(): void {
    if (window !== window.top) return;
    const inUse = settings.simpleMode
      ? Boolean(simpleMode.appliedLang)
      : (detection.changedElements || 0) > 0;
    const message: ActionStateMessage = { type: "setActionState", inUse };
    try {
      void chrome.runtime.sendMessage(message).catch(() => undefined);
    } catch {
      // Reloading the extension invalidates content scripts already present
      // in open tabs before sendMessage can return a rejectable Promise.
    }
  }


  // Settings and messages are intentionally wired here: they change both the
  // observer lifecycle and the next language/style run.
  async function loadSettings() {
    storedSettings = await chrome.storage.sync.get(SETTINGS_STORAGE_KEYS);
    settings = settingsFromStorage(storedSettings);
  }

  async function loadInstalledFonts(): Promise<void> {
    if (installedFontsLoaded) return;
    try {
      const [families, os]: [string[], chrome.runtime.PlatformInfo["os"] | null] = await Promise.all([
        chrome.runtime.sendMessage({ type: "getInstalledFontFamilies" }), getPlatformOs()
      ]);
      fontSupport.setPlatform(os);
      fontSupport.setInstalledFamilies(families);
    } catch (error) {
      // An unavailable catalog provides no evidence to skip configured fallback.
      console.warn("CJ Font Fallback Fix could not read installed fonts:", error);
    } finally {
      installedFontsLoaded = true;
    }
  }

  chrome.runtime.onMessage.addListener((message: ContentMessage, _sender, sendResponse) => {
    // tabs.sendMessage without a frame ID can reach every injected frame. Only
    // the top frame should represent the page in the popup or own site overrides.
    if (window !== window.top) return false;
    if (message?.type === "getStatus") {
      const appliedFonts = detection.appliedFonts || [];
      sendResponse({
        ...detection,
        htmlLang: document.documentElement?.lang || "",
        pageVariant: detection.variant,
        detectedVariants: detection.variant
          ? Array.from(new Set([detection.variant, ...fallbackController.detectedLocalVariants]))
          : [],
        hostname: location.hostname,
        siteOverride: getSiteOverride(settings),
        siteDomain: currentSiteDomain(),
        hostnameChoice: settings.siteOverrides[location.hostname],
        domainChoice: currentSiteDomain() ? settings.siteDomainOverrides[currentSiteDomain()!] : undefined,
        fallbackChoice: !settings.simpleMode ? appliedFonts.join(", ") : "",
        simpleMode: Boolean(settings.simpleMode),
        simpleLang: simpleMode.appliedLang
      });
      return false;
    }
    if (message?.type === "setSiteOverride") {
      (async () => {
        const reply = await chrome.runtime.sendMessage({
          type: "editSiteRule",
          scope: message.scope || "hostname",
          hostname: location.hostname,
          value: message.value
        });
        if (!reply.ok) throw new Error(reply.error);
        await loadSettings();
        pageObserver.configure();
        updates.requestFullScan(true);
        await run();
        sendResponse({ ok: true });
      })().catch((error: unknown) => sendResponse({ ok: false, error: String(error) }));
      return true;
    }
    return false;
  });

  chrome.storage.onChanged.addListener(async (changes, area) => {
    if (area !== "sync") return;
    // Re-derive from raw stored values, as the initial load does. Derived
    // fields such as trustWindowsFonts must not feed back into the next change.
    for (const [key, { newValue }] of Object.entries(changes)) {
      if (!SETTINGS_STORAGE_KEYS.includes(key)) continue;
      if (newValue === undefined) delete storedSettings[key];
      else storedSettings[key] = newValue;
    }
    const changedKeys = Object.keys(changes).filter((key) => key in DEFAULTS);
    if (!changedKeys.length) return;
    const previousSiteChoice = getSiteOverride(settings);
    settings = settingsFromStorage(storedSettings);
    // Keep the maps current so deleting a hostname exception later inherits
    // the newest domain choice, without rescanning unrelated pages now.
    if (changedKeys.every((key) => key === "siteOverrides" || key === "siteDomainOverrides") &&
        getSiteOverride(settings) === previousSiteChoice) return;
    pageObserver.configure();
    updates.requestFullScan(true);
    await run();
  });

  // An SPA can restore already-existing content on Back without changing any
  // text nodes observed by PageObserver. History traversal is therefore a
  // separate reason to reconsider the page sample and its applied styles.
  window.addEventListener("popstate", () => {
    if (settings.simpleMode || !settings.dynamicDetection) return;
    updates.requestFullScan(true);
    requestRunForQueuedWork();
  });

  // Returning through the back/forward cache resets the tab's icon while this
  // page keeps its corrections and has no other reason to run.
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) reportActionState();
  });

  (async () => {
    await Promise.all([loadSettings(), initializeSiteDomain()]);
    pageObserver.configure();
    await run();
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", () => {
        pageObserver.configure();
        updates.requestFullScan(true);
        scheduleRun(0);
      }, { once: true });
    }
    // Website styles can change without a DOM mutation once a stylesheet or
    // font metadata arrives. A finished on-demand font subset alone changes no
    // computed stack or preservation input, so it does not rescan the page.
    let forceStyleRescan = false;
    const scheduleStyleRescan = (onlyIfFontMetadataChanged: boolean): void => {
      if (settings.simpleMode) return;
      fontSupport.markMetadataDirty();
      if (pageIsDormant()) return;
      if (!onlyIfFontMetadataChanged) forceStyleRescan = true;
      if (fontRefreshTimer) clearTimeout(fontRefreshTimer);
      fontRefreshTimer = setTimeout(() => {
        fontRefreshTimer = 0;
        const metadataChanged = fontSupport.refreshCustomFonts();
        const force = forceStyleRescan;
        forceStyleRescan = false;
        if (!force && !metadataChanged) return;
        updates.requestFullScan(false);
        scheduleRun(0);
      }, 120);
    };
    void document.fonts.ready.then(() => scheduleStyleRescan(false));
    document.fonts.addEventListener?.("loadingdone", () => scheduleStyleRescan(true));
    // Insertion is observed before a linked stylesheet applies; rescan on load.
    document.addEventListener("load", (event) => {
      if (event.target instanceof HTMLLinkElement && event.target.relList.contains("stylesheet")) {
        scheduleStyleRescan(false);
      }
    }, true);
  })();
}

startContentApplication();
