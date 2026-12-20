// The read-only preview of one file. The kind from the extension decides where
// the bytes come from: `pdf` and `office` from the preview route (PDF or a
// conversion), the other supported kinds from the raw route. Every fetch
// carries the bearer token, so images, video and audio use object URLs; they are
// revoked when the path changes or the component unmounts. A name without a
// preview kind shows "No preview available" without a fetch. A 404 means the
// open path is gone and shows the not-found sentence. The preview has no
// buttons of its own: the menu of its row (file-tree.tsx) copies the file's
// path and downloads the file itself.
import { ActionIcon, Loader } from "@mantine/core";
import { IconArrowLeft } from "@tabler/icons-react";
import { type ReactNode, useEffect, useState } from "react";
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
    </div>
  );
}
