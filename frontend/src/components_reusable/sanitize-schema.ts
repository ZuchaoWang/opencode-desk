import { defaultSchema, type Options } from "rehype-sanitize";

// The allowlist for agent Markdown. It starts from GitHub's schema and changes
// three things:
//
// - only `http` and `https` images, and only `http`, `https`, and `mailto`
//   links (no `javascript:`, `data:`, or other schemes);
// - `id` and every `on*` attribute are gone (event handlers are not in the
//   default allowlist, so they stay out);
// - `className` and `style` are allowed everywhere. KaTeX renders math as
//   spans whose layout lives in class rules AND inline style attributes
//   (strut heights, fraction bar and vlist offsets); stripping the styles
//   leaves the fraction bar through its numerator and matrix entries
//   overlapping. Raw HTML never renders (`skipHtml`), so rehype-katex's own
//   output is the only thing that can carry a `style` attribute here.

const wildcardAttributes = (defaultSchema.attributes?.["*"] ?? []).filter(
  (attribute) => attribute !== "id" && attribute !== "style",
);

export const sanitizeSchema: Options = {
  ...defaultSchema,
  attributes: {
    ...defaultSchema.attributes,
    "*": [...wildcardAttributes, "className", "style"],
  },
  // GitHub's default already omits script, style, and iframe; the explicit
  // filter keeps that true if the default list ever grows.
  tagNames: defaultSchema.tagNames?.filter((tag) => tag !== "script" && tag !== "style"),
  protocols: {
    ...defaultSchema.protocols,
    src: ["http", "https"],
    href: ["http", "https", "mailto"],
  },
};
