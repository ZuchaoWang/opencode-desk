import { describe, expect, it } from "vitest";
import { translate } from "../../src/i18n";
import { en } from "../../src/i18n/en";
import { zh } from "../../src/i18n/zh";

describe("i18n", () => {
  it("defines the same message keys in English and Chinese", () => {
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort());
  });

  it("has a non-empty label for every key in both languages", () => {
    for (const key of Object.keys(en)) {
      expect(en[key as keyof typeof en].trim()).not.toBe("");
      expect(zh[key as keyof typeof en].trim()).not.toBe("");
    }
  });

  it("returns the English label by default", () => {
    expect(translate("en", "Settings")).toBe("Settings");
    expect(translate("en", "Files")).toBe("Files");
  });

  it("returns the Chinese label when asked for it", () => {
    expect(translate("zh", "Settings")).toBe("设置");
    expect(translate("zh", "Files")).toBe("文件");
  });

  it("interpolates named parameters in both languages", () => {
    expect(translate("en", "conversationCount", { count: 3 })).toBe("3 conversations");
    expect(translate("zh", "conversationCount", { count: 3 })).toBe("3 个对话");
    expect(translate("en", "showMore", { count: 2 })).toBe("Show more · 2");
    expect(translate("zh", "showMore", { count: 2 })).toBe("查看更多 · 2");
  });

  it("leaves an unknown placeholder in place instead of printing null", () => {
    expect(translate("en", "conversationCount")).toBe("{count} conversations");
  });
});
