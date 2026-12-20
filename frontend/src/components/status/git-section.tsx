import type { GitChanges, ProjectGit } from "@desk/contract";
import {
  IconFileDiff,
  IconGitBranch,
  IconGitCommit,
  IconGitCompare,
  IconWorld,
} from "@tabler/icons-react";
import type { ReactNode } from "react";
import { useTranslation } from "../../hooks/use-language";
import styles from "../../styles/conversation.module.css";
import { formatDateTime } from "../../utils/date-time";

type ReadyGit = Extract<ProjectGit, { state: "ready" }>;

function Row({
  icon: Icon,
  children,
  note,
}: {
  icon: typeof IconWorld;
  children: ReactNode;
  note?: ReactNode;
}) {
  return (
    <div className={styles.statusItem}>
      <Icon size={15} aria-hidden="true" className={styles.gitIcon} />
      <div className={styles.statusBody}>
        <span>{children}</span>
        {note && <span className={styles.statusState}>{note}</span>}
      </div>
    </div>
  );
}

function Comparison({ git: { upstream, ahead, behind } }: { git: ReadyGit }) {
  const { t } = useTranslation();
  if (!upstream) return null;
  if (ahead === null || behind === null)
    return <Row icon={IconGitCompare}>{t("Not fetched yet")}</Row>;
  const comparison = [
    ahead && t("{count} ahead", { count: ahead }),
    behind && t("{count} behind", { count: behind }),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <Row icon={IconGitCompare} note={t("As of the last fetch")}>
      {comparison
        ? t("{comparison} {upstream}", { comparison, upstream })
        : t("Up to date with {upstream}", { upstream })}
    </Row>
  );
}

function Changes({ changes: { modified, added, deleted, conflicts } }: { changes: GitChanges }) {
  const { t } = useTranslation();
  const count = modified + added + deleted + conflicts;
  const parts = [
    modified && t("{count} modified", { count: modified }),
    added && t("{count} new", { count: added }),
    deleted && t("{count} deleted", { count: deleted }),
    conflicts && t(conflicts === 1 ? "1 conflict" : "{count} conflicts", { count: conflicts }),
  ];
  return (
    <Row icon={IconFileDiff} note={parts.filter(Boolean).join(" · ")}>
      {t(count === 1 ? "1 uncommitted change" : "{count} uncommitted changes", { count })}
    </Row>
  );
}

function Repository({ git }: { git: ReadyGit }) {
  const { t, language } = useTranslation();
  const { remote, remoteCount, branch, upstream, changes, commit } = git;
  return (
    <>
      <Row icon={IconWorld}>
        {remote ? (
          <>
            <strong>{remote.name}</strong>
            {remote.label && (
              <>
                {" "}
                ·{" "}
                {remote.href ? (
                  <a href={remote.href} target="_blank" rel="noopener noreferrer">
                    {remote.label}
                  </a>
                ) : (
                  remote.label
                )}
              </>
            )}
          </>
        ) : remoteCount === 0 ? (
          t("No remote repository")
        ) : (
          t("{count} remotes", { count: remoteCount })
        )}
      </Row>
      <Row
        icon={IconGitBranch}
        note={branch && !upstream && remoteCount > 0 ? t("No upstream branch") : null}
      >
        {branch ? (
          <>
            <strong>{branch}</strong>
            {upstream && ` → ${upstream}`}
          </>
        ) : (
          t("Detached HEAD")
        )}
      </Row>
      <Comparison git={git} />
      {changes && <Changes changes={changes} />}
      {commit ? (
        <Row
          icon={IconGitCommit}
          note={`${commit.shortHash} · ${formatDateTime(commit.committedAt, language)}`}
        >
          <span className={styles.commitSubject} title={commit.subject}>
            {commit.subject}
          </span>
        </Row>
      ) : (
        <Row icon={IconGitCommit}>{t("No commits yet")}</Row>
      )}
    </>
  );
}

export function GitSection({ git }: { git: ProjectGit | undefined }) {
  const { t } = useTranslation();
  return (
    <section className={`${styles.statusBox} ${styles.projectStatus}`}>
      <h4 className={styles.statusHeading}>{t("Git repository")}</h4>
      {git?.state === "ready" ? (
        <Repository git={git} />
      ) : (
        <span className={styles.statusState}>
          {t(
            !git
              ? "Loading…"
              : git.state === "none"
                ? "No Git repository"
                : "Git information is unavailable",
          )}
        </span>
      )}
    </section>
  );
}
