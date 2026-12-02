import { ActionIcon, Button } from "@mantine/core";
import {
  IconChevronDown,
  IconChevronRight,
  IconLayoutSidebarLeftCollapse,
  IconPlus,
  IconSettings,
} from "@tabler/icons-react";
import { Link } from "react-router-dom";
import { useProjectQuery, useProjectsQuery } from "../api/deskApi";
import { useTranslation } from "../hooks/use-language";
import { useAppDispatch, useAppSelector } from "../store";
import { isProjectExpanded, projectExpansionSet, sidebarLayoutChanged } from "../store/ui-slice";
import styles from "../styles/sidebar.module.css";
import type { AppRoute } from "../utils/path";
import { chatPath, projectPath } from "../utils/path";

const MAX_SIDEBAR_CONVERSATIONS = 5;

function activeConversationId(route: AppRoute): string | null {
  return route.kind === "conversation" ? route.chatId : null;
}

function SidebarProject({
  project,
  route,
}: {
  project: { id: string; name: string; conversationCount: number };
  route: AppRoute;
}) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const expandedProjects = useAppSelector((state) => state.ui.expandedProjects);
  const activeProjectId =
    route.kind === "project" || route.kind === "new-chat" || route.kind === "conversation"
      ? route.projectId
      : null;
  const active = activeProjectId === project.id;
  const expanded = isProjectExpanded(expandedProjects, project.id, active);
  const currentChatId = activeConversationId(route);
  const projectQuery = useProjectQuery(project.id, { skip: !expanded });
  const conversations = projectQuery.data?.conversations.slice(0, MAX_SIDEBAR_CONVERSATIONS) ?? [];

  return (
    <div className={styles.project}>
      <div className={styles.projectRow} data-active={active || undefined}>
        <button
          type="button"
          className={styles.expandButton}
          aria-expanded={expanded}
          aria-label={expanded ? t("Collapse project") : t("Expand project")}
          onClick={() => dispatch(projectExpansionSet({ id: project.id, expanded: !expanded }))}
        >
          {expanded ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
        </button>
        <Link
          to={projectPath(project.id)}
          className={styles.projectName}
          aria-current={active && route.kind !== "conversation" ? "page" : undefined}
        >
          {project.name}
        </Link>
        <span className={styles.count}>{project.conversationCount}</span>
      </div>

      {expanded ? (
        <>
          {conversations.map((conversation) => (
            <Link
              key={conversation.id}
              to={chatPath(project.id, conversation.id)}
              className={styles.conversation}
              aria-current={currentChatId === conversation.id ? "page" : undefined}
            >
              {conversation.title === "" ? t("New conversation") : conversation.title}
            </Link>
          ))}
          {project.conversationCount > MAX_SIDEBAR_CONVERSATIONS ? (
            <Link to={projectPath(project.id)} className={styles.showMore}>
              {t("showMore", { count: project.conversationCount - MAX_SIDEBAR_CONVERSATIONS })}
            </Link>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

export function Sidebar({ route }: { route: AppRoute }) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const sidebarWidth = useAppSelector((state) => state.ui.sidebarWidth);
  const projects = useProjectsQuery();
  const settingsActive = route.kind === "settings";
  // While OpenCode is down the projects query fails with
  // `opencode_unavailable`: say so in the list's place instead of showing a
  // silently empty sidebar.
  const unavailable =
    projects.error !== undefined && projects.error.code === "opencode_unavailable";

  return (
    <aside className={styles.sidebar} aria-label={t("Projects")}>
      <div className={styles.head}>
        <Link
          to="/"
          className={styles.brand}
          aria-current={route.kind === "home" ? "page" : undefined}
        >
          <img src="icon.svg" alt="" width={28} height={28} className={styles.mark} />
          <span>OpenCode Desk</span>
        </Link>
        <ActionIcon
          className={styles.collapseButton}
          aria-label={t("Collapse sidebar")}
          onClick={() => dispatch(sidebarLayoutChanged({ width: sidebarWidth, collapsed: true }))}
        >
          <IconLayoutSidebarLeftCollapse size={18} />
        </ActionIcon>
      </div>

      <Button
        className={styles.newProject}
        variant="light"
        fullWidth
        leftSection={<IconPlus size={16} />}
        component={Link}
        to="/new-project"
      >
        {t("New project")}
      </Button>

      <nav className={styles.projects} aria-label={t("Projects")}>
        {unavailable ? (
          <div className={styles.unavailable}>
            <p>{t("Server unavailable")}</p>
            <button type="button" onClick={() => void projects.refetch()}>
              {t("Try again")}
            </button>
          </div>
        ) : (
          projects.data?.projects.map((project) => (
            <SidebarProject key={project.id} project={project} route={route} />
          ))
        )}
      </nav>

      <div className={styles.footer}>
        <Link
          to="/settings"
          className={styles.settingsLink}
          aria-current={settingsActive ? "page" : undefined}
        >
          <IconSettings size={17} aria-hidden="true" />
          <span>{t("Settings")}</span>
        </Link>
      </div>
    </aside>
  );
}
