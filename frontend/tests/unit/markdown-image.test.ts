import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Markdown } from "../../src/components_reusable/markdown";

function render(source: string): string {
  return renderToStaticMarkup(createElement(Markdown, null, source));
}

describe("Markdown images", () => {
  it("shows the alternative text of a relative image when there is no project", () => {
    const html = render("![Survey chart](picture.png)");
    expect(html).toContain("Survey chart");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("picture.png");
  });

  it("shows the file name of a relative image without alternative text", () => {
    const html = render("![](notes/picture.png)");
    expect(html).toContain("picture.png");
    expect(html).not.toContain("<img");
  });

  it("keeps a remote image as plain img markup", () => {
    const html = render("![Logo](https://example.com/logo.png)");
    expect(html).toContain("<img");
    expect(html).toContain('src="https://example.com/logo.png"');
    expect(html).toContain('alt="Logo"');
  });
});
