// The read-only preview of one file. The kind from the extension decides where
// the bytes come from: `pdf` and `office` from the preview route (PDF or a
// conversion), `markdown`, `image`, `csv`, and `text` from the raw route —
// the preview route answers 415 for them. Every fetch carries the bearer
// token, so images and PDF bytes become object URLs for the DOM; they are
// revoked when the path changes or the component unmounts. Download and copy
// path always work, also when the preview itself cannot.
import { ActionIcon, Loader } from "@mantine/core";
import { IconArrowLeft } from "@tabler/icons-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { ApiError, apiFetchBlob, apiFetchText } from "../api/client";
import { previewUrl, rawUrl } from "../api/deskApi";
import { useTranslation } from "../hooks/use-language";
import { useAppDispatch, useAppSelector } from "../store";
import { sessionExpired } from "../store/session";
import styles from "../styles/files.module.css";
import {
  previewKindFor,
  previewKindUsesPreviewUrl,
  previewKindUsesRawUrl,
} from "../utils/preview-kind";
import { CsvTable } from "./csv-table";
import { Markdown } from "./markdown";
import { PdfDocument } from "./pdf-document";

type Loaded =
  | { status: "loading" }
  | { status: "ready"; kind: "pdf"; data: ArrayBuffer }
  | { status: "ready"; kind: "image"; url: string }
  | { status: "ready"; kind: "markdown" | "csv" | "text"; text: string }
  | { status: "unavailable" }
  | { status: "error"; message: string | null };

const COPY_FEEDBACK_MS = 1500;

export function FilePreview({
  projectId,
  path,
  name,
  onBack,
}: {
  projectId: string;
  path: string;
  name: string;
  onBack: () => void;
}) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const token = useAppSelector((state) => state.auth.token);
  // A `files.changed` event for this project refetches the open preview: the
  // agent may have rewritten the file.
  const filesVersion = useAppSelector((state) => state.conversation.filesVersions[projectId] ?? 0);
  const [loaded, setLoaded] = useState<Loaded>({ status: "loading" });
  const [downloading, setDownloading] = useState(false);
  const [copied, setCopied] = useState(false);
  const feedbackTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (feedbackTimer.current !== null) clearTimeout(feedbackTimer.current);
    };
  }, []);

  const kind = previewKindFor(name);

  // biome-ignore lint/correctness/useExhaustiveDependencies: filesVersion is the refetch trigger for files.changed, not a value the effect reads
  useEffect(() => {
    let detached = false;
    let objectUrl: string | null = null;
    setLoaded({ status: "loading" });

    // The same ending as the API base query: a rejected token ends the session.
    const authorize = (error: unknown): error is ApiError => {
      if (!(error instanceof ApiError)) return false;
      if (token !== null && error.status === 401) {
        dispatch(sessionExpired());
      }
      return true;
    };

    const load = async () => {
      if (kind === "none") {
        setLoaded({ status: "unavailable" });
        return;
      }
      try {
        if (previewKindUsesPreviewUrl(kind)) {
          const blob = await apiFetchBlob(previewUrl(projectId, path), { token });
          const data = await blob.arrayBuffer();
          if (detached) return;
          setLoaded({ status: "ready", kind: "pdf", data });
          return;
        }
        if (kind === "image") {
          const blob = await apiFetchBlob(rawUrl(projectId, path), { token });
          if (detached) return;
          objectUrl = URL.createObjectURL(blob);
          setLoaded({ status: "ready", kind: "image", url: objectUrl });
          return;
        }
        if (previewKindUsesRawUrl(kind)) {
          const text = await apiFetchText(rawUrl(projectId, path), { token });
          if (detached) return;
          setLoaded({ status: "ready", kind, text });
        }
      } catch (error) {
        if (detached) return;
        authorize(error);
        setLoaded({
          status: "error",
          // The preview route's own failures (415 unsupported, 422 conversion
          // failed, 5xx) all mean "no preview for this file"; other errors keep
          // the server's sentence.
          message:
            error instanceof ApiError &&
            error.status !== 415 &&
            error.status !== 422 &&
            error.status < 500
              ? error.message
              : null,
        });
      }
    };

    void load();
    return () => {
      detached = true;
      if (objectUrl !== null) URL.revokeObjectURL(objectUrl);
    };
  }, [dispatch, kind, path, projectId, filesVersion, token]);

  const download = async () => {
    setDownloading(true);
    try {
      const blob = await apiFetchBlob(rawUrl(projectId, path, { download: true }), { token });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = name;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      if (error instanceof ApiError && token !== null && error.status === 401) {
        dispatch(sessionExpired());
      }
    } finally {
      setDownloading(false);
    }
  };

  const copyPath = async () => {
    try {
      await navigator.clipboard.writeText(path);
      setCopied(true);
      if (feedbackTimer.current !== null) clearTimeout(feedbackTimer.current);
      feedbackTimer.current = setTimeout(() => setCopied(false), COPY_FEEDBACK_MS);
    } catch {
      // A browser that refuses the clipboard simply gives no feedback.
    }
  };

  let body: ReactNode;
  if (loaded.status === "loading") {
    body = (
      <div className={styles.loader}>
        <Loader size="sm" aria-label={t("Loading…")} />
      </div>
    );
  } else if (loaded.status === "unavailable") {
    body = <p className={styles.previewMessage}>{t("No preview available")}</p>;
  } else if (loaded.status === "error") {
    body = (
      <p className={styles.previewMessage}>
        {loaded.message === null ? t("This file cannot be previewed") : loaded.message}
      </p>
    );
  } else if (loaded.kind === "pdf") {
    body = <PdfDocument data={loaded.data} name={name} />;
  } else if (loaded.kind === "image") {
    // A project SVG can carry script: it renders as an image, never inline.
    body = <img className={styles.previewImage} src={loaded.url} alt={name} />;
  } else if (loaded.kind === "markdown") {
    body = (
      <div className={styles.previewMarkdown}>
        <Markdown>{loaded.text}</Markdown>
      </div>
    );
  } else if (loaded.kind === "csv") {
    body = (
      <CsvTable text={loaded.text} separator={name.toLowerCase().endsWith(".tsv") ? "\t" : ","} />
    );
  } else {
    body = <pre className={styles.previewText}>{loaded.text}</pre>;
  }

  return (
    <div className={styles.previewBox}>
      <div className={styles.previewHead}>
        <ActionIcon
          className={styles.previewBack}
          aria-label={t("Back to files")}
          variant="subtle"
          onClick={onBack}
        >
          <IconArrowLeft size={16} />
        </ActionIcon>
        <span className={styles.previewName}>{name}</span>
      </div>
      <div className={styles.previewBody}>{body}</div>
      <div className={styles.previewActions}>
        <button type="button" className={styles.treeButton} onClick={() => void copyPath()}>
          {copied ? t("Copied.") : t("Copy path")}
        </button>
        <button
          type="button"
          className={styles.treeButton}
          disabled={downloading}
          onClick={() => void download()}
        >
          {downloading ? t("Downloading…") : t("Download")}
        </button>
      </div>
    </div>
  );
}
