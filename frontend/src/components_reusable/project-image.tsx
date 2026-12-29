// An image inside Markdown that lives in the project. The bytes are fetched
// through the raw route with the bearer token, so the browser cannot load them
// with a plain <img src>; each instance owns an object URL that is released
// when it goes away or its image changes. The shared cache keys a fetch by
// project, path and the file's revision, never serves a blob fetched under
// another token, performs one fetch among all references currently shown, and
// drops an entry when its last reference goes away, so reopening a preview
// after a replacement fetches the new bytes.
import { useEffect, useState } from "react";
import { ApiError, apiFetchBlob } from "../api/client";
import { rawUrl } from "../api/deskApi";
import { useAppDispatch, useAppSelector } from "../store";
import { sessionExpired } from "../store/session";
import styles from "../styles/markdown.module.css";
import { projectImageCache } from "./project-image-cache";

type ImageState =
  | { status: "loading"; identity: string }
  | { status: "ready"; identity: string; url: string }
  | { status: "failed"; identity: string };

export function ProjectImage({
  project,
  path,
  alt,
  title,
  className,
  fallback,
}: {
  project: string;
  path: string;
  alt: string;
  title?: string | undefined;
  className?: string | undefined;
  fallback: string;
}) {
  const dispatch = useAppDispatch();
  const token = useAppSelector((state) => state.auth.token);
  // The per-path revision the media preview watches: a change event for this
  // image, or for the project without a path, refetches the bytes.
  const revision = useAppSelector(({ conversation }) => {
    const versions = conversation.filePathVersions;
    return (
      (versions[JSON.stringify([project, path])] ?? 0) +
      (versions[JSON.stringify([project, null])] ?? 0)
    );
  });
  const identity = `${project}\u0000${path}\u0000${revision}\u0000${token ?? ""}`;
  const [state, setState] = useState<ImageState>({ status: "loading", identity });

  useEffect(() => {
    let detached = false;
    let objectUrl: string | null = null;
    const cacheKey = `${project}\u0000${path}\u0000${revision}`;
    const handle = projectImageCache.acquire(cacheKey, token, () =>
      apiFetchBlob(rawUrl(project, path), { token }),
    );
    setState({ status: "loading", identity });

    const load = async () => {
      try {
        const blob = await handle.promise;
        if (detached) return;
        objectUrl = URL.createObjectURL(blob);
        setState({ status: "ready", identity, url: objectUrl });
      } catch (error) {
        if (detached) return;
        // The same ending as the API base query: a rejected token ends the session.
        if (error instanceof ApiError && token !== null && error.status === 401) {
          dispatch(sessionExpired());
        }
        setState({ status: "failed", identity });
      }
    };

    void load();
    return () => {
      detached = true;
      handle.release();
      if (objectUrl !== null) URL.revokeObjectURL(objectUrl);
    };
  }, [dispatch, identity, path, project, revision, token]);

  const classes = className ?? styles.image;
  const current = state.identity === identity ? state : { status: "loading" as const };
  if (current.status === "ready") {
    // A project SVG can carry script: it renders as an image, never inline.
    return <img className={classes} src={current.url} alt={alt} title={title} />;
  }
  // While loading and on failure the fallback text holds the place, so there
  // is no blank gap and a failed image says what it is.
  return <span className={styles.imageFallback}>{fallback}</span>;
}
