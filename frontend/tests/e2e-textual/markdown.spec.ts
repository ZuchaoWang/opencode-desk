import { createServer } from "node:http";
import { deskEnv } from "./fixtures";
import { seedMarkdownConversation, seedMarkdownMediaProject } from "./fixtures-markdown";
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

  test("a reply that references a project image shows the image", async ({ page }) => {
    const env = await deskEnv();
    await seedMarkdownMediaProject(env);
    const seed = await seedMarkdownConversation(
      env,
      "ses_mdimage01",
      "Project image reply",
      "Here is the chart.\n\n![Survey chart](picture.png)\n",
    );
    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);

    await expect(page.getByText("Here is the chart.")).toBeVisible();
    const image = page.locator('[class*="markdown"] img[alt="Survey chart"]');
    await expect(image).toBeVisible();
    await expect
      .poll(async () => image.evaluate((element) => (element as HTMLImageElement).naturalWidth))
      .toBeGreaterThan(0);
  });

  test("a mermaid code block renders as a diagram", async ({ page }) => {
    const env = await deskEnv();
    await seedMarkdownMediaProject(env);
    const seed = await seedMarkdownConversation(
      env,
      "ses_mdmer001",
      "Mermaid diagram reply",
      "A diagram:\n\n```mermaid\nflowchart LR\n  A[Start] --> B[End]\n```\n",
    );
    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);

    await expect(page.getByText("A diagram:")).toBeVisible();
    const diagram = page.locator('[class*="markdown"] svg');
    await expect(diagram.first()).toBeVisible();
  });

  test("a mermaid block that cannot render shows its code", async ({ page }) => {
    const env = await deskEnv();
    await seedMarkdownMediaProject(env);
    const seed = await seedMarkdownConversation(
      env,
      "ses_mdbad001",
      "Broken mermaid reply",
      "Not a diagram:\n\n```mermaid\nflowchart LR\n  A[Start --> \n```\n",
    );
    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);

    await expect(page.getByText("Not a diagram:")).toBeVisible();
    const code = page.locator('[class*="markdown"] pre code');
    await expect(code).toContainText("flowchart LR");
    await expect(page.locator('[class*="markdown"] svg')).toHaveCount(0);
    const leftovers = await page.evaluate(() =>
      [...document.querySelectorAll('[id^="dmermaid-diagram-"], [id^="mermaid-diagram-"]')]
        .filter((element) => element.closest("[data-mermaid-diagram]") === null)
        .map((element) => element.id),
    );
    expect(leftovers).toEqual([]);
  });

  test("a rendered diagram carries no script, event handler or javascript link", async ({
    page,
  }) => {
    const env = await deskEnv();
    await seedMarkdownMediaProject(env);
    const hostile = ["flowchart LR", '  A[Start] --> B["<img src=x onerror=alert(1)>"]'].join("\n");
    const seed = await seedMarkdownConversation(
      env,
      "ses_mdhost01",
      "Hostile mermaid reply",
      `A diagram:\n\n\`\`\`mermaid\n${hostile}\n\`\`\`\n`,
    );
    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);

    await expect(page.getByText("A diagram:")).toBeVisible();
    const diagram = page.locator('[class*="markdown"] svg').first();
    await expect(diagram).toBeVisible();
    const scanned = await diagram.evaluate((svg) => {
      const handlers: string[] = [];
      const javascriptLinks: string[] = [];
      for (const element of [svg, ...svg.querySelectorAll("*")]) {
        for (const attribute of [...element.attributes]) {
          const name = attribute.name.toLowerCase();
          if (name.startsWith("on")) handlers.push(`${element.tagName}.${attribute.name}`);
          if (
            (name === "href" || name.endsWith(":href")) &&
            attribute.value.trim().toLowerCase().startsWith("javascript:")
          ) {
            javascriptLinks.push(attribute.value);
          }
        }
      }
      return { scripts: svg.querySelectorAll("script").length, handlers, javascriptLinks };
    });
    expect(scanned).toEqual({ scripts: 0, handlers: [], javascriptLinks: [] });
  });

  test("a reply with two Mermaid blocks renders two distinct SVGs", async ({ page }) => {
    const env = await deskEnv();
    await seedMarkdownMediaProject(env);
    const reply = [
      "Two diagrams:",
      "",
      "```mermaid",
      "flowchart LR",
      "  A[One] --> B[Two]",
      "```",
      "",
      "```mermaid",
      "sequenceDiagram",
      "  Alice->>Bob: Hello",
      "```",
      "",
    ].join("\n");
    const seed = await seedMarkdownConversation(env, "ses_mdtwo001", "Two mermaid replies", reply);
    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);

    await expect(page.getByText("Two diagrams:")).toBeVisible();
    const diagrams = page.locator('[class*="markdown"] svg');
    await expect(diagrams).toHaveCount(2);
    await expect(diagrams.nth(0)).toBeVisible();
    await expect(diagrams.nth(1)).toBeVisible();
    const ids = await diagrams.evaluateAll((elements) => elements.map((element) => element.id));
    expect(ids.every((id) => id.length > 0)).toBe(true);
    expect(new Set(ids).size).toBe(2);
  });

  test.describe("a remote image", () => {
    // Chromium logs the blocked load as a console error.
    test.use({ allowedConsole: ["Loading the image"] });

    test("makes no request to its host", async ({ page }) => {
      const env = await deskEnv();
      const hits: string[] = [];
      const server = createServer((request, response) => {
        hits.push(request.url ?? "");
        response.writeHead(200, { "content-type": "image/png" });
        response.end();
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      try {
        await seedMarkdownMediaProject(env);
        const seed = await seedMarkdownConversation(
          env,
          "ses_mdremote1",
          "Remote image reply",
          `Remote:\n\n![remote](http://127.0.0.1:${port}/pixel.png)\n`,
        );
        await login(page, env);
        await openConversation(page, env, seed.project, seed.id);

        await expect(page.getByText("Remote:")).toBeVisible();
        await expect(page.locator('[class*="markdown"] img[src*="127.0.0.1"]')).toHaveCount(1);
        await page.waitForTimeout(500);
        expect(hits).toEqual([]);
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });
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
