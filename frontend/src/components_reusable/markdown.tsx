// Agent output as Markdown: GFM tables and task lists, math through KaTeX, and
// no raw HTML. This is the only Markdown renderer in the browser; the file
// preview imports it too. Images with a relative source resolve inside the
// project and are fetched with the bearer token, and a fenced mermaid block
// renders as a diagram.
import type { Element, ElementContent } from "hast";
import { type ComponentPropsWithoutRef, type ReactNode, useMemo } from "react";
import ReactMarkdown, { type Components, type ExtraProps } from "react-markdown";
import rehypeKatex from "rehype-katex";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import mediaStyles from "../styles/markdown.module.css";
import { resolveProjectImagePath } from "../utils/project-image-path";
import { MermaidDiagram } from "./mermaid-diagram";
import { ProjectImage } from "./project-image";
import { sanitizeSchema } from "./sanitize-schema";

import "katex/dist/katex.min.css";

export interface MarkdownProps {
  children: string;
  // The project and the folder inside it, project-relative, that relative
  // image paths are resolved against: a file preview passes the Markdown
  // file's folder, the transcript passes the project root. Without a project
  // a relative image shows its alternative text.
  project?: string;
  folder?: string;
}

const REMOTE_IMAGE = /^https?:\/\//i;

// The text shown when an image has no source, no project, or cannot be
// fetched: its alternative text, or the file name when it has none.
function imageFallbackText(alt: string | undefined, source: string | undefined): string {
  const altText = alt ?? "";
  if (altText.trim() !== "") return altText;
  if (source === undefined || source === "") return "";
  const withoutQuery = source.replace(/[?#].*$/, "");
  const segments = withoutQuery.split("/").filter((segment) => segment !== "");
  const name = segments[segments.length - 1] ?? "";
  if (name === "") return source;
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

type MarkdownImageProps = ComponentPropsWithoutRef<"img"> &
  ExtraProps & {
    project?: string | undefined;
    folder?: string | undefined;
  };

function MarkdownImage({ src, alt, title, className, project, folder }: MarkdownImageProps) {
  const classes = className === undefined ? mediaStyles.image : `${mediaStyles.image} ${className}`;
  if (src === undefined || src === "") {
    const fallback = imageFallbackText(alt, src);
    return fallback === "" ? null : <span className={mediaStyles.imageFallback}>{fallback}</span>;
  }
  if (REMOTE_IMAGE.test(src)) {
    // Remote http(s) images keep their plain markup; the page's Content
    // Security Policy refuses the load.
    return <img className={classes} src={src} alt={alt ?? ""} title={title} />;
  }
  const resolved = resolveProjectImagePath(src, folder);
  if (project === undefined || resolved === null) {
    return <span className={mediaStyles.imageFallback}>{imageFallbackText(alt, src)}</span>;
  }
  return (
    <ProjectImage
      key={`${project}\u0000${resolved}`}
      project={project}
      path={resolved}
      alt={alt ?? ""}
      title={title}
      className={classes}
      fallback={imageFallbackText(alt, resolved)}
    />
  );
}

function textContent(node: ElementContent): string {
  if (node.type === "text") return node.value;
  if (node.type === "element") return node.children.map(textContent).join("");
  return "";
}

// The code of a fenced mermaid block, detected by its pre > code structure
// and the language-mermaid class.
function mermaidSource(node: Element | undefined): string | null {
  if (node === undefined) return null;
  const code = node.children.find(
    (child): child is Element => child.type === "element" && child.tagName === "code",
  );
  if (code === undefined) return null;
  const className: unknown = code.properties?.className;
  const classes = Array.isArray(className)
    ? className.map((value) => String(value))
    : typeof className === "string"
      ? className.split(/\s+/)
      : [];
  if (!classes.includes("language-mermaid")) return null;
  return code.children.map(textContent).join("");
}

function MarkdownPre({ node, children, ...rest }: ComponentPropsWithoutRef<"pre"> & ExtraProps) {
  const source = mermaidSource(node);
  if (source !== null) return <MermaidDiagram code={source} fallback={children} />;
  return <pre {...rest}>{children}</pre>;
}

function buildComponents(project: string | undefined, folder: string | undefined): Components {
  const imageComponent = (props: ComponentPropsWithoutRef<"img"> & ExtraProps): ReactNode => (
    <MarkdownImage {...props} project={project} folder={folder} />
  );
  return { img: imageComponent, pre: MarkdownPre };
}

export function Markdown({ children, project, folder }: MarkdownProps) {
  const components = useMemo(() => buildComponents(project, folder), [project, folder]);
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm, remarkMath]}
      rehypePlugins={[rehypeKatex, [rehypeSanitize, sanitizeSchema]]}
      skipHtml
      components={components}
    >
      {children}
    </ReactMarkdown>
  );
}
