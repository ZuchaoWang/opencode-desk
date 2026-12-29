// An image inside Markdown that lives in the project. The bytes are fetched
// through the raw route with the bearer token, so the browser cannot load them
// with a plain <img src>; the object URL is released when this instance goes
// away. Each project path is fetched once per page load, however many
// references point at it, and each instance owns its own object URL.
import { useEffect, useState } from "react";
import { ApiError, apiFetchBlob } from "../api/client";
import { rawUrl } from "../api/deskApi";
import { useAppDispatch, useAppSelector } from "../store";
import { sessionExpired } from "../store/session";
import styles from "../styles/markdown.module.css";

const blobCache = new Map<string, Promise<Blob>>();
// The token the cache was filled under: a new session never reuses another
// account's blobs.
let cacheToken: string | null | undefined;

function loadImageBlob(project: string, path: string, token: string | null): Promise<Blob> {
  if (cacheToken !== token) {
    blobCache.clear();
    cacheToken = token;
  }
  const key = `${project}\u0000${path}`;
  const cached = blobCache.get(key);
  if (cached !== undefined) return cached;
  const pending = apiFetchBlob(rawUrl(project, path), { token }).catch((error: unknown) => {
    // A failure is not cached, so a later mount can try again.
    if (blobCache.get(key) === pending) blobCache.delete(key);
    throw error;
  });
  blobCache.set(key, pending);
  return pending;
}

type ImageState = { status: "loading" } | { status: "ready"; url: string } | { status: "failed" };

export function ProjectImage({
  project,
  path,
  alt,
  fallback,
}: {
  project: string;
  path: string;
  alt: string;
  fallback: string;
}) {
  const dispatch = useAppDispatch();
  const token = useAppSelector((state) => state.auth.token);
  const [state, setState] = useState<ImageState>({ status: "loading" });

  useEffect(() => {
    let detached = false;
    let objectUrl: string | null = null;
    setState({ status: "loading" });

    const load = async () => {
      try {
        const blob = await loadImageBlob(project, path, token);
        if (detached) return;
        objectUrl = URL.createObjectURL(blob);
        setState({ status: "ready", url: objectUrl });
      } catch (error) {
        if (detached) return;
        // The same ending as the API base query: a rejected token ends the session.
        if (error instanceof ApiError && token !== null && error.status === 401) {
          dispatch(sessionExpired());
        }
        setState({ status: "failed" });
      }
    };

    void load();
    return () => {
      detached = true;
      if (objectUrl !== null) URL.revokeObjectURL(objectUrl);
    };
  }, [dispatch, path, project, token]);

  if (state.status === "ready") {
    // A project SVG can carry script: it renders as an image, never inline.
    return <img className={styles.image} src={state.url} alt={alt} />;
  }
  if (state.status === "failed") {
    return <span className={styles.imageFallback}>{fallback}</span>;
  }
  return null;
}
