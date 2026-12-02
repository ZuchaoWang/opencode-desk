// Copy text to the clipboard with a short "Copied." confirmation. One helper
// for both call sites (the preview's Copy path and the tree's Copy relative
// path) so their feedback and their failure behavior can never drift apart: a
// browser that refuses the clipboard simply gives no feedback.
import { useEffect, useRef, useState } from "react";

const FEEDBACK_MS = 1500;

export function useCopy(): { copied: boolean; copy: (text: string) => void } {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timer.current !== null) clearTimeout(timer.current);
    };
  }, []);

  const copy = (text: string) => {
    // A page served over plain HTTP is not a secure context and has no
    // clipboard API at all: the same silence as a refused clipboard.
    const clipboard = navigator.clipboard as Clipboard | undefined;
    if (clipboard === undefined) return;
    clipboard
      .writeText(text)
      .then(() => {
        setCopied(true);
        if (timer.current !== null) clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(false), FEEDBACK_MS);
      })
      .catch(() => {
        // The clipboard was refused; no feedback either call site can act on.
      });
  };

  return { copied, copy };
}
