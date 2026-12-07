// How a failed file request should read to the user. Pure status-number
// classification so the preview and the download can be tested without a DOM.

// A failed download: the session is over (handled by the caller), the file is
// gone (the not-found sentence), or it failed and the user should retry.
export type DownloadFeedback = "session" | "not_found" | "retry";

export function downloadFeedback(status: number): DownloadFeedback {
  if (status === 401) return "session";
  if (status === 404) return "not_found";
  return "retry";
}

// The sentence for a download that failed for another reason than the end
// of the session: the server's own for a file that is gone, when it sent
// one, and otherwise the fallback the caller translated.
export function downloadErrorText(
  status: number,
  serverMessage: string | null,
  fallback: string,
): string {
  if (downloadFeedback(status) === "not_found" && serverMessage !== null) return serverMessage;
  return fallback;
}

// A failed preview fetch. A 404 means the open path no longer exists: the
// not-found sentence shows, and the file downloads from the menu of its row
// whatever its preview shows. The preview route's own failures (415
// unsupported, 422 conversion failed, 5xx) all mean "no preview for this
// file" and show the generic sentence. Anything else keeps the server's
// sentence.
export type PreviewFeedback = { notFound: boolean; useServerMessage: boolean };

export function previewFeedback(status: number): PreviewFeedback {
  if (status === 404) return { notFound: true, useServerMessage: true };
  if (status === 415 || status === 422 || status >= 500) {
    return { notFound: false, useServerMessage: false };
  }
  return { notFound: false, useServerMessage: true };
}
