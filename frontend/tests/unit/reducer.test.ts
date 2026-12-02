import { afterEach, describe, expect, it, vi } from "vitest";
import {
  defaultUiState,
  languageChanged,
  loadUiState,
  projectExpandedToggled,
  sidebarLayoutChanged,
  sidePanelClosed,
  sidePanelOpened,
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

  it("toggles a project expansion", () => {
    const expanded = uiReducer(defaultUiState, projectExpandedToggled("default"));
    expect(expanded.expandedProjects.default).toBe(true);

    const collapsed = uiReducer(expanded, projectExpandedToggled("default"));
    expect(collapsed.expandedProjects.default).toBe(false);
  });

  it("opens and closes the side panel", () => {
    const open = uiReducer(defaultUiState, sidePanelOpened("status"));
    expect(open.sidePanel).toBe("status");
    expect(open.sidePanelOpen).toBe(true);

    const closed = uiReducer(open, sidePanelClosed());
    expect(closed.sidePanel).toBe("status");
    expect(closed.sidePanelOpen).toBe(false);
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
