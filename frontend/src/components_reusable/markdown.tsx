// Agent output as Markdown: GFM tables and task lists, math through KaTeX, and
// no raw HTML. This is the only Markdown renderer in the browser; the file
// preview imports it too.
import "katex/dist/katex.min.css";
import ReactMarkdown from "react-markdown";
import rehypeKatex from "rehype-katex";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { sanitizeSchema } from "./sanitize-schema";

export function Markdown({ children }: { children: string }) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm, remarkMath]}
      rehypePlugins={[rehypeKatex, [rehypeSanitize, sanitizeSchema]]}
      skipHtml
    >
      {children}
    </ReactMarkdown>
  );
}
