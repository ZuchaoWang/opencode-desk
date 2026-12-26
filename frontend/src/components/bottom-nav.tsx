import { IconActivity, IconFolder, IconLayoutDashboard, IconMessage } from "@tabler/icons-react";
import { useEffect } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "../hooks/use-language";
import { useAppDispatch, useAppSelector } from "../store";
import {
  type MobilePanel,
  mobilePanelChanged,
  newChatPreviewChanged,
  sidePanelOpened,
} from "../store/ui-slice";
import styles from "../styles/bottom-nav.module.css";
import type { AppRoute } from "../utils/path";
import {
  chatPath,
  filesPath,
  projectFilesPath,
  projectPath,
  projectStatusPath,
  statusPath,
} from "../utils/path";

const items = [
  { key: "chat", label: "Chat", icon: IconMessage },
  { key: "files", label: "Files", icon: IconFolder },
  { key: "status", label: "Status", icon: IconActivity },
] as const;

const projectItems = [
  { key: "overview", label: "Overview", icon: IconLayoutDashboard },
  { key: "files", label: "Files", icon: IconFolder },
  { key: "status", label: "Status", icon: IconActivity },
] as const;

// Mobile navigation while a conversation or New Chat is open. On conversation
// routes the URL changes; an unsaved New Chat keeps its URL and switches the
// body locally. A fresh New Chat always opens on the composer, never on the
// panel the previous conversation was left on.
export function BottomNav({ route }: { route: AppRoute }) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const mobilePanel = useAppSelector((state) => state.ui.mobilePanel);
  const newChatProject = route.kind === "new-chat" ? route.projectId : null;

  useEffect(() => {
    if (newChatProject !== null) dispatch(mobilePanelChanged("chat"));
  }, [dispatch, newChatProject]);

  if (route.kind !== "conversation" && route.kind !== "new-chat" && route.kind !== "project") {
    return null;
  }

  if (route.kind === "project") {
    const activeFor = (key: (typeof projectItems)[number]["key"]): boolean => {
      if (key === "status") return route.panel === "status";
      if (key === "files") return route.panel === "files" || route.panel === "preview";
      return route.panel === "overview";
    };
    return (
      <nav className={styles.nav} aria-label={t("Project views")}>
        {projectItems.map((item) => {
          const Icon = item.icon;
          const active = activeFor(item.key);
          const to =
            item.key === "overview"
              ? projectPath(route.projectId)
              : item.key === "files"
                ? projectFilesPath(route.projectId)
                : projectStatusPath(route.projectId);
          return (
            <Link
              key={item.key}
              to={to}
              className={styles.item}
              data-active={active || undefined}
              aria-current={active ? "page" : undefined}
            >
              <Icon size={19} aria-hidden="true" />
              <span>{t(item.label)}</span>
            </Link>
          );
        })}
      </nav>
    );
  }

  const activeFor = (key: (typeof items)[number]["key"]): boolean => {
    if (route.kind === "new-chat") return mobilePanel === key;
    if (key === "status") return route.panel === "status";
    if (key === "files") return route.panel === "files" || route.panel === "preview";
    return route.panel === "chat";
  };

  const openPanel = (key: MobilePanel) => {
    dispatch(mobilePanelChanged(key));
    if (key !== "chat") dispatch(sidePanelOpened(key));
    // A New Chat preview lives in local state; every navigation item closes it
    // so Files always opens on the tree.
    dispatch(newChatPreviewChanged(null));
  };

  return (
    <nav className={styles.nav} aria-label={t("Conversation views")}>
      {items.map((item) => {
        const Icon = item.icon;
        const active = activeFor(item.key);
        const content = (
          <>
            <Icon size={19} aria-hidden="true" />
            <span>{t(item.label)}</span>
          </>
        );
        if (route.kind === "conversation") {
          const to =
            item.key === "chat"
              ? chatPath(route.projectId, route.chatId)
              : item.key === "files"
                ? filesPath(route.projectId, route.chatId)
                : statusPath(route.projectId, route.chatId);
          return (
            <Link
              key={item.key}
              to={to}
              className={styles.item}
              data-active={active || undefined}
              aria-current={active ? "page" : undefined}
            >
              {content}
            </Link>
          );
        }
        return (
          <button
            key={item.key}
            type="button"
            className={styles.item}
            data-active={active || undefined}
            aria-current={active ? "page" : undefined}
            onClick={() => openPanel(item.key)}
          >
            {content}
          </button>
        );
      })}
    </nav>
  );
}
