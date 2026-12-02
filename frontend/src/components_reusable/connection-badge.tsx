import { useMeQuery } from "../api/deskApi";
import { useTranslation } from "../hooks/use-language";
import styles from "../styles/connection-badge.module.css";

// Connection state of the user's OpenCode server, separate from agent
// execution state. Polls while mounted; the header mounts it per page.
export function ConnectionBadge() {
  const { t } = useTranslation();
  const { data, isError } = useMeQuery(undefined, { pollingInterval: 30_000 });

  const state = isError ? "unavailable" : data?.opencode.state;
  let label = t("Starting…");
  let tone = styles.warn;
  if (state === "ready") {
    label = t("Connected");
    tone = styles.ok;
  } else if (state === "unavailable") {
    label = t("OpenCode unavailable");
    tone = styles.error;
  }

  return (
    <span className={`${styles.badge} ${tone}`} role="status" aria-label={t("Connection state")}>
      <span className={styles.dot} aria-hidden="true" />
      {label}
    </span>
  );
}
