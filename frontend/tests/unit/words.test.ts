import { describe, expect, it } from "vitest";
import { previewWords, REASONING_PREVIEW_WORDS } from "../../src/utils/words";

const words = (count: number): string =>
  Array.from({ length: count }, (_, index) => `w${index + 1}`).join(" ");

describe("previewWords", () => {
  it("keeps a text that fits and reports that nothing was cut", () => {
    expect(previewWords("Plan first, then act.", 100)).toEqual({
      text: "Plan first, then act.",
      cut: false,
    });
    expect(previewWords(words(100), 100)).toEqual({ text: words(100), cut: false });
  });

  it("never ends the kept text with whitespace", () => {
    expect(previewWords("Plan first. \n ", 100)).toEqual({ text: "Plan first.", cut: false });
    expect(previewWords(`${words(100)} \n\t`, 100)).toEqual({ text: words(100), cut: false });
    expect(previewWords("  \n", 100)).toEqual({ text: "", cut: false });
  });

  it("cuts after the given number of words and keeps what closes the last word", () => {
    const text = `${words(99)} hundredth, and more words follow here.`;
    expect(previewWords(text, 100)).toEqual({ text: `${words(99)} hundredth,`, cut: true });
    expect(previewWords("(Plan first) then more.", 2)).toEqual({ text: "(Plan first)", cut: true });
  });

  it("counts a word of a script without spaces as one word", () => {
    // 先看 · 文件 · 再看 · 输出 · 然后
    const text = "先看文件，再看输出。然后第一步结束，第二步开始。";
    expect(previewWords(text, 5)).toEqual({ text: "先看文件，再看输出。然后", cut: true });
    // 首先 · 检查 · first · 文件
    expect(previewWords("首先检查 first 文件 then 输出", 4)).toEqual({
      text: "首先检查 first 文件",
      cut: true,
    });
  });

  it("never splits a character that takes two code units", () => {
    const preview = previewWords(`${words(100)}😀 more`, 100);
    const lastUnit = preview.text.charCodeAt(preview.text.length - 1);
    expect(lastUnit >= 0xd800 && lastUnit <= 0xdbff).toBe(false);
    expect(preview.cut).toBe(true);
  });

  it("shows a hundred words of reasoning", () => {
    expect(REASONING_PREVIEW_WORDS).toBe(100);
  });
});
