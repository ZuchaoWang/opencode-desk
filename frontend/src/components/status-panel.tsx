import { IconCircleCheck, IconLoader2 } from "@tabler/icons-react";
import { useTranslation } from "../hooks/use-language";
import { useNow } from "../hooks/use-now";
import { useProjectStatus } from "../hooks/use-project-status";
import { useAppSelector } from "../store";
import styles from "../styles/conversation.module.css";
import { formatDateTime } from "../utils/date-time";
import { formatDuration, formatElapsed } from "../utils/duration";
import { AutomationsSection } from "./status/automations-section";
import { GitSection } from "./status/git-section";

export function StatusPanel({ projectId, chatId }: { projectId: string; chatId: string | null }) {
  const { git, automations } = useProjectStatus(projectId);
  const { t, language } = useTranslation();
  const conversation = useAppSelector((state) =>
    chatId === null ? undefined : state.conversation.byId[chatId],
  );
  const running = conversation?.state === "running";
  const now = useNow(running);

  const startedAt = conversation?.startedAt ?? null;
  const primaryElapsed =
    running && startedAt !== null ? formatElapsed(Math.max(0, now - startedAt)) : null;

  const subagents = conversation?.subagents ?? [];

  return (
    <div className={styles.statusPanel}>
      {conversation === undefined ? null : (
        <section className={styles.statusBox}>
          <h4 className={styles.statusHeading}>{t("Activity")}</h4>
          <div className={styles.statusItem}>
            <div className={styles.statusBody}>
              <strong>{t("First activity")}</strong>
            </div>
            <span className={styles.statusTime}>
              {formatDateTime(conversation.createdAt, language)}
            </span>
          </div>
          <div className={styles.statusItem}>
            <div className={styles.statusBody}>
              <strong>{t("Last activity")}</strong>
            </div>
            <span className={styles.statusTime}>
              {formatDateTime(conversation.updatedAt, language)}
            </span>
          </div>
        </section>
      )}
      <GitSection git={git.isError ? { state: "unavailable" } : git.currentData?.git} />
      <section className={styles.statusBox}>
        <h4 className={styles.statusHeading}>{t("Primary agent")}</h4>
        <div className={styles.statusItem}>
          {running ? (
            <IconLoader2 size={15} className={styles.toolSpin} aria-hidden="true" />
          ) : (
            <span className={styles.statusDot} aria-hidden="true" />
          )}
          <div className={styles.statusBody}>
            <strong>{running ? t("Running") : t("Idle")}</strong>
          </div>
          {primaryElapsed === null ? null : (
            <span className={styles.statusTime}>{primaryElapsed}</span>
          )}
        </div>
      </section>

      {subagents.length === 0 ? null : (
        <section className={styles.statusBox}>
          <h4 className={styles.statusHeading}>
            {t("Subagents · {count}", { count: subagents.length })}
          </h4>
          {subagents.map((subagent) => {
            const working = subagent.state === "running";
            const duration =
              subagent.endedAt === null
                ? working
                  ? formatElapsed(Math.max(0, now - subagent.createdAt))
                  : null
                : formatDuration(Math.max(0, subagent.endedAt - subagent.createdAt));
            return (
              <div key={subagent.id} className={styles.statusItem}>
                {working ? (
                  <IconLoader2 size={15} className={styles.toolSpin} aria-hidden="true" />
                ) : (
                  <IconCircleCheck size={15} className={styles.toolOk} aria-hidden="true" />
                )}
                <div className={styles.statusBody}>
                  <strong>{subagent.title}</strong>
                  <span className={styles.statusState}>
                    {working
                      ? t("Running")
                      : subagent.endedAt === null
                        ? t("Idle")
                        : t("Completed")}
                  </span>
                </div>
                {duration === null ? null : <span className={styles.statusTime}>{duration}</span>}
              </div>
            );
          })}
        </section>
      )}

      <AutomationsSection
        projectId={projectId}
        data={automations.currentData}
        failed={automations.isError}
      />
    </div>
  );
}
