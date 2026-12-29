import { afterEach, describe, expect, it, vi } from "vitest";
import {
  defaultUiState,
  isProjectExpanded,
  languageChanged,
  loadUiState,
  mobilePanelChanged,
  panelWidthChanged,
  projectExpansionSet,
  sidebarLayoutChanged,
  sidePanelClosed,
  sidePanelOpened,
  sidePanelToggled,
  uiReducer,
} from "../../src/store/ui-slice";

function memoryStorage(initial: Record<string, string> = {}): Storage {
  const values = new Map<string, string>(Object.entries(initial));
  return {
    get length() {
      return values.size;
    },
    clear: () => {
      values.clear();
    },
    getItem: (key: string) => values.get(key) ?? null,
    key: (index: number) => [...values.keys()][index] ?? null,
    removeItem: (key: string) => {
      values.delete(key);
    },
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  } as Storage;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("ui reducer", () => {
  it("starts in English with the panel closed and the sidebar expanded", () => {
    expect(defaultUiState.language).toBe("en");
    expect(defaultUiState.sidePanelOpen).toBe(true);
    expect(defaultUiState.sidebarCollapsed).toBe(false);
    expect(defaultUiState.expandedProjects).toEqual({});
  });

  it("restores the language and sidebar layout from localStorage", () => {
    vi.stubGlobal(
      "localStorage",
      memoryStorage({
        "desk.language": "zh",
        "desk.sidebar": JSON.stringify({ width: 300, collapsed: true }),
      }),
    );

    const state = loadUiState();

    expect(state.language).toBe("zh");
    expect(state.sidebarWidth).toBe(300);
    expect(state.sidebarCollapsed).toBe(true);
  });

  it("falls back to defaults for unreadable stored values", () => {
    vi.stubGlobal(
      "localStorage",
      memoryStorage({ "desk.language": "fr", "desk.sidebar": "not json" }),
    );

    const state = loadUiState();

    expect(state.language).toBe("en");
    expect(state.sidebarWidth).toBe(defaultUiState.sidebarWidth);
    expect(state.sidebarCollapsed).toBe(false);
  });

  it("persists a language change", () => {
    const storage = memoryStorage();
    vi.stubGlobal("localStorage", storage);

    const state = uiReducer(defaultUiState, languageChanged("zh"));

    expect(state.language).toBe("zh");
    expect(storage.getItem("desk.language")).toBe("zh");
  });

  it("sets a project expansion explicitly, so one click matches the rendered state", () => {
    const active = isProjectExpanded({}, "default", true);
    expect(active).toBe(true);

    const collapsed = uiReducer(
      defaultUiState,
      projectExpansionSet({ id: "default", expanded: !active }),
    );
    expect(collapsed.expandedProjects.default).toBe(false);
    expect(isProjectExpanded(collapsed.expandedProjects, "default", true)).toBe(false);

    const reopened = uiReducer(collapsed, projectExpansionSet({ id: "default", expanded: true }));
    expect(isProjectExpanded(reopened.expandedProjects, "default", true)).toBe(true);
  });

  it("starts an inactive project collapsed and expands it in one click", () => {
    const inactive = isProjectExpanded({}, "other", false);
    expect(inactive).toBe(false);

    const expanded = uiReducer(
      defaultUiState,
      projectExpansionSet({ id: "other", expanded: !inactive }),
    );
    expect(isProjectExpanded(expanded.expandedProjects, "other", false)).toBe(true);
  });

  it("opens and closes the side panel", () => {
    const open = uiReducer(defaultUiState, sidePanelOpened("status"));
    expect(open.sidePanel).toBe("status");
    expect(open.sidePanelOpen).toBe(true);

    const closed = uiReducer(open, sidePanelClosed());
    expect(closed.sidePanel).toBe("status");
    expect(closed.sidePanelOpen).toBe(false);

    expect(uiReducer(closed, sidePanelToggled()).sidePanelOpen).toBe(true);
  });

  it("tracks the mobile panel choice", () => {
    const files = uiReducer(defaultUiState, mobilePanelChanged("files"));
    expect(files.mobilePanel).toBe("files");

    const chat = uiReducer(files, mobilePanelChanged("chat"));
    expect(chat.mobilePanel).toBe("chat");
  });

  it("clamps and persists the panel width", () => {
    const storage = memoryStorage();
    vi.stubGlobal("localStorage", storage);

    const widest = uiReducer(defaultUiState, panelWidthChanged(2000));
    expect(widest.panelWidth).toBe(1200);
    expect(JSON.parse(storage.getItem("desk.panel") ?? "{}")).toEqual({ width: 1200 });

    const wide = uiReducer(widest, panelWidthChanged(900));
    expect(wide.panelWidth).toBe(900);

    const narrow = uiReducer(wide, panelWidthChanged(10));
    expect(narrow.panelWidth).toBe(240);
    const atFloor = uiReducer(narrow, panelWidthChanged(239.6));
    expect(atFloor.panelWidth).toBe(240);
  });

  it("clamps and persists the sidebar layout", () => {
    const storage = memoryStorage();
    vi.stubGlobal("localStorage", storage);

    const state = uiReducer(defaultUiState, sidebarLayoutChanged({ width: 900, collapsed: false }));

    expect(state.sidebarWidth).toBeLessThanOrEqual(420);
    expect(JSON.parse(storage.getItem("desk.sidebar") ?? "{}")).toEqual({
      width: state.sidebarWidth,
      collapsed: false,
    });
  });
});
