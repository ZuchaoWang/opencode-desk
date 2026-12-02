// Tests for the browser-side scrubbing of provider error text. The function
// is best-effort by design: ordinary failure reasons pass through so the
// user can act on them, while anything that looks like a link, a credential,
// or a raw key is replaced before it can reach the browser.
import { describe, expect, it } from "vitest";
import { redactForBrowser } from "../../src/common/redact.js";

describe("redactForBrowser", () => {
  it("passes an ordinary failure reason through unchanged", () => {
    expect(redactForBrowser("Rate limit reached. Try again in 20 seconds.")).toBe(
      "Rate limit reached. Try again in 20 seconds.",
    );
  });

  it("collapses whitespace, including newlines, to single spaces and trims", () => {
    expect(redactForBrowser("line one\n  line two\ttabbed  ")).toBe("line one line two tabbed");
  });

  it("replaces every URL with [link]", () => {
    expect(redactForBrowser("failed https://api.vendor.com/v1?key=abc and http://x.dev/path")).toBe(
      "failed [link] and [link]",
    );
  });

  it("redacts sk- and sk-ant- keys with their remainder", () => {
    expect(redactForBrowser("key sk-abc123def456 rejected")).toBe("key [redacted] rejected");
    expect(redactForBrowser("sk-ant-api03-xyz987654321")).toBe("[redacted]");
  });

  it("redacts vendor-prefixed tokens with their remainder", () => {
    expect(redactForBrowser("ghp_0123456789abcdef0123456789abcdef1234")).toBe("[redacted]");
    expect(redactForBrowser("github_pat_11ABCDE22fgh333")).toBe("[redacted]");
    expect(redactForBrowser("AKIAIOSFODNN7EXAMPLE")).toBe("[redacted]");
    expect(redactForBrowser("AIzaSyA1234567890abcdefghijklmnopqrstuv")).toBe("[redacted]");
    expect(redactForBrowser("xai-0123456789abcdef0123456789abcdef")).toBe("[redacted]");
  });

  it("redacts the token after Bearer", () => {
    expect(redactForBrowser("Authorization: Bearer abc.def_gHI123")).toBe(
      "Authorization: Bearer [redacted]",
    );
  });

  it("redacts the value of a key-like name in plain and JSON form", () => {
    expect(redactForBrowser("api_key = abc123def")).toBe("api_key = [redacted]");
    expect(redactForBrowser('"password": "hunter2"')).toBe('"password": "[redacted]"');
    expect(redactForBrowser("TOKEN:zzz")).toBe("TOKEN:[redacted]");
  });

  it("redacts unbroken runs of 40 or more key-like characters", () => {
    expect(redactForBrowser("a".repeat(40))).toBe("[redacted]");
    expect(redactForBrowser("model glm-5.3-flash stays")).toBe("model glm-5.3-flash stays");
  });

  it("handles a text that trips several rules at once", () => {
    const out = redactForBrowser(
      "call failed: https://api.vendor.com/v1/chat?continue Bearer sk-abc123def456ghijklmno api_key = rawsecretvalue123",
    );
    expect(out).not.toContain("https://");
    expect(out).not.toContain("sk-abc123");
    expect(out).not.toContain("rawsecretvalue123");
    expect(out).toContain("[link]");
    expect(out).toContain("[redacted]");
  });

  it("caps at 300 characters and ends with an ellipsis", () => {
    const out = redactForBrowser("word ".repeat(80));
    expect(out?.length).toBe(300);
    expect(out?.endsWith("…")).toBe(true);
  });

  it("returns null for an empty or whitespace-only text", () => {
    expect(redactForBrowser("")).toBeNull();
    expect(redactForBrowser("  \n\t ")).toBeNull();
  });
});
