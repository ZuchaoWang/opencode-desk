import { ActionIcon } from "@mantine/core";
import {
  IconArrowLeft,
  IconLayoutSidebarLeftExpand,
  IconLayoutSidebarRightExpand,
} from "@tabler/icons-react";
import { Link } from "react-router-dom";
import { useConversationQuery, useProjectsQuery } from "../api/deskApi";
import { ConnectionBadge } from "../components_reusable/connection-badge";
import { useEventStream } from "../hooks/use-event-stream";
import { useTranslation } from "../hooks/use-language";
import { useAppDispatch, useAppSelector } from "../store";
import { sidebarLayoutChanged, sidePanelToggled } from "../store/ui-slice";
import headerStyles from "../styles/app-header.module.css";
import badgeStyles from "../styles/connection-badge.module.css";
import type { AppRoute } from "../utils/path";

function projectIdOf(route: AppRoute): string | null {
  if (route.kind === "project" || route.kind === "new-chat") return route.projectId;
  if (route.kind === "conversation") return route.projectId;
  return null;
}

// The OpenCode server's state, shown next to the conversation only while it is
// not ready. Send is disabled and Stop hidden in that state; the draft stays.
function ServerStateBadge() {
  const { t } = useTranslation();
  const opencode = useAppSelector((state) => state.connection.opencode);
  if (opencode === "ready") return null;

  const unavailable = opencode === "unavailable";
  return (
    <span
      className={`${badgeStyles.badge} ${unavailable ? badgeStyles.error : badgeStyles.warn}`}
      role="status"
    >
      <span className={badgeStyles.dot} aria-hidden="true" />
      {unavailable ? t("OpenCode unavailable") : t("Starting…")}
    </span>
  );
}

export function AppHeader({ route }: { route: AppRoute }) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const sidebarCollapsed = useAppSelector((state) => state.ui.sidebarCollapsed);
  const sidebarWidth = useAppSelector((state) => state.ui.sidebarWidth);
  const sidePanelOpen = useAppSelector((state) => state.ui.sidePanelOpen);
  // The header is mounted on every signed-in page, so the live stream opens
  // once per session and survives navigation between pages. It reads the
  // project on screen through this argument at a turn's end.
  const live = useEventStream(projectIdOf(route));

  const projectId = projectIdOf(route);
  const projects = useProjectsQuery(undefined, { skip: projectId === null });
  const project = projects.data?.projects.find((candidate) => candidate.id === projectId);

  const chatId = route.kind === "conversation" ? route.chatId : null;
  const summary = useAppSelector((state) =>
    chatId === null ? undefined : state.conversation.summaries[chatId],
  );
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
    case "conversation": {
      crumb = project === undefined ? null : project.name;
      const title = summary?.title ?? conversation.data?.title ?? "";
      heading = title === "" ? t("Conversation") : title;
      break;
    }
    default:
      break;
  }

  return (
    <header className={headerStyles.header}>
      <ActionIcon
        className={headerStyles.mobileBack}
        aria-label={t("Home")}
        component={Link}
        to="/"
        variant="subtle"
      >
        <IconArrowLeft size={20} />
      </ActionIcon>

      {sidebarCollapsed ? (
        <ActionIcon
          className={headerStyles.desktopOnly}
          aria-label={t("Expand sidebar")}
          onClick={() => dispatch(sidebarLayoutChanged({ width: sidebarWidth, collapsed: false }))}
        >
          <IconLayoutSidebarLeftExpand size={18} />
        </ActionIcon>
      ) : null}

      <div className={headerStyles.titles}>
        {crumb === null ? null : <p className={headerStyles.crumb}>{crumb}</p>}
        <h1 className={headerStyles.heading}>{heading}</h1>
      </div>

      {isConversation ? <ConnectionBadge state={live.state} /> : null}
      {isConversation ? <ServerStateBadge /> : null}

      {isConversation && !sidePanelOpen ? (
        <ActionIcon
          className={headerStyles.desktopOnly}
          aria-label={t("Expand panel")}
          onClick={() => dispatch(sidePanelToggled())}
        >
          <IconLayoutSidebarRightExpand size={18} />
        </ActionIcon>
      ) : null}
    </header>
  );
}
