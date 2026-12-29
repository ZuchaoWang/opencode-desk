import { MantineProvider } from "@mantine/core";
import {
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import { Provider } from "react-redux";
import { HashRouter, Outlet, useLocation } from "react-router-dom";
import { AppHeader } from "../components/app-header";
import { BottomNav } from "../components/bottom-nav";
import { SidePanel } from "../components/side-panel";
import { Sidebar } from "../components/sidebar";
import { useLanguage, useTranslation } from "../hooks/use-language";
import { store, useAppDispatch, useAppSelector } from "../store";
import {
  newChatPreviewChanged,
  PANEL_MIN_WIDTH,
  panelWidthChanged,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  sidebarLayoutChanged,
} from "../store/ui-slice";
import styles from "../styles/app.module.css";
import { effectivePanelWidth } from "../utils/panel-width";
import { type AppRoute, parseAppRoute } from "../utils/path";
import { AppRoutes } from "./routes";
import { theme } from "./theme";
import { installTouchGuard } from "./touch-guard";

const RESIZE_STEP = 16;

// The width the window gives the shell: the panel's effective maximum and
// width follow it while the user resizes the window.
function useWindowWidth(): number {
  const [width, setWidth] = useState(() => window.innerWidth);
  useEffect(() => {
    const onResize = () => setWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return width;
}

function ResizeHandle({
  target,
  width,
  max,
}: {
  target: "sidebar" | "panel";
  // The width the handle starts from and reports as its current value.
  width: number;
  // The width the handle stops at.
  max: number;
}) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const min = target === "sidebar" ? SIDEBAR_MIN_WIDTH : PANEL_MIN_WIDTH;

  const apply = (next: number) => {
    if (target === "sidebar") {
      dispatch(sidebarLayoutChanged({ width: next, collapsed: false }));
    } else {
      dispatch(panelWidthChanged(Math.min(max, next)));
    }
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLHRElement>) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = width;
    const onMove = (move: PointerEvent) => {
      const delta = move.clientX - startX;
      apply(startWidth + (target === "sidebar" ? delta : -delta));
    };
    const stop = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLHRElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const direction = event.key === "ArrowRight" ? RESIZE_STEP : -RESIZE_STEP;
    apply(width + (target === "sidebar" ? direction : -direction));
  };

  return (
    <hr
      aria-orientation="vertical"
      aria-label={t(target === "sidebar" ? "Resize sidebar" : "Resize panel")}
      aria-valuenow={width}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      data-kind={target}
      className={styles.resize}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
    />
  );
}

function Layout() {
  const location = useLocation();
  const route: AppRoute = parseAppRoute(location.pathname);
  const dispatch = useAppDispatch();
  const sidebarWidth = useAppSelector((state) => state.ui.sidebarWidth);
  const sidebarCollapsed = useAppSelector((state) => state.ui.sidebarCollapsed);
  const storedPanelWidth = useAppSelector((state) => state.ui.panelWidth);
  const sidePanelOpen = useAppSelector((state) => state.ui.sidePanelOpen);
  const mobilePanel = useAppSelector((state) => state.ui.mobilePanel);
  const windowWidth = useWindowWidth();
  const panel = effectivePanelWidth({
    windowWidth,
    sidebarWidth,
    sidebarCollapsed,
    storedWidth: storedPanelWidth,
  });

  // The New chat page's stored preview belongs to that one page: the moment
  // the route stops naming it — another page, or another project's New chat —
  // the stored path is dropped, so it never survives a leave, whether the
  // user goes through the sidebar or through the browser's history.
  const newChatPage = route.kind === "new-chat" ? route.projectId : null;
  const lastNewChatPage = useRef<string | null>(null);
  useEffect(() => {
    if (lastNewChatPage.current === newChatPage) return;
    lastNewChatPage.current = newChatPage;
    dispatch(newChatPreviewChanged(null));
  }, [dispatch, newChatPage]);

  const hasPanel =
    route.kind === "conversation" || route.kind === "new-chat" || route.kind === "project";
  // Only a route that actually renders a panel may hide the content on a
  // phone; a leftover New Chat panel must not blank another page.
  const mobilePanelOpen =
    route.kind === "conversation"
      ? route.panel !== "chat"
      : route.kind === "project"
        ? route.panel !== "overview"
        : route.kind === "new-chat"
          ? mobilePanel !== "chat"
          : false;
  // The URL names an open panel for Files, Status, and Preview routes even when
  // the desktop panel was collapsed; desktop CSS hides it in that case. On
  // mobile the bottom navigation switches through `data-mobile-panel`.
  const routePanelOpen =
    (route.kind === "conversation" && route.panel !== "chat") ||
    (route.kind === "project" && route.panel !== "overview");
  const panelVisible = hasPanel && (sidePanelOpen || routePanelOpen);
  const style = {
    "--sidebar-width": `${sidebarWidth}px`,
    "--panel-width": `${panel.width}px`,
  } as CSSProperties;

  // The signed-in shell is the page that must not move under a drag; the
  // login page, which is outside this layout, keeps its own native scrolling
  // for the keyboard.
  useEffect(() => installTouchGuard(), []);

  return (
    <div
      className={styles.shell}
      data-view={route.kind}
      data-sidebar-collapsed={sidebarCollapsed || undefined}
      data-mobile-panel={mobilePanelOpen || undefined}
      data-panel-open={sidePanelOpen || undefined}
      style={style}
    >
      <div className={styles.sidebarSlot}>
        <Sidebar route={route} />
      </div>
      {sidebarCollapsed ? null : (
        <ResizeHandle target="sidebar" width={sidebarWidth} max={SIDEBAR_MAX_WIDTH} />
      )}

      <div className={styles.main}>
        <AppHeader route={route} />
        <div className={styles.views}>
          <div className={styles.content}>
            <Outlet />
          </div>
          {panelVisible ? (
            <>
              <ResizeHandle target="panel" width={panel.width} max={panel.max} />
              <div className={styles.panelSlot}>
                <SidePanel route={route} />
              </div>
            </>
          ) : null}
        </div>
        <BottomNav route={route} />
      </div>
    </div>
  );
}

function LanguageEffect() {
  const language = useLanguage();
  useEffect(() => {
    document.documentElement.lang = language;
  }, [language]);
  return null;
}

export function App() {
  return (
    <Provider store={store}>
      <MantineProvider theme={theme} defaultColorScheme="light">
        <LanguageEffect />
        <HashRouter>
          <AppRoutes />
        </HashRouter>
      </MantineProvider>
    </Provider>
  );
}

export { Layout as AppLayout };
