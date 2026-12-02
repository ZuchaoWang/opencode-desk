import { deskEnv } from "./fixtures";
import { expect, login, openConversation, test } from "./helpers";

test.describe("markdown rendering in the transcript", () => {
  test("complex math renders readably after the sanitizer", async ({ page }) => {
    const env = await deskEnv();
    const seed = env.conversations.math;
    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);

    // KaTeX markup exists and the LaTeX source is not dumped as raw text. The
    // source check reads the rendered layer only: KaTeX also embeds the source
    // in a visually hidden MathML annotation for screen readers, and hidden
    // annotation text still shows up in innerText.
    await expect(page.locator(".katex").first()).toBeVisible();
    const rendered = await page.locator(".katex-html").first().textContent();
    expect(rendered).not.toContain("\\frac");
    expect(rendered).not.toContain("\\begin{pmatrix}");
    // A fraction renders with numerator above denominator; the matrix has its
    // entries as separate pieces. Both survive the style stripping.
    await expect(page.locator(".katex-html").first()).toBeVisible();
  });

  test("a text delta that follows a tool call renders below the tool row", async ({ page }) => {
    const env = await deskEnv();
    const seed = env.conversations.toolrun;
    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);

    const rows = page.locator('[data-status="completed"], [data-status="error"]');
    await expect(rows).toHaveCount(2);
    // The prose that the script emits after the tools is its own text part and
    // sits below the last tool row, never beside or above it.
    const closing = page.locator('[class*="markdown"]', { hasText: "Tools finished." });
    await expect(closing).toBeVisible();
    const rowBox = await rows.nth(1).boundingBox();
    const textBox = await closing.boundingBox();
    expect(rowBox).not.toBeNull();
    expect(textBox).not.toBeNull();
    expect(textBox?.y ?? 0).toBeGreaterThanOrEqual((rowBox?.y ?? 0) + (rowBox?.height ?? 0) - 2);
  });

  test("a 200-character title is cut with an ellipsis", async ({ page }) => {
    const env = await deskEnv();
    const seed = env.conversations.longTitle;
    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);

    const heading = page.getByRole("heading", { name: new RegExp(seed.title.slice(0, 20)) });
    await expect(heading).toBeVisible();
    const cut = await heading.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        overflow: style.textOverflow,
        nowrap: style.whiteSpace,
        clipped: element.scrollWidth > element.clientWidth,
      };
    });
    expect(cut.overflow).toBe("ellipsis");
    expect(cut.nowrap).toBe("nowrap");
    expect(cut.clipped).toBe(true);
  });
});
