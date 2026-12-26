import { ActionIcon } from "@mantine/core";
import {
  IconArrowLeft,
  IconLayoutSidebarLeftExpand,
  IconLayoutSidebarRightExpand,
} from "@tabler/icons-react";
import type { ReactNode } from "react";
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

// The conversation's title, read for exactly one conversation. Keyed by the
// route's ids where it is used: a switch between conversations remounts it,
// so the header carries no title of the conversation just left. The mount
// reads the conversation's stored record again, like the body's query does.
function ConversationTitle({ projectId, chatId }: { projectId: string; chatId: string }) {
  const { t } = useTranslation();
  const summary = useAppSelector((state) => state.conversation.summaries[chatId]);
  const conversation = useConversationQuery(
    { projectId, chatId },
    { refetchOnMountOrArgChange: true },
  );
  const title = summary?.title ?? conversation.data?.title ?? "";
  return <>{title === "" ? t("Conversation") : title}</>;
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
  // once per session and survives navigation between pages.
  const live = useEventStream();

  const projectId = projectIdOf(route);
  const projects = useProjectsQuery(undefined, { skip: projectId === null });
  const project = projects.data?.projects.find((candidate) => candidate.id === projectId);

  const isConversation = route.kind === "conversation" || route.kind === "new-chat";
  const hasPanel = isConversation || route.kind === "project";

  let crumb: string | null = null;
  let heading: ReactNode = "OpenCode Desk";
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
      heading = (
        <ConversationTitle
          key={`${route.projectId}/${route.chatId}`}
          projectId={route.projectId}
          chatId={route.chatId}
        />
      );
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

      {hasPanel && !sidePanelOpen ? (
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
