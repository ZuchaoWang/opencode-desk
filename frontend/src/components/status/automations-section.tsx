import type { Automation, automationsResponseSchema } from "@desk/contract";
import { UnstyledButton } from "@mantine/core";
import { IconChevronDown, IconChevronRight } from "@tabler/icons-react";
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import type { z } from "zod";
import { useTranslation } from "../../hooks/use-language";
import styles from "../../styles/conversation.module.css";
import { scheduleClock } from "../../utils/date-time";
import { chatPath } from "../../utils/path";
import { describeTrigger } from "../../utils/schedule";

const statuses = { active: "Active", paused: "Paused", done: "Done" } as const;
const actions = {
  prompt: "Sends a prompt",
  code: "Runs code",
  shell: "Runs a shell command",
} as const;
const outcomes = {
  fired: "Fired",
  late: "Late",
  skipped: "Skipped",
  disabled: "Disabled",
  failed: "Failed",
  expired: "Expired",
} as const;

function AutomationRow({ projectId, item }: { projectId: string; item: Automation }) {
  const { t, language } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const clock = useMemo(() => scheduleClock(language, item.timeZone), [language, item.timeZone]);
  const { format } = clock;
  const { conversation, nextDueAt, lastRunAt, lastOutcome, expiresAt, runCount } = item;
  const Chevron = expanded ? IconChevronDown : IconChevronRight;
  return (
    <div className={styles.automation}>
      <UnstyledButton
        className={styles.automationToggle}
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        <span className={styles.statusBody}>
          <strong>{item.name}</strong>
          <span className={styles.automationStatus}>
            <span aria-hidden="true" className={styles.statusDot} data-state={item.status} />
            {t(statuses[item.status])}
          </span>
          <span>{describeTrigger(item.trigger, language, clock)}</span>
          <span className={styles.statusState}>
            {item.status === "paused"
              ? t("No next run while paused")
              : item.status === "active" && nextDueAt !== null
                ? t("Next run: {time}", { time: format(nextDueAt) })
                : t("No next run scheduled")}
          </span>
        </span>
        <Chevron size={16} aria-hidden="true" />
      </UnstyledButton>
      {expanded && (
        <div className={styles.automationDetails}>
          <span>{t("Time zone: {zone}", { zone: item.timeZone })}</span>
          <span>
            {lastRunAt === null
              ? t("Never run")
              : t("Last run: {time}", { time: format(lastRunAt) })}
            {lastOutcome && ` · ${t(outcomes[lastOutcome])}`}
          </span>
          <span>
            {t(runCount === 1 ? "1 run" : "{count} runs", { count: runCount })} ·{" "}
            {t(actions[item.action])}
          </span>
          {expiresAt !== null && <span>{t("Expires: {time}", { time: format(expiresAt) })}</span>}
          {conversation && (
            <span>
              {t("Created in")}{" "}
              <Link to={chatPath(projectId, conversation.id)}>
                {conversation.title || t("New conversation")}
              </Link>
            </span>
          )}
          <span className={styles.statusState}>
            {t("Created: {time}", { time: format(item.createdAt) })}
          </span>
          <span className={styles.statusState}>
            {t("Updated: {time}", { time: format(item.updatedAt) })}
          </span>
        </div>
      )}
    </div>
  );
}

export function AutomationsSection({
  projectId,
  data,
  failed,
}: {
  projectId: string;
  data: z.infer<typeof automationsResponseSchema> | undefined;
  failed: boolean;
}) {
  const { t } = useTranslation();
  const message = failed
    ? t("Automations are not available right now")
    : !data
      ? t("Loading…")
      : !data.supported
        ? t("Automations are not available on this server")
        : data.automations.length === 0
          ? t("No automations")
          : null;
  return (
    <section className={`${styles.statusBox} ${styles.projectStatus}`}>
      <h4 className={styles.statusHeading}>
        {data?.supported && !failed
          ? t("Automations · {count}", { count: data.automations.length })
          : t("Automations")}
      </h4>
      {message ? (
        <span className={styles.statusState}>{message}</span>
      ) : (
        data?.automations.map((item) => (
          <AutomationRow key={item.id} item={item} projectId={projectId} />
        ))
      )}
    </section>
  );
}
