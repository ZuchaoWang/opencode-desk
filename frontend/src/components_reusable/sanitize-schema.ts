import { defaultSchema, type Options } from "rehype-sanitize";

// The allowlist for agent Markdown. It starts from GitHub's schema and changes
// three things:
//
// - only `http` and `https` images, and only `http`, `https`, and `mailto`
//   links (no `javascript:`, `data:`, or other schemes);
// - `id`, `style`, and every `on*` attribute are gone (event handlers are not
//   in the default allowlist, so they stay out);
// - `className` is allowed everywhere so KaTeX's bundled CSS applies to the
//   math it renders.

const wildcardAttributes = (defaultSchema.attributes?.["*"] ?? []).filter(
  (attribute) => attribute !== "id" && attribute !== "style",
);

export const sanitizeSchema: Options = {
  ...defaultSchema,
  attributes: {
    ...defaultSchema.attributes,
    "*": [...wildcardAttributes, "className"],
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
