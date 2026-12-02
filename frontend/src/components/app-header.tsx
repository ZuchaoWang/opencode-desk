import { ActionIcon } from "@mantine/core";
import {
  IconArrowLeft,
  IconLayoutSidebarLeftExpand,
  IconLayoutSidebarRightExpand,
} from "@tabler/icons-react";
import { Link } from "react-router-dom";
import { useConversationQuery, useProjectsQuery } from "../api/deskApi";
import { ConnectionBadge } from "../components_reusable/connection-badge";
import { useTranslation } from "../hooks/use-language";
import { useAppDispatch, useAppSelector } from "../store";
import { sidebarLayoutChanged, sidePanelToggled } from "../store/ui-slice";
import styles from "../styles/app-header.module.css";
import type { AppRoute } from "../utils/path";

function projectIdOf(route: AppRoute): string | null {
  if (route.kind === "project" || route.kind === "new-chat") return route.projectId;
  if (route.kind === "conversation") return route.projectId;
  return null;
}

export function AppHeader({ route }: { route: AppRoute }) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const sidebarCollapsed = useAppSelector((state) => state.ui.sidebarCollapsed);
  const sidebarWidth = useAppSelector((state) => state.ui.sidebarWidth);
  const sidePanelOpen = useAppSelector((state) => state.ui.sidePanelOpen);

  const projectId = projectIdOf(route);
  const projects = useProjectsQuery(undefined, { skip: projectId === null });
  const project = projects.data?.projects.find((candidate) => candidate.id === projectId);

  const conversation = useConversationQuery(
    route.kind === "conversation"
      ? { projectId: route.projectId, chatId: route.chatId }
      : { projectId: "", chatId: "" },
    { skip: route.kind !== "conversation" },
  );

  const isConversation = route.kind === "conversation" || route.kind === "new-chat";

  let crumb: string | null = null;
  let heading = "OpenCode Desk";
  switch (route.kind) {
    case "project":
      crumb = t("Projects");
      heading = project?.name ?? t("Project overview");
      break;
    case "new-project":
      heading = t("New project");
      break;
    case "settings":
      heading = t("Settings");
      break;
    case "new-chat":
      crumb = project === undefined ? null : project.name;
      heading = t("New conversation");
      break;
    case "conversation":
      crumb = project === undefined ? null : project.name;
      heading =
        conversation.data === undefined || conversation.data.title === ""
          ? t("Conversation")
          : conversation.data.title;
      break;
    default:
      break;
  }

  return (
    <header className={styles.header}>
      <ActionIcon
        className={styles.mobileBack}
        aria-label={t("Home")}
        component={Link}
        to="/"
        variant="subtle"
      >
        <IconArrowLeft size={20} />
      </ActionIcon>

      {sidebarCollapsed ? (
        <ActionIcon
          className={styles.desktopOnly}
          aria-label={t("Expand sidebar")}
          onClick={() => dispatch(sidebarLayoutChanged({ width: sidebarWidth, collapsed: false }))}
        >
          <IconLayoutSidebarLeftExpand size={18} />
        </ActionIcon>
      ) : null}

      <div className={styles.titles}>
        {crumb === null ? null : <p className={styles.crumb}>{crumb}</p>}
        <h1 className={styles.heading}>{heading}</h1>
      </div>

      {isConversation ? <ConnectionBadge /> : null}

      {isConversation && !sidePanelOpen ? (
        <ActionIcon
          className={styles.desktopOnly}
          aria-label={t("Expand panel")}
          onClick={() => dispatch(sidePanelToggled())}
        >
          <IconLayoutSidebarRightExpand size={18} />
        </ActionIcon>
      ) : null}
    </header>
  );
}
