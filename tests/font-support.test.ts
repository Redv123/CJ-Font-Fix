import { describe, expect, it, vi } from "vitest";
import { FontSupport, installedCjkFamilies, regionalVariantForFamily } from "../src/fonts/font-support";
import { DEFAULTS } from "../src/settings/defaults";

describe("regional CJK font names", () => {
  it("distinguishes regional Noto and Source Han families", () => {
    expect(regionalVariantForFamily("Noto Sans CJK SC")).toBe("sc");
    expect(regionalVariantForFamily("Noto Sans CJK TC")).toBe("tc");
    expect(regionalVariantForFamily("Noto Sans CJK JP")).toBe("jp");
    expect(regionalVariantForFamily("Source Han Serif JP")).toBe("jp");
  });

  it("recognizes common platform-specific regional families", () => {
    expect(regionalVariantForFamily("Microsoft YaHei")).toBe("sc");
    expect(regionalVariantForFamily("Microsoft JhengHei")).toBe("tc");
    expect(regionalVariantForFamily("Yu Gothic")).toBe("jp");
  });

  it("recognizes regional Windows and macOS families common in website stacks", () => {
    const expected = {
      sc: ["SimHei", "黑体", "KaiTi", "楷体", "STHeiti", "STXihei", "STSong", "STKaiti",
        "华文黑体", "华文宋体", "微软雅黑", "DengXian"],
      tc: ["DFKai-SB", "標楷體", "LiHei Pro", "LiSong Pro", "Apple LiGothic", "Hiragino Sans TC",
        "MingLiU_HKSCS"],
      jp: ["MS PGothic", "MS UI Gothic", "MS PMincho", "ＭＳ Ｐゴシック", "Osaka", "BIZ UDPGothic",
        "ヒラギノ角ゴ Pro W3", "ヒラギノ角ゴ ProN W3", "ヒラギノ角ゴシック", "ヒラギノ明朝 ProN W6",
        "ヒラギノ丸ゴ ProN W4", "游ゴシック", "游ゴシック体", "游明朝", "Hiragino Kaku Gothic Pro"]
    } as const;
    for (const [variant, names] of Object.entries(expected)) {
      for (const name of names) expect(regionalVariantForFamily(name), name).toBe(variant);
    }
    expect(regionalVariantForFamily("Hiragino Sans GB")).toBe("sc");
    expect(regionalVariantForFamily("Hiragino Sans")).toBe("jp");
  });

  it("does not infer a region from small-caps suffixes or partial Kai and Song names", () => {
    for (const name of ["Alegreya SC", "Cormorant SC", "Playfair Display SC", "LXGW WenKai",
      "LXGW WenKai TC", "AR PL UKai CN", "TW-Kai", "STFangsong", "FangSong"]) {
      expect(regionalVariantForFamily(name), name).toBeNull();
    }
  });

  it("leaves region-neutral CJK families unresolved", () => {
    expect(regionalVariantForFamily("WenQuanYi Micro Hei")).toBeNull();
    expect(regionalVariantForFamily("Arial")).toBeNull();
  });

  it("does not preserve an available SC family when JP is required", () => {
    const support = new FontSupport();
    support.setInstalledFamilies(installedCjkFamilies([{ fontId: "Noto Sans CJK SC", displayName: "Noto Sans CJK SC" }]));
    const settings = { ...DEFAULTS, preserveWebsiteFonts: true };
    expect(support.preservationFor(["Noto Sans CJK SC", "sans-serif"], settings, "jp"))
      .toBe(false);
    expect(support.preservationFor(["Noto Sans CJK SC", "sans-serif"], settings, "sc"))
      .toBe(true);
    expect(support.preservationFor(["Noto Sans CJK SC", "sans-serif"], {
      ...settings, preserveWebsiteFonts: false
    }, "sc")).toBe(false);
    expect(support.preservationFor(["sans-serif", "Noto Sans CJK SC"], settings, "sc"))
      .toBe(false);
  });

  it("matches font IDs and display names without case, spacing, or surrounding quotes", () => {
    const support = new FontSupport();
    support.setInstalledFamilies(installedCjkFamilies([{ fontId: " NotoSansCJKSC ", displayName: " Noto Sans CJK SC " }]));
    expect(support.preservationFor(["notosanscjksc", "sans-serif"], DEFAULTS, "sc")).toBe(true);
    expect(support.preservationFor([' "noto sans cjk sc" ', "sans-serif"], DEFAULTS, "sc")).toBe(true);
    support.setInstalledFamilies([]);
    expect(support.preservationFor(["Noto Sans CJK SC", "sans-serif"], DEFAULTS, "sc")).toBe(false);
  });

  it("retains only installed names eligible for the website-font preservation decision", () => {
    const support = new FontSupport();
    const families = installedCjkFamilies([
      { fontId: "Arial", displayName: "Arial" },
      { fontId: "Times New Roman", displayName: "Times New Roman" },
      { fontId: "Noto Color Emoji", displayName: "Noto Color Emoji" },
      { fontId: "NotoSansCJKSC", displayName: "Unclassified Display Alias" },
      { fontId: "Unclassified Font ID", displayName: "PingFang SC" },
      { fontId: "FandolFang", displayName: "仿宋" }
    ]);
    expect(families).toEqual(["notosanscjksc", "pingfang sc", "fandolfang", "仿宋"]);
    support.setInstalledFamilies(families);
    for (const family of ["Arial", "Times New Roman", "Noto Color Emoji",
      "Unclassified Display Alias", "Unclassified Font ID"]) {
      expect(support.preservationFor([family, "sans-serif"], DEFAULTS, "sc")).toBe(false);
    }
    for (const family of ["NotoSansCJKSC", "PingFang SC", "FandolFang", "仿宋"]) {
      expect(support.preservationFor([family, "sans-serif"], DEFAULTS, "sc")).toBe(true);
    }
  });

  it("preserves an available Fangsong for Chinese, but not Japanese", () => {
    const support = new FontSupport();
    support.setInstalledFamilies(installedCjkFamilies(["FangSong", "FangSong SC", "STFangsong", "仿宋", "FandolFang"]
      .map((name) => ({ fontId: name, displayName: name }))));
    expect(support.preservationFor(["FangSong", "sans-serif"], DEFAULTS, "sc")).toBe(true);
    expect(support.preservationFor(["FangSong SC", "sans-serif"], DEFAULTS, "tc")).toBe(true);
    expect(support.preservationFor(["STFangsong", "sans-serif"], DEFAULTS, "sc")).toBe(true);
    expect(support.preservationFor(["仿宋", "sans-serif"], DEFAULTS, "tc")).toBe(true);
    expect(support.preservationFor(["FandolFang", "sans-serif"], DEFAULTS, "sc")).toBe(true);
    expect(support.preservationFor(["FangSong", "sans-serif"], DEFAULTS, "jp")).toBe(false);
    expect(support.preservationFor(["STFangsong", "sans-serif"], DEFAULTS, "jp")).toBe(false);
    expect(support.preservationFor(
      ["FangSong SC", "sans-serif"], { ...DEFAULTS, preserveWebsiteFonts: false }, "sc"
    )).toBe(false);
  });

  it("does not preserve missing fonts even when Canvas measurements would vary", () => {
    let width = 100;
    const createElement = vi.fn(() => ({
      getContext: () => ({ font: "", measureText: () => ({ width: width += 0.01 }) })
    }));
    vi.stubGlobal("document", {
      createElement
    });
    try {
      const support = new FontSupport();
      support.setInstalledFamilies(installedCjkFamilies([{ fontId: "Arial", displayName: "Arial" }]));
      for (const family of ["Microsoft YaHei", "PingFang SC", "FangSong", "CJK Missing Font"]) {
        expect(support.preservationFor([family, "sans-serif"], DEFAULTS, "sc")).toBe(false);
      }
      expect(createElement).not.toHaveBeenCalled();
      expect(new FontSupport().preservationFor(["Microsoft YaHei", "sans-serif"], DEFAULTS, "sc"))
        .toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("Linux system replacements for Windows CJK fonts", () => {
  it("trusts supported declarations without requiring an installed family", () => {
    const support = new FontSupport();
    support.setPlatform("linux");
    for (const [variant, names] of [
      ["sc", ["Microsoft YaHei", "微软雅黑", "SimSun", "NSimSun", "新宋体"]],
      ["tc", ["Microsoft JhengHei UI", "微軟正黑體", "MingLiU", "新細明體"]],
      ["jp", ["MS Gothic", "ＭＳ 明朝", "MS UI Gothic", "Meiryo", "メイリオ", "Meiryo UI", "Yu Gothic UI"]]
    ] as const) {
      for (const name of names) {
        expect(support.preservationFor([name, "sans-serif"], DEFAULTS, variant), name).toBe(true);
      }
    }
    expect(support.preservationFor([' "microsoft yahei" ', "sans-serif"], DEFAULTS, "sc")).toBe(true);
  });

  it("does not assume all Windows fonts or arbitrary names have configured substitutes", () => {
    const support = new FontSupport();
    support.setPlatform("linux");
    for (const name of ["BIZ UDGothic", "DengXian", "KaiTi", "Missing CJK Font",
      "Microsoft YaHei Missing", "Arial", "PingFang SC"]) {
      expect(support.preservationFor([name, "sans-serif"], DEFAULTS, "sc"), name).toBe(false);
    }
  });

  it("retains regional decisions and the first generic boundary", () => {
    const support = new FontSupport();
    support.setPlatform("linux");
    expect(support.preservationFor(["微软雅黑", "sans-serif"], DEFAULTS, "jp")).toBe(false);
    expect(support.preservationFor(["Microsoft YaHei", "sans-serif"], DEFAULTS, "tc")).toBe(false);
    expect(support.preservationFor(["MS UI Gothic", "sans-serif"], DEFAULTS, "sc")).toBe(false);
    expect(support.preservationFor(["sans-serif", "Microsoft YaHei"], DEFAULTS, "sc")).toBe(false);
    expect(support.preservationFor(["Arial", "SimSun", "sans-serif"], DEFAULTS, "sc")).toBe(true);
  });

  it("honors both switches and never enables alias trust outside Linux", () => {
    const support = new FontSupport();
    for (const os of [null, "win", "mac", "cros"] as const) {
      support.setPlatform(os);
      expect(support.preservationFor(["Microsoft YaHei", "sans-serif"], DEFAULTS, "sc")).toBe(false);
    }
    support.setPlatform("linux");
    expect(support.preservationFor(["Microsoft YaHei", "sans-serif"], {
      ...DEFAULTS, trustWindowsFonts: false
    }, "sc")).toBe(false);
    expect(support.preservationFor(["Microsoft YaHei", "sans-serif"], {
      ...DEFAULTS, preserveWebsiteFonts: false
    }, "sc")).toBe(false);
    // Disabling the exception does not stop ordinary installed-font preservation.
    support.setInstalledFamilies(installedCjkFamilies([{ fontId: "Microsoft YaHei", displayName: "Microsoft YaHei" }]));
    expect(support.preservationFor(["Microsoft YaHei", "sans-serif"], {
      ...DEFAULTS, trustWindowsFonts: false
    }, "sc")).toBe(true);
  });
});

describe("installed Windows and macOS regional fonts", () => {
  const installed = (os: "win" | "mac", names: string[]): FontSupport => {
    const support = new FontSupport();
    support.setPlatform(os);
    support.setInstalledFamilies(installedCjkFamilies(names.map((name) => ({ fontId: name, displayName: name }))));
    return support;
  };

  it("preserves an installed family only for its own region", () => {
    const windows = installed("win", ["Microsoft YaHei", "MS PGothic", "MS UI Gothic", "DFKai-SB", "KaiTi"]);
    for (const [family, own] of [["MS PGothic", "jp"], ["MS UI Gothic", "jp"], ["DFKai-SB", "tc"],
      ["KaiTi", "sc"]] as const) {
      for (const variant of ["sc", "tc", "jp"] as const) {
        expect(windows.preservationFor([family, "sans-serif"], DEFAULTS, variant), `${family} ${variant}`)
          .toBe(variant === own);
      }
    }
    const mac = installed("mac", ["Hiragino Sans TC", "STHeiti", "LiSong Pro", "Osaka", "ヒラギノ角ゴ ProN W3"]);
    for (const [family, own] of [["Hiragino Sans TC", "tc"], ["STHeiti", "sc"], ["LiSong Pro", "tc"],
      ["Osaka", "jp"], ["ヒラギノ角ゴ ProN W3", "jp"]] as const) {
      for (const variant of ["sc", "tc", "jp"] as const) {
        expect(mac.preservationFor([family, "sans-serif"], DEFAULTS, variant), `${family} ${variant}`)
          .toBe(variant === own);
      }
    }
  });

  it("does not preserve listed families that the browser font list lacks", () => {
    const support = installed("win", ["Microsoft YaHei"]);
    for (const family of ["KaiTi", "DFKai-SB", "BIZ UDGothic", "Meiryo"]) {
      expect(support.preservationFor([family, "sans-serif"], DEFAULTS, "sc"), family).toBe(false);
    }
  });
});

describe("website-declared font faces", () => {
  it("preserves a declared CJK family with unloaded subsets, not failed faces", () => {
    vi.stubGlobal("document", {
      fonts: [
        { family: "Site CJK", unicodeRange: "U+4E00-9FFF", status: "unloaded" },
        { family: "Broken CJK", unicodeRange: "U+4E00-9FFF", status: "error" }
      ]
    });
    try {
      const support = new FontSupport();
      support.refreshCustomFonts();
      expect(support.preservationFor(["Site CJK", "sans-serif"], DEFAULTS, "sc")).toBe(true);
      expect(support.preservationFor(["Site CJK", "sans-serif"], {
        ...DEFAULTS, preserveWebsiteFonts: false
      }, "sc")).toBe(false);
      expect(support.preservationFor(["Broken CJK", "sans-serif"], DEFAULTS, "sc")).toBe(false);
      vi.stubGlobal("document", { fonts: [] });
      support.markMetadataDirty();
      support.refreshCustomFonts();
      expect(support.preservationFor(["Site CJK", "sans-serif"], DEFAULTS, "sc")).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});


describe("small declared CJK sets", () => {
  function metadata(faces: { family: string; unicodeRange: string; status?: string }[]) {
    vi.stubGlobal("document", { fonts: faces.map((face) => ({ status: "unloaded", ...face })) });
    const support = new FontSupport();
    support.refreshCustomFonts();
    return support;
  }

  it("keeps a two-character logo but checks uncovered prose in the same family", () => {
    try {
      const support = metadata([
        { family: "Site Logo", unicodeRange: "U+54C1" },
        { family: "Site Logo", unicodeRange: "U+724C" },
        { family: "Site Logo", unicodeRange: "U+54C1, U+724C" }
      ]);
      const decision = support.preservationFor(["Site Logo", "sans-serif"], DEFAULTS, "sc");
      expect(decision).toBeInstanceOf(RegExp);
      const uncovered = decision as RegExp;
      expect(uncovered.test("Brand 品牌 123")).toBe(false);
      expect(uncovered.test("品牌中文")).toBe(true);
      expect(uncovered.test("中文正文")).toBe(true);
      // No global RegExp cursor: repeated calls and different owners are independent.
      expect(uncovered.test("品牌")).toBe(false);
      expect(support.preservationFor(["Site Logo", "sans-serif"], DEFAULTS, "sc")).toBe(decision);
      expect(support.preservationFor(["Site Logo", "sans-serif"], {
        ...DEFAULTS, preserveWebsiteFonts: false
      }, "sc")).toBe(false);
    } finally { vi.unstubAllGlobals(); }
  });

  it("does not generalize the Gemini symbol subset to arbitrary Chinese text", () => {
    try {
      const support = metadata([{ family: "Google Sans Flex", status: "loaded",
        unicodeRange: "U+2003, U+3000, U+3002, U+4E00, U+FE12, U+16FE1, U+1B170-1B2FB" }]);
      const decision = support.preservationFor(["Google Sans Flex", "sans-serif"], DEFAULTS, "sc") as RegExp;
      expect(decision.test("一")).toBe(false);
      expect(decision.test("一段中文")).toBe(true);
    } finally { vi.unstubAllGlobals(); }
  });

  it("unites small subsets without counting duplicates and retains the broad fast path", () => {
    try {
      const support = metadata([
        { family: "Split", unicodeRange: "U+4E00-4E0F" },
        { family: "Split", unicodeRange: "U+4E0F" },
        { family: "Large", unicodeRange: "U+4E00-9FFF" },
        { family: "Combined", unicodeRange: "U+4E00-4E08" },
        { family: "Combined", unicodeRange: "U+4E09-4E10" },
        { family: "Failed", unicodeRange: "U+4E00-9FFF", status: "error" },
        { family: "FangSong SC", unicodeRange: "U+54C1, U+724C" }
      ]);
      expect(support.preservationFor(["Split"], DEFAULTS, "sc")).toBeInstanceOf(RegExp);
      expect(support.preservationFor(["Large"], DEFAULTS, "sc")).toBe(true);
      expect(support.preservationFor(["Combined"], DEFAULTS, "sc")).toBe(true);
      expect(support.preservationFor(["Failed"], DEFAULTS, "sc")).toBe(false);
      const fangsong = support.preservationFor(["FangSong SC"], DEFAULTS, "tc") as RegExp;
      expect(fangsong.test("品牌")).toBe(false);
      expect(support.preservationFor(["FangSong SC"], DEFAULTS, "jp")).toBe(false);
    } finally { vi.unstubAllGlobals(); }
  });

  it("lets an installed CJK family after a small subset cover the remaining text", () => {
    try {
      const support = metadata([
        { family: "Site Logo", unicodeRange: "U+54C1, U+724C" },
        { family: "Site CJK", unicodeRange: "U+4E00-9FFF" }
      ]);
      support.setInstalledFamilies(installedCjkFamilies([
        { fontId: "Microsoft YaHei", displayName: "Microsoft YaHei" },
        { fontId: "Microsoft JhengHei", displayName: "Microsoft JhengHei" }
      ]));
      expect(support.preservationFor(["Site Logo", "Microsoft YaHei", "sans-serif"], DEFAULTS, "sc")).toBe(true);
      expect(support.preservationFor(["Microsoft YaHei", "Site Logo", "sans-serif"], DEFAULTS, "sc")).toBe(true);
      // A wrong-region installed family supplies the rest, so only the subset is kept.
      const wrongRegion = support.preservationFor(["Site Logo", "Microsoft YaHei", "sans-serif"], DEFAULTS, "tc") as RegExp;
      expect(wrongRegion.test("品牌")).toBe(false);
      expect(wrongRegion.test("中文")).toBe(true);
      // It also wins over a broad website family declared after it.
      const shadowed = support.preservationFor(["Microsoft JhengHei", "Site CJK", "sans-serif"], DEFAULTS, "sc") as RegExp;
      expect(shadowed.test("中文")).toBe(true);
    } finally { vi.unstubAllGlobals(); }
  });

  it("reports declared-face changes but not a subset finishing its load", () => {
    try {
      vi.stubGlobal("document", { fonts: [{ family: "Site CJK", unicodeRange: "U+4E00-4EFF", status: "unloaded" }] });
      const support = new FontSupport();
      expect(support.refreshCustomFonts()).toBe(true);
      expect(support.refreshCustomFonts()).toBe(false);
      vi.stubGlobal("document", { fonts: [{ family: "Site CJK", unicodeRange: "U+4E00-4EFF", status: "loaded" }] });
      support.markMetadataDirty();
      expect(support.refreshCustomFonts()).toBe(false);
      vi.stubGlobal("document", { fonts: [{ family: "Site CJK", unicodeRange: "U+4E00-4EFF", status: "error" }] });
      support.markMetadataDirty();
      expect(support.refreshCustomFonts()).toBe(true);
    } finally { vi.unstubAllGlobals(); }
  });

  it("combines reachable small families and invalidates patterns when metadata changes", () => {
    try {
      const support = metadata([
        { family: "Logo A", unicodeRange: "U+54C1" },
        { family: "Logo B", unicodeRange: "U+724C" }
      ]);
      const families = ["Logo A", "Logo B", "sans-serif"];
      const before = support.preservationFor(families, DEFAULTS, "sc") as RegExp;
      expect(before.test("品牌")).toBe(false);
      const unreachable = support.preservationFor(["Logo A", "sans-serif", "Logo B"], DEFAULTS, "sc") as RegExp;
      expect(unreachable.test("品牌")).toBe(true);
      vi.stubGlobal("document", { fonts: [{ family: "Logo A", unicodeRange: "U+4E00-9FFF", status: "loaded" }] });
      support.markMetadataDirty();
      support.refreshCustomFonts();
      expect(support.preservationFor(families, DEFAULTS, "sc")).toBe(true);
    } finally { vi.unstubAllGlobals(); }
  });
});
