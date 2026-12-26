import { useTranslation } from "../../hooks/use-language";
import { useProjectStatus } from "../../hooks/use-project-status";
import styles from "../../styles/conversation.module.css";
import { formatDateTime } from "../../utils/date-time";
import { AutomationsSection } from "./automations-section";
import { GitSection } from "./git-section";

// The project's own Status: the folder's times, its Git repository and its
// automations. A conversation's panel adds activity and agents; a project has
// none of that to show.
export function ProjectStatusPanel({ projectId }: { projectId: string }) {
  const { git, automations, times } = useProjectStatus(projectId, true);
  const { t, language } = useTranslation();
  const folder = times.currentData;

  return (
    <div className={styles.statusPanel}>
      <section className={styles.statusBox}>
        <h4 className={styles.statusHeading}>{t("Folder")}</h4>
        {folder === undefined ? (
          <span className={styles.statusState}>
            {times.isError ? t("Folder times are unavailable") : t("Loading…")}
          </span>
        ) : (
          <>
            <div className={styles.statusItem}>
              <div className={styles.statusBody}>
                <strong>{t("Created")}</strong>
              </div>
              <span className={styles.statusTime}>
                {folder.createdAt === null
                  ? t("Not available")
                  : formatDateTime(folder.createdAt, language)}
              </span>
            </div>
            <div className={styles.statusItem}>
              <div className={styles.statusBody}>
                <strong>{t("Updated")}</strong>
              </div>
              <span className={styles.statusTime}>
                {formatDateTime(folder.updatedAt, language)}
              </span>
            </div>
          </>
        )}
      </section>

      <GitSection git={git.isError ? { state: "unavailable" } : git.currentData?.git} />

      <AutomationsSection
        projectId={projectId}
        data={automations.currentData}
        failed={automations.isError}
      />
    </div>
  );
}
