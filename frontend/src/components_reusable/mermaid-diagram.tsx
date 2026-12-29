// A fenced ```mermaid block rendered in the browser. The mermaid package is
// imported on demand so it stays out of the main bundle, and it renders at its
// strict security level; the SVG it returns is injected here, outside the
// Markdown sanitizer, and the page's CSP allows no inline script. Each diagram
// gets an id of its own, a changing block waits 300 ms for the text to settle,
// and a block that fails renders its code as an ordinary pre block.
import { type ReactNode, useEffect, useRef, useState } from "react";
import styles from "../styles/markdown.module.css";

type MermaidApi = typeof import("mermaid")["default"];
type BindFunctions = (element: Element) => void;

const RENDER_DELAY_MS = 300;

let mermaidPromise: Promise<MermaidApi> | null = null;

function loadMermaid(): Promise<MermaidApi> {
  if (mermaidPromise === null) {
    mermaidPromise = import("mermaid")
      .then((module) => {
        const mermaid = module.default;
        mermaid.initialize({ startOnLoad: false, securityLevel: "strict" });
        return mermaid;
      })
      .catch((error: unknown) => {
        mermaidPromise = null;
        throw error;
      });
  }
  return mermaidPromise;
}

let nextDiagramNumber = 0;

// Mermaid versions that render through the DOM can leave a temporary error
// node behind for a failed diagram. Remove anything it left outside a
// diagram we mounted ourselves.
function removeMermaidArtifacts(id: string): void {
  for (const candidate of [`d${id}`, id]) {
    const element = document.getElementById(candidate);
    if (element !== null && element.closest("[data-mermaid-diagram]") === null) {
      element.remove();
    }
  }
}

type RenderState =
  | { status: "pending" }
  | { status: "ready"; svg: string; bind: BindFunctions | undefined }
  | { status: "failed" };

export function MermaidDiagram({ code, fallback }: { code: string; fallback: ReactNode }) {
  const [state, setState] = useState<RenderState>({ status: "pending" });
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    nextDiagramNumber += 1;
    const id = `mermaid-diagram-${nextDiagramNumber}`;
    setState({ status: "pending" });

    const render = async () => {
      try {
        const mermaid = await loadMermaid();
        if (cancelled) return;
        const result = await mermaid.render(id, code);
        if (cancelled) {
          removeMermaidArtifacts(id);
          return;
        }
        setState({
          status: "ready",
          svg: result.svg,
          bind: result.bindFunctions as BindFunctions | undefined,
        });
      } catch {
        removeMermaidArtifacts(id);
        if (cancelled) return;
        setState({ status: "failed" });
      }
    };

    timer = setTimeout(() => {
      timer = null;
      void render();
    }, RENDER_DELAY_MS);

    return () => {
      cancelled = true;
      if (timer !== null) clearTimeout(timer);
    };
  }, [code]);

  useEffect(() => {
    if (state.status !== "ready") return;
    const element = containerRef.current;
    if (element === null) return;
    element.innerHTML = state.svg;
    state.bind?.(element);
  }, [state]);

  // While a diagram renders, and when it fails, its code stays visible so the
  // block never vanishes; a successful render replaces it with the diagram.
  if (state.status !== "ready") return <pre>{fallback}</pre>;
  return <div ref={containerRef} className={styles.diagram} data-mermaid-diagram="" />;
}
