import { ActionIcon, Text } from "@mantine/core";
import { IconActivity, IconFolder, IconLayoutSidebarRightCollapse } from "@tabler/icons-react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "../hooks/use-language";
import { useAppDispatch, useAppSelector } from "../store";
import { mobilePanelChanged, sidePanelClosed, sidePanelOpened } from "../store/ui-slice";
import styles from "../styles/side-panel.module.css";
import type { AppRoute } from "../utils/path";
import { filesPath, statusPath } from "../utils/path";

function resolveTab(route: AppRoute, storedPanel: string): "files" | "status" {
  if (route.kind !== "conversation") return storedPanel === "status" ? "status" : "files";
  if (route.panel === "status") return "status";
  if (route.panel === "files" || route.panel === "preview") return "files";
  return storedPanel === "status" ? "status" : "files";
}

// The right panel on desktop and the middle view on mobile. Task 8 fills the
// Files browser and Task 7 the Status list; this shell owns the tabs, the
// preview route position, and progressive disclosure.
export function SidePanel({ route }: { route: AppRoute }) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const storedPanel = useAppSelector((state) => state.ui.sidePanel);

  const activeTab = resolveTab(route, storedPanel);

  const selectTab = (tab: "files" | "status") => {
    dispatch(sidePanelOpened(tab));
    if (route.kind === "conversation") {
      navigate(
        tab === "files"
          ? filesPath(route.projectId, route.chatId)
          : statusPath(route.projectId, route.chatId),
      );
    } else {
      dispatch(mobilePanelChanged(tab));
    }
  };

  const previewName =
    route.kind === "conversation" && route.previewPath !== null
      ? (route.previewPath.split("/").pop() ?? route.previewPath)
      : null;

  return (
    <aside className={styles.panel} aria-label={t("Conversation views")}>
      <div className={styles.tabs} role="tablist" aria-label={t("Conversation views")}>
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
        role="tabpanel"
        aria-labelledby={activeTab === "files" ? "side-tab-files" : "side-tab-status"}
      >
        {activeTab === "files" ? (
          previewName === null ? (
            <Text size="sm" c="dimmed">
              {t("No files in this project yet.")}
            </Text>
          ) : (
            <div className={styles.preview}>
              <Text size="xs" c="dimmed">
                {t("File preview")}
              </Text>
              <Text size="sm">{previewName}</Text>
            </div>
          )
        ) : (
          <div className={styles.status}>
            <Text size="xs" c="dimmed">
              {t("Primary agent")}
            </Text>
            <Text size="sm">{t("Idle")}</Text>
          </div>
        )}
      </div>
    </aside>
  );
}
