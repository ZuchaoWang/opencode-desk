import { ActionIcon } from "@mantine/core";
import { IconActivity, IconFolder, IconLayoutSidebarRightCollapse } from "@tabler/icons-react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "../hooks/use-language";
import { FilesView } from "../pages/conversation/files-view";
import { useAppDispatch, useAppSelector } from "../store";
import {
  mobilePanelChanged,
  newChatPreviewChanged,
  sidePanelClosed,
  sidePanelOpened,
} from "../store/ui-slice";
import styles from "../styles/side-panel.module.css";
import type { AppRoute } from "../utils/path";
import {
  filesPath,
  previewPath,
  projectFilesPath,
  projectPreviewPath,
  projectStatusPath,
  statusPath,
} from "../utils/path";
import { ProjectStatusPanel } from "./status/project-status-panel";
import { StatusPanel } from "./status-panel";

function resolveTab(route: AppRoute, storedPanel: string): "files" | "status" {
  if (route.kind === "project") {
    if (route.panel === "status") return "status";
    if (route.panel === "files" || route.panel === "preview") return "files";
    return storedPanel === "status" ? "status" : "files";
  }
  if (route.kind !== "conversation") return storedPanel === "status" ? "status" : "files";
  if (route.panel === "status") return "status";
  if (route.panel === "files" || route.panel === "preview") return "files";
  return storedPanel === "status" ? "status" : "files";
}

// The right panel on desktop and the middle view on mobile: the Files browser
// with its preview, or the Status list. The tabs sit above the body; on
// mobile the tabs hide and the panel replaces the conversation body.
export function SidePanel({ route }: { route: AppRoute }) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const storedPanel = useAppSelector((state) => state.ui.sidePanel);
  const newChatPreview = useAppSelector((state) => state.ui.newChatPreview);

  const activeTab = resolveTab(route, storedPanel);
  const isConversation = route.kind === "conversation";
  const isProject = route.kind === "project";
  const isNewChat = route.kind === "new-chat";
  const viewsLabel = isProject ? t("Project views") : t("Conversation views");

  const selectTab = (tab: "files" | "status") => {
    dispatch(sidePanelOpened(tab));
    if (isConversation) {
      navigate(
        tab === "files"
          ? filesPath(route.projectId, route.chatId)
          : statusPath(route.projectId, route.chatId),
      );
    } else if (isProject) {
      navigate(
        tab === "files" ? projectFilesPath(route.projectId) : projectStatusPath(route.projectId),
      );
    } else {
      dispatch(mobilePanelChanged(tab));
    }
  };

  // A preview is open: named by the route on a conversation or a project, by
  // the stored state in New Chat — but only the state that was opened on this
  // very page's project, so an arrival at another project's New chat page
  // finds none — where no preview route exists.
  const openPath =
    isConversation && route.panel === "preview"
      ? route.previewPath
      : isProject && route.panel === "preview"
        ? route.previewPath
        : isNewChat
          ? newChatPreview?.projectId === route.projectId
            ? newChatPreview.path
            : null
          : null;

  const openFile = (path: string) => {
    if (isConversation) navigate(previewPath(route.projectId, route.chatId, path));
    else if (isProject) navigate(projectPreviewPath(route.projectId, path));
    else if (isNewChat) dispatch(newChatPreviewChanged({ projectId: route.projectId, path }));
  };

  const changePath = (next: string | null) => {
    if (isConversation) {
      navigate(
        next === null
          ? filesPath(route.projectId, route.chatId)
          : previewPath(route.projectId, route.chatId, next),
      );
    } else if (isProject) {
      navigate(
        next === null
          ? projectFilesPath(route.projectId)
          : projectPreviewPath(route.projectId, next),
      );
    } else if (isNewChat) {
      dispatch(
        newChatPreviewChanged(next === null ? null : { projectId: route.projectId, path: next }),
      );
    }
  };

  return (
    <aside className={styles.panel} aria-label={viewsLabel}>
      <div className={styles.tabs} role="tablist" aria-label={viewsLabel}>
        <button
          type="button"
          role="tab"
          id="side-tab-files"
          aria-selected={activeTab === "files"}
          aria-controls="side-panel-body"
          className={styles.tab}
          data-active={activeTab === "files" || undefined}
          onClick={() => selectTab("files")}
        >
          <IconFolder size={16} aria-hidden="true" />
          <span>{t("Files")}</span>
        </button>
        <button
          type="button"
          role="tab"
          id="side-tab-status"
          aria-selected={activeTab === "status"}
          aria-controls="side-panel-body"
          className={styles.tab}
          data-active={activeTab === "status" || undefined}
          onClick={() => selectTab("status")}
        >
          <IconActivity size={16} aria-hidden="true" />
          <span>{t("Status")}</span>
        </button>
        <ActionIcon
          className={styles.collapse}
          aria-label={t("Collapse panel")}
          onClick={() => dispatch(sidePanelClosed())}
        >
          <IconLayoutSidebarRightCollapse size={18} />
        </ActionIcon>
      </div>

      <div
        className={styles.body}
        id="side-panel-body"
        data-preview-open={(activeTab === "files" && openPath !== null) || undefined}
        role="tabpanel"
        aria-labelledby={activeTab === "files" ? "side-tab-files" : "side-tab-status"}
      >
        {activeTab === "files" ? (
          isConversation || isNewChat || isProject ? (
            // Bound to the project the address names: keyed so a switch
            // between projects remounts the browser — the tree, its dialogs,
            // its upload state — instead of showing the project just left's
            // rows under the new project's name.
            <FilesView
              key={route.projectId}
              projectId={route.projectId}
              openPath={openPath}
              onOpen={openFile}
              onPathChanged={changePath}
            />
          ) : null
        ) : isProject ? (
          <ProjectStatusPanel key={route.projectId} projectId={route.projectId} />
        ) : isConversation || isNewChat ? (
          <StatusPanel
            key={route.projectId}
            projectId={route.projectId}
            chatId={isConversation ? route.chatId : null}
          />
        ) : null}
      </div>
    </aside>
  );
}
