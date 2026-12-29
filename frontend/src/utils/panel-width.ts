// What the right panel may take in the desktop layout, where the sidebar,
// the conversation and the panel share the window. The sidebar counts zero
// when collapsed; the 360 px keeps the conversation usable, and the handles
// take 5 px each — the panel's handle always, the sidebar's when it is
// expanded. No borders are added: `box-sizing: border-box` puts each 1 px
// border inside its element's width. The minimum wins when the window is too
// narrow for both.
import { PANEL_MAX_WIDTH, PANEL_MIN_WIDTH } from "../store/ui-slice";

export const CONVERSATION_MIN_WIDTH = 360;
export const PANEL_HANDLE_WIDTH = 5;
export const SIDEBAR_HANDLE_WIDTH = 5;

export interface PanelWidthInput {
  windowWidth: number;
  sidebarWidth: number;
  sidebarCollapsed: boolean;
  // The width the user stores as a preference, already clamped to the panel's
  // own bounds by the store.
  storedWidth: number;
}

export interface PanelWidth {
  // The width to render now.
  width: number;
  // The most the window allows now; the drag handle stops here.
  max: number;
}

export function effectivePanelWidth({
  windowWidth,
  sidebarWidth,
  sidebarCollapsed,
  storedWidth,
}: PanelWidthInput): PanelWidth {
  const sidebar = sidebarCollapsed ? 0 : sidebarWidth;
  const handles = PANEL_HANDLE_WIDTH + (sidebarCollapsed ? 0 : SIDEBAR_HANDLE_WIDTH);
  const room = windowWidth - sidebar - CONVERSATION_MIN_WIDTH - handles;
  const max = Math.max(PANEL_MIN_WIDTH, Math.min(PANEL_MAX_WIDTH, room));
  return { width: Math.min(storedWidth, max), max };
}
