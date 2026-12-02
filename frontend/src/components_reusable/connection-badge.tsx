import { useTranslation } from "../hooks/use-language";
import type { StreamState } from "../store/connection-slice";
import styles from "../styles/connection-badge.module.css";

// The browser's live connection to Desk, separate from the OpenCode server's
// state (which the conversation header shows beside it while it is not ready).
export function ConnectionBadge({ state }: { state: StreamState }) {
  const { t } = useTranslation();
  const connected = state === "connected";

  return (
    <span
      className={`${styles.badge} ${connected ? styles.ok : styles.warn}`}
      role="status"
      aria-label={t("Connection state")}
    >
      <span className={styles.dot} aria-hidden="true" />
      {connected ? t("Connected") : t("Reconnecting…")}
    </span>
  );
}
