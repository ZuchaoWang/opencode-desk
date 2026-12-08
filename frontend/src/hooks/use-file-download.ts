// Downloads a project file: the raw route with `download=1`, fetched with
// the bearer token (a plain link could not carry it) and handed to the
// browser under the file's name. The state is what the Files view shows
// under the project's name: "running" while one or more downloads run,
// "failed" with its sentence until the next attempt, and "idle" otherwise.
// A rejected token ends the session, as everywhere else.
import type { FileEntry } from "@desk/contract";
import { useState } from "react";
import { ApiError, apiFetchBlob } from "../api/client";
import { rawUrl } from "../api/deskApi";
import { useAppDispatch, useAppSelector } from "../store";
import { sessionExpired } from "../store/session";
import { downloadErrorText, downloadFeedback } from "../utils/file-errors";
import { useTranslation } from "./use-language";

export type DownloadState =
  | { status: "idle" }
  | { status: "running" }
  | { status: "failed"; message: string };

// Hands the bytes to the browser's own download, under the file's name.
function saveBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function useFileDownload(projectId: string): {
  state: DownloadState;
  // The paths whose bytes the browser is fetching now, so the row that
  // started it shows the wait where the user clicked.
  downloading: ReadonlySet<string>;
  download: (entry: FileEntry) => Promise<void>;
} {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const token = useAppSelector((state) => state.auth.token);
  // Counted per path: a second click on the same row must not end the wait
  // of the first when it finishes.
  const [downloading, setDownloading] = useState<ReadonlyMap<string, number>>(() => new Map());
  const [failure, setFailure] = useState<string | null>(null);

  const download = async (entry: FileEntry) => {
    setDownloading((current) => {
      const next = new Map(current);
      next.set(entry.path, (next.get(entry.path) ?? 0) + 1);
      return next;
    });
    setFailure(null);
    try {
      const blob = await apiFetchBlob(rawUrl(projectId, entry.path, { download: true }), {
        token,
      });
      saveBlob(blob, entry.name);
    } catch (error) {
      const status = error instanceof ApiError ? error.status : 0;
      if (downloadFeedback(status) === "session") {
        if (token !== null) dispatch(sessionExpired());
        return;
      }
      setFailure(
        downloadErrorText(
          status,
          error instanceof ApiError && error.message !== "" ? error.message : null,
          t("Could not download. Try again."),
        ),
      );
    } finally {
      setDownloading((current) => {
        const count = current.get(entry.path);
        if (count === undefined) return current;
        const next = new Map(current);
        if (count <= 1) next.delete(entry.path);
        else next.set(entry.path, count - 1);
        return next;
      });
    }
  };

  return {
    state:
      downloading.size > 0
        ? { status: "running" }
        : failure === null
          ? { status: "idle" }
          : { status: "failed", message: failure },
    downloading: new Set(downloading.keys()),
    download,
  };
}
