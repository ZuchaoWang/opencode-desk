// The read-only preview of one file. The kind from the extension decides where
// the bytes come from: `pdf` and `office` from the preview route (PDF or a
// conversion), the other supported kinds from the raw route. Unknown names —
// including dotfiles and extensionless files — are fetched raw and rendered as
// text when they decode as UTF-8 without a NUL byte, or show no preview.
// Every fetch carries the bearer token, so images, video and audio use object
// URLs; they are revoked when the path changes or the component unmounts. A
// name known to be binary shows "No preview available" without a fetch. A 404
// means the open path is gone and shows the not-found sentence. The preview
// has a Back to files button in its header and no other buttons except a
// CSV's View as text / View as table toggle: the menu of its row
// (file-tree.tsx) copies the file's path and downloads the file itself.
import { ActionIcon, Loader } from "@mantine/core";
import { IconArrowLeft } from "@tabler/icons-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { ApiError, apiFetchBlob, apiFetchText } from "../api/client";
import { previewUrl, rawUrl } from "../api/deskApi";
import { useTranslation } from "../hooks/use-language";
import { useAppDispatch, useAppSelector } from "../store";
import { sessionExpired } from "../store/session";
import styles from "../styles/files.module.css";
import { previewFeedback } from "../utils/file-errors";
import {
  previewKindFor,
  previewKindUsesPreviewUrl,
  previewKindUsesRawUrl,
} from "../utils/preview-kind";
import { decodePreviewText } from "../utils/preview-text";
import { CsvTable } from "./csv-table";
import { Markdown } from "./markdown";
import { PdfDocument } from "./pdf-document";

type Loaded =
  | { status: "loading" }
  | { status: "ready"; kind: "pdf"; data: ArrayBuffer }
  | { status: "ready"; kind: "image" | "video" | "audio"; url: string }
  | { status: "ready"; kind: "markdown" | "csv" | "text"; text: string }
  | { status: "unavailable" }
  | { status: "unplayable" }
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
  const kind = previewKindFor(name);
  const filesVersion = useAppSelector(({ conversation }) => {
    if (kind !== "video" && kind !== "audio") return conversation.filesVersions[projectId] ?? 0;
    // Keep playback in place unless this file changed or the event named no path.
    const versions = conversation.filePathVersions;
    return (
      (versions[JSON.stringify([projectId, path])] ?? 0) +
      (versions[JSON.stringify([projectId, null])] ?? 0)
    );
  });
  const [loaded, setLoaded] = useState<Loaded>({ status: "loading" });
  // Which path the loaded state was fetched for. The body only shows a loaded
  // state for the path it belongs to: the moment the route's path changes
  // (rename, navigation), the old bytes are gone from that same render — they
  // never stay on screen under a path they were not fetched for.
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  // The CSV path whose preview is showing raw text instead of the table; a
  // new path starts back on the table.
  const [csvAsTextFor, setCsvAsTextFor] = useState<string | null>(null);
  const csvAsText = csvAsTextFor === path;
  const backRef = useRef<HTMLButtonElement | null>(null);
  // The Markdown file's folder, project-relative, that relative images resolve
  // against; a file at the project root has none.
  const folder = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";

  // An opened preview brings the keyboard to Back to files, so the row that
  // was clicked and is now hidden does not take the focus with it. Typing in
  // the composer keeps the focus there.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new path is a newly opened preview, which takes the focus again
  useEffect(() => {
    const active = document.activeElement;
    const inComposer = active instanceof Element && active.closest("[data-composer]") !== null;
    if (!inComposer) backRef.current?.focus();
  }, [path]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: filesVersion and uploadVersion are refetch triggers (a files.changed event, an upload that wrote the open path), not values the effect reads
  useEffect(() => {
    let detached = false;
    let objectUrl: string | null = null;
    setLoaded({ status: "loading" });

    const load = async () => {
      if (kind === "none") {
        // Nothing to fetch: the render derives "No preview available" for
        // this kind without waiting for this effect.
        return;
      }
      try {
        if (kind === "auto") {
          const blob = await apiFetchBlob(rawUrl(projectId, path), { token });
          const text = decodePreviewText(await blob.arrayBuffer());
          if (detached) return;
          setLoadedFor(path);
          setLoaded(
            text === null ? { status: "unavailable" } : { status: "ready", kind: "text", text },
          );
          return;
        }
        if (previewKindUsesPreviewUrl(kind)) {
          const blob = await apiFetchBlob(previewUrl(projectId, path), { token });
          const data = await blob.arrayBuffer();
          if (detached) return;
          setLoadedFor(path);
          setLoaded({ status: "ready", kind: "pdf", data });
          return;
        }
        if (kind === "image" || kind === "video" || kind === "audio") {
          const blob = await apiFetchBlob(rawUrl(projectId, path), { token });
          if (detached) return;
          objectUrl = URL.createObjectURL(blob);
          setLoadedFor(path);
          setLoaded({ status: "ready", kind, url: objectUrl });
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

  // The state this render shows: a known-unpreviewable name shows the
  // sentence from the first render, while any other kind shows the loaded
  // state only for the path it was fetched for and loading the moment the
  // path differs — so a path change clears the old content in the same
  // render that names the new path.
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
  } else if (current.status === "unplayable") {
    body = <p className={styles.previewMessage}>{t("This browser cannot play this file")}</p>;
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
  } else if ("url" in current) {
    const Player = current.kind;
    body = (
      <Player
        className={styles.previewMedia}
        aria-label={name}
        controls
        playsInline
        src={current.url}
        onError={() => setLoaded({ status: "unplayable" })}
      />
    );
  } else if (current.kind === "markdown") {
    body = (
      <div className={styles.previewMarkdown}>
        <Markdown project={projectId} folder={folder}>
          {current.text}
        </Markdown>
      </div>
    );
  } else if (current.kind === "csv") {
    body = csvAsText ? (
      <pre className={styles.previewText}>{current.text}</pre>
    ) : (
      <CsvTable text={current.text} separator={name.toLowerCase().endsWith(".tsv") ? "\t" : ","} />
    );
  } else {
    body = <pre className={styles.previewText}>{current.text}</pre>;
  }

  return (
    <div className={styles.previewBox}>
      <div className={styles.previewHead}>
        <ActionIcon
          ref={backRef}
          className={styles.previewBack}
          aria-label={t("Back to files")}
          variant="subtle"
          onClick={onBack}
        >
          <IconArrowLeft size={16} />
          <span className={styles.previewBackLabel}>{t("Back to files")}</span>
        </ActionIcon>
        <span className={styles.previewName}>{name}</span>
        {kind === "csv" && current.status === "ready" && current.kind === "csv" ? (
          <button
            type="button"
            className={styles.previewToggle}
            onClick={() => setCsvAsTextFor(csvAsText ? null : path)}
          >
            {csvAsText ? t("View as table") : t("View as text")}
          </button>
        ) : null}
      </div>
      <div className={styles.previewBody}>{body}</div>
    </div>
  );
}
