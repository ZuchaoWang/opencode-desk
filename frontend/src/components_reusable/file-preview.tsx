// The read-only preview of one file. The kind from the extension decides where
// the bytes come from: `pdf` and `office` from the preview route (PDF or a
// conversion), `markdown`, `image`, `csv`, and `text` from the raw route —
// the preview route answers 415 for them. Every fetch carries the bearer
// token, so images and PDF bytes become object URLs for the DOM; they are
// revoked when the path changes or the component unmounts. A name without a
// preview kind shows "No preview available" without a fetch. A 404 means the
// open path is gone: the not-found sentence shows and Download hides. Download
// and copy path always work, also when the preview itself cannot.
import { ActionIcon, Loader } from "@mantine/core";
import { IconArrowLeft } from "@tabler/icons-react";
import { type ReactNode, useEffect, useState } from "react";
import { ApiError, apiFetchBlob, apiFetchText } from "../api/client";
import { previewUrl, rawUrl } from "../api/deskApi";
import { useCopy } from "../hooks/use-copy";
import { useTranslation } from "../hooks/use-language";
import { useAppDispatch, useAppSelector } from "../store";
import { sessionExpired } from "../store/session";
import styles from "../styles/files.module.css";
import { downloadFeedback, previewFeedback } from "../utils/file-errors";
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
  | { status: "error"; notFound: boolean; message: string | null };

export function FilePreview({
  projectId,
  path,
  name,
  uploadVersion,
  onBack,
}: {
  projectId: string;
  path: string;
  name: string;
  // Bumped when an upload by this browser wrote this path: the refetch
  // trigger for the browser's own writes, as `filesVersion` is for the
  // agent's `files.changed` events.
  uploadVersion: number;
  onBack: () => void;
}) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const token = useAppSelector((state) => state.auth.token);
  // A `files.changed` event for this project refetches the open preview: the
  // agent may have rewritten the file.
  const filesVersion = useAppSelector((state) => state.conversation.filesVersions[projectId] ?? 0);
  const [loaded, setLoaded] = useState<Loaded>({ status: "loading" });
  // Which path the loaded state was fetched for. The body only shows a loaded
  // state for the path it belongs to: the moment the route's path changes
  // (rename, navigation), the old bytes are gone from that same render — they
  // never stay on screen under a path they were not fetched for.
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const { copied, copy } = useCopy();

  const kind = previewKindFor(name);

  // biome-ignore lint/correctness/useExhaustiveDependencies: filesVersion and uploadVersion are refetch triggers (a files.changed event, an upload that wrote the open path), not values the effect reads
  useEffect(() => {
    let detached = false;
    let objectUrl: string | null = null;
    setLoaded({ status: "loading" });
    setDownloadError(null);

    const load = async () => {
      if (kind === "none") {
        // Nothing to fetch: the render derives "No preview available" for
        // this kind without waiting for this effect.
        return;
      }
      try {
        if (previewKindUsesPreviewUrl(kind)) {
          const blob = await apiFetchBlob(previewUrl(projectId, path), { token });
          const data = await blob.arrayBuffer();
          if (detached) return;
          setLoadedFor(path);
          setLoaded({ status: "ready", kind: "pdf", data });
          return;
        }
        if (kind === "image") {
          const blob = await apiFetchBlob(rawUrl(projectId, path), { token });
          if (detached) return;
          objectUrl = URL.createObjectURL(blob);
          setLoadedFor(path);
          setLoaded({ status: "ready", kind: "image", url: objectUrl });
          return;
        }
        if (previewKindUsesRawUrl(kind)) {
          const text = await apiFetchText(rawUrl(projectId, path), { token });
          if (detached) return;
          setLoadedFor(path);
          setLoaded({ status: "ready", kind, text });
        }
      } catch (error) {
        if (detached) return;
        // The same ending as the API base query: a rejected token ends the session.
        if (error instanceof ApiError && token !== null && error.status === 401) {
          dispatch(sessionExpired());
        }
        const status = error instanceof ApiError ? error.status : 0;
        const feedback = previewFeedback(status);
        const serverMessage =
          error instanceof ApiError && error.message !== "" ? error.message : null;
        setLoadedFor(path);
        setLoaded({
          status: "error",
          notFound: feedback.notFound,
          message: feedback.useServerMessage ? serverMessage : null,
        });
      }
    };

    void load();
    return () => {
      detached = true;
      if (objectUrl !== null) URL.revokeObjectURL(objectUrl);
    };
  }, [dispatch, kind, path, projectId, filesVersion, uploadVersion, token]);

  const download = async () => {
    setDownloading(true);
    setDownloadError(null);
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
      const status = error instanceof ApiError ? error.status : 0;
      if (downloadFeedback(status) === "session") {
        if (token !== null) dispatch(sessionExpired());
        return;
      }
      setDownloadError(
        downloadFeedback(status) === "not_found" &&
          error instanceof ApiError &&
          error.message !== ""
          ? error.message
          : t("Could not download. Try again."),
      );
    } finally {
      setDownloading(false);
    }
  };

  // The state this render shows: for a name without a preview kind, no
  // preview — decided from the name alone, on the first render of the path.
  // Otherwise the loaded state only for the path it was fetched for, the
  // loading state the moment the path differs — so a path change clears the
  // old content in the same render that names the new path.
  const current: Loaded =
    kind === "none"
      ? { status: "unavailable" }
      : loadedFor === path
        ? loaded
        : { status: "loading" };

  let body: ReactNode;
  if (current.status === "loading") {
    body = (
      <div className={styles.loader}>
        <Loader size="sm" aria-label={t("Loading…")} />
      </div>
    );
  } else if (current.status === "unavailable") {
    body = <p className={styles.previewMessage}>{t("No preview available")}</p>;
  } else if (current.status === "error") {
    body = (
      <p className={styles.previewMessage}>
        {current.message === null ? t("This file cannot be previewed") : current.message}
      </p>
    );
  } else if (current.kind === "pdf") {
    body = <PdfDocument data={current.data} name={name} />;
  } else if (current.kind === "image") {
    // A project SVG can carry script: it renders as an image, never inline.
    body = <img className={styles.previewImage} src={current.url} alt={name} />;
  } else if (current.kind === "markdown") {
    body = (
      <div className={styles.previewMarkdown}>
        <Markdown>{current.text}</Markdown>
      </div>
    );
  } else if (current.kind === "csv") {
    body = (
      <CsvTable text={current.text} separator={name.toLowerCase().endsWith(".tsv") ? "\t" : ","} />
    );
  } else {
    body = <pre className={styles.previewText}>{current.text}</pre>;
  }

  // A missing open path offers nothing to download; the bytes are gone.
  const fileMissing = current.status === "error" && current.notFound;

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
        <button type="button" className={styles.treeButton} onClick={() => copy(path)}>
          {copied ? t("Copied.") : t("Copy path")}
        </button>
        {fileMissing ? null : (
          <button
            type="button"
            className={styles.treeButton}
            disabled={downloading}
            onClick={() => void download()}
          >
            {downloading ? t("Downloading…") : t("Download")}
          </button>
        )}
      </div>
      {downloadError === null ? null : <p className={styles.dialogError}>{downloadError}</p>}
    </div>
  );
}
