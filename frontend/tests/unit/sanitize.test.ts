import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import { describe, expect, it } from "vitest";
import { Markdown } from "../../src/components_reusable/markdown";
import { sanitizeSchema } from "../../src/components_reusable/sanitize-schema";

// Renders the shipped component: raw HTML off, the allowlist sanitizer on.
function render(source: string): string {
  return renderToStaticMarkup(createElement(Markdown, null, source));
}

// Renders the sanitize schema without react-markdown's own URL cleaning, so the
// assertions below exercise the schema's protocol list rather than the default
// url transform.
function renderWithoutUrlCleaning(source: string): string {
  return renderToStaticMarkup(
    createElement(ReactMarkdown, {
      remarkPlugins: [remarkGfm],
      rehypePlugins: [[rehypeSanitize, sanitizeSchema]],
      urlTransform: (url: string) => url,
      // biome-ignore lint/correctness/noChildrenProp: react-markdown reads the document from `children`
      children: source,
    }),
  );
}

describe("sanitize schema", () => {
  it("removes a javascript: link target", () => {
    const html = renderWithoutUrlCleaning("[click](javascript:alert(1))");
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("href=");
    expect(html).toContain("click");
  });

  it("removes a javascript: target through the shipped component too", () => {
    expect(render("[click](javascript:alert(1))")).not.toContain("javascript:");
  });

  it("removes a data: image source", () => {
    const html = renderWithoutUrlCleaning("![pixel](data:image/png;base64,AAAA)");
    expect(html).not.toContain("data:image");
    expect(html).not.toContain("src=");
  });

  it("keeps https and mailto targets", () => {
    const html = renderWithoutUrlCleaning(
      "![logo](https://example.com/logo.png) and [mail](mailto:desk@example.com)",
    );
    expect(html).toContain('src="https://example.com/logo.png"');
    expect(html).toContain('href="mailto:desk@example.com"');
  });

  it("strips event handler attributes", () => {
    const html = render('<img src="x" onerror="alert(1)">');
    expect(html).not.toContain("onerror");
    expect(html).not.toContain("alert");
  });

  it("drops a script element", () => {
    const html = render("<script>alert('xss')</script>\n\nSafe paragraph.");
    expect(html).not.toContain("<script");
    expect(html).not.toContain("alert");
    expect(html).toContain("Safe paragraph.");
  });

  it("allows class and style, never id, script, or iframe in the schema", () => {
    const wildcard = sanitizeSchema.attributes?.["*"] ?? [];
    expect(wildcard).toContain("className");
    expect(wildcard).toContain("style");
    expect(wildcard).not.toContain("id");
    expect(sanitizeSchema.tagNames).not.toContain("script");
    expect(sanitizeSchema.tagNames).not.toContain("style");
    expect(sanitizeSchema.tagNames).not.toContain("iframe");
  });

  it("drops generated anchor ids and keeps the footnote text", () => {
    const html = render("A claim[^1]\n\n[^1]: The source.");
    expect(html).not.toContain('id="');
    expect(html).toContain("The source.");
  });

  it("renders a GFM table", () => {
    const html = render("| a | b |\n| - | - |\n| 1 | 2 |");
    expect(html).toContain("<table>");
    expect(html).toContain("<td>1</td>");
  });

  it("renders math with KaTeX classes and its layout styles intact", () => {
    const html = render("Inline $x^2$ math");
    expect(html).toContain('class="katex"');
    // The sanitizer keeps KaTeX's inline styles: they carry the strut heights
    // and offsets the fraction bar and matrices are laid out with. Stripping
    // them leaves the math unreadable.
    expect(html).toContain(" style=");
  });
});
