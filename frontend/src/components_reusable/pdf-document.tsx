// One PDF page at a time on a canvas, through pdf.js. The worker loads from
// the bundled asset (`?url` import), never from a CDN, which the page CSP's
// `worker-src 'self'` allows. Rendering scales with the device pixel ratio,
// capped at 2, and the canvas is displayed at the panel's width.
import { IconChevronLeft, IconChevronRight } from "@tabler/icons-react";
import {
  GlobalWorkerOptions,
  getDocument,
  type PDFDocumentProxy,
  RenderingCancelledException,
} from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "../hooks/use-language";
import styles from "../styles/files.module.css";

GlobalWorkerOptions.workerSrc = workerUrl;

const MAX_PIXEL_RATIO = 2;

export function PdfDocument({ data, name }: { data: ArrayBuffer; name: string }) {
  const { t } = useTranslation();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [page, setPage] = useState(1);
  const [failed, setFailed] = useState(false);

  // One loading task per byte buffer. `getDocument` transfers the buffer to
  // the worker, so a copy keeps the caller's bytes reusable. Destroying the
  // task destroys the document and the worker with it.
  useEffect(() => {
    let detached = false;
    const task = getDocument({ data: new Uint8Array(data.slice(0)) });
    task.promise
      .then((loaded) => {
        if (detached) {
          void task.destroy();
          return;
        }
        setPdf(loaded);
        setPage(1);
      })
      .catch(() => {
        if (!detached) setFailed(true);
      });
    return () => {
      detached = true;
      setPdf(null);
      void task.destroy();
    };
  }, [data]);

  // The current page onto the canvas. A page change cancels the render in
  // flight instead of fighting it for the canvas.
  useEffect(() => {
    if (pdf === null) return;
    const canvas = canvasRef.current;
    if (canvas === null) return;
    let cancelled = false;
    let task: { cancel: () => void } | null = null;

    const render = async () => {
      const page_ = await pdf.getPage(page);
      if (cancelled) return;
      const ratio = Math.min(MAX_PIXEL_RATIO, window.devicePixelRatio || 1);
      const viewport = page_.getViewport({ scale: ratio });
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      const context = canvas.getContext("2d");
      if (context === null) return;
      const renderTask = page_.render({ canvas, canvasContext: context, viewport });
      task = renderTask;
      await renderTask.promise;
    };

    render().catch((error: unknown) => {
      if (cancelled || error instanceof RenderingCancelledException) return;
      setFailed(true);
    });
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [pdf, page]);

  if (failed) {
    return <p className={styles.previewMessage}>{t("This file cannot be previewed")}</p>;
  }

  const total = pdf?.numPages ?? 0;
  const current = Math.min(page, Math.max(1, total));

  return (
    <div>
      <canvas ref={canvasRef} className={styles.previewCanvas} role="img" aria-label={name} />
      <div className={styles.pdfNav}>
        <button
          type="button"
          className={styles.treeButton}
          aria-label={t("Previous page")}
          disabled={current <= 1}
          onClick={() => setPage((value) => Math.max(1, value - 1))}
        >
          <IconChevronLeft size={14} aria-hidden="true" />
        </button>
        <span className={styles.pdfNavLabel}>
          {total === 0 ? "…" : t("Page {current} of {total}", { current, total })}
        </span>
        <button
          type="button"
          className={styles.treeButton}
          aria-label={t("Next page")}
          disabled={total === 0 || current >= total}
          onClick={() => setPage((value) => Math.min(total, value + 1))}
        >
          <IconChevronRight size={14} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
