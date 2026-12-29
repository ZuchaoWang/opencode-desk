import { createSlice, type PayloadAction } from "@reduxjs/toolkit";
import { isLanguage, type Language } from "../i18n";

export const LANGUAGE_STORAGE_KEY = "desk.language";
export const SIDEBAR_STORAGE_KEY = "desk.sidebar";
export const PANEL_STORAGE_KEY = "desk.panel";

export const SIDEBAR_DEFAULT_WIDTH = 260;
export const SIDEBAR_MIN_WIDTH = 200;
export const SIDEBAR_MAX_WIDTH = 420;
export const PANEL_DEFAULT_WIDTH = 320;
export const PANEL_MIN_WIDTH = 240;
export const PANEL_MAX_WIDTH = 1200;

export type SidePanel = "files" | "status" | "preview";
export type MobilePanel = "chat" | "files" | "status";

export interface NewChatPreview {
  // The New chat page the preview was opened on: it counts as open only
  // there, and only until the route stops naming that page (the shell drops
  // it then), so an arrival at any New chat page shows the file tree.
  projectId: string;
  path: string;
}

export interface UiState {
  language: Language;
  expandedProjects: Record<string, boolean>;
  sidePanel: SidePanel;
  // Desktop visibility of the right panel.
  sidePanelOpen: boolean;
  // Mobile: whether the conversation body or the Files/Status panel is shown
  // for an unsaved New Chat. Conversation routes carry this in the URL.
  mobilePanel: MobilePanel;
  // The file a New Chat preview shows, by project-relative path, with the
  // page it was opened on. New Chat has no preview route: the URL stays, and
  // this state opens and closes instead.
  newChatPreview: NewChatPreview | null;
  sidebarWidth: number;
  sidebarCollapsed: boolean;
  panelWidth: number;
}

export const defaultUiState: UiState = {
  language: "en",
  expandedProjects: {},
  sidePanel: "files",
  sidePanelOpen: true,
  mobilePanel: "chat",
  newChatPreview: null,
  sidebarWidth: SIDEBAR_DEFAULT_WIDTH,
  sidebarCollapsed: false,
  panelWidth: PANEL_DEFAULT_WIDTH,
};

export function clampSidebarWidth(width: number): number {
  return Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, Math.round(width)));
}

export function clampPanelWidth(width: number): number {
  return Math.min(PANEL_MAX_WIDTH, Math.max(PANEL_MIN_WIDTH, Math.round(width)));
}

// A project is expanded when the user set it explicitly; otherwise the project
// whose page is open renders expanded. The sidebar uses this for both the
// rendered state and the next toggle value, so one click always flips what the
// user sees.
export function isProjectExpanded(
  expandedProjects: Record<string, boolean>,
  id: string,
  active: boolean,
): boolean {
  return expandedProjects[id] ?? active;
}

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function readJson(key: string): unknown {
  try {
    const raw = storage()?.getItem(key);
    return raw === null || raw === undefined ? undefined : JSON.parse(raw);
  } catch {
    return undefined;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    storage()?.setItem(key, JSON.stringify(value));
  } catch {
    // Preferences stay in memory when the store is unavailable or full.
  }
}

// Restores the persisted preferences. The store uses this as preloaded state
// so the first render already has the user's language and panel sizes.
export function loadUiState(): UiState {
  let language = defaultUiState.language;
  try {
    const stored = storage()?.getItem(LANGUAGE_STORAGE_KEY);
    if (isLanguage(stored)) language = stored;
  } catch {
    // Keep the default.
  }

  const sidebar = readJson(SIDEBAR_STORAGE_KEY) as { width?: unknown; collapsed?: unknown } | null;
  const sidebarWidth =
    typeof sidebar === "object" && sidebar !== null && typeof sidebar.width === "number"
      ? clampSidebarWidth(sidebar.width)
      : defaultUiState.sidebarWidth;
  const sidebarCollapsed =
    typeof sidebar === "object" && sidebar !== null && sidebar.collapsed === true;

  const panel = readJson(PANEL_STORAGE_KEY) as { width?: unknown } | null;
  const panelWidth =
    typeof panel === "object" && panel !== null && typeof panel.width === "number"
      ? clampPanelWidth(panel.width)
      : defaultUiState.panelWidth;

  return {
    ...defaultUiState,
    language,
    sidebarWidth,
    sidebarCollapsed,
    panelWidth,
  };
}

const uiSlice = createSlice({
  name: "ui",
  initialState: defaultUiState,
  reducers: {
    // Language and layout are browser preferences. These two reducers persist
    // their value directly so every dispatch, from any page, is remembered.
    languageChanged(state, action: PayloadAction<Language>) {
      state.language = action.payload;
      try {
        storage()?.setItem(LANGUAGE_STORAGE_KEY, action.payload);
      } catch {
        // Keep the in-memory choice.
      }
    },
    sidebarLayoutChanged(state, action: PayloadAction<{ width: number; collapsed: boolean }>) {
      state.sidebarWidth = clampSidebarWidth(action.payload.width);
      state.sidebarCollapsed = action.payload.collapsed;
      writeJson(SIDEBAR_STORAGE_KEY, {
        width: state.sidebarWidth,
        collapsed: state.sidebarCollapsed,
      });
    },
    panelWidthChanged(state, action: PayloadAction<number>) {
      state.panelWidth = clampPanelWidth(action.payload);
      writeJson(PANEL_STORAGE_KEY, { width: state.panelWidth });
    },
    projectExpansionSet(state, action: PayloadAction<{ id: string; expanded: boolean }>) {
      state.expandedProjects[action.payload.id] = action.payload.expanded;
    },
    sidePanelOpened(state, action: PayloadAction<SidePanel>) {
      state.sidePanel = action.payload;
      state.sidePanelOpen = true;
    },
    sidePanelClosed(state) {
      state.sidePanelOpen = false;
    },
    sidePanelToggled(state) {
      state.sidePanelOpen = !state.sidePanelOpen;
    },
    mobilePanelChanged(state, action: PayloadAction<MobilePanel>) {
      state.mobilePanel = action.payload;
    },
    newChatPreviewChanged(state, action: PayloadAction<NewChatPreview | null>) {
      state.newChatPreview = action.payload;
    },
  },
});

export const {
  languageChanged,
  sidebarLayoutChanged,
  panelWidthChanged,
  projectExpansionSet,
  sidePanelOpened,
  sidePanelClosed,
  sidePanelToggled,
  mobilePanelChanged,
  newChatPreviewChanged,
} = uiSlice.actions;

export const uiReducer = uiSlice.reducer;

export const selectLanguage = (state: { ui: UiState }): Language => state.ui.language;
