import { describe, expect, it } from "vitest";
import {
  CONVERSATION_MIN_WIDTH,
  effectivePanelWidth,
  PANEL_CHROME_WIDTH,
} from "../../src/utils/panel-width";

describe("effectivePanelWidth", () => {
  it("keeps a stored width under the window's allowance", () => {
    const result = effectivePanelWidth({
      windowWidth: 1920,
      sidebarWidth: 260,
      sidebarCollapsed: false,
      storedWidth: 320,
    });

    expect(result).toEqual({ width: 320, max: 1200 });
  });

  it("caps the panel at 1200 in a wide window", () => {
    const result = effectivePanelWidth({
      windowWidth: 1920,
      sidebarWidth: 260,
      sidebarCollapsed: false,
      storedWidth: 1200,
    });

    // 1920 - 260 - 360 - 7 = 1293, over the panel's own maximum.
    expect(result).toEqual({ width: 1200, max: 1200 });
  });

  it("caps the panel so the conversation keeps 360 px in a narrower window", () => {
    const result = effectivePanelWidth({
      windowWidth: 1000,
      sidebarWidth: 260,
      sidebarCollapsed: false,
      storedWidth: 1200,
    });

    // 1000 - 260 - 360 - 7 = 373.
    expect(result).toEqual({ width: 373, max: 373 });
  });

  it("counts no sidebar when the sidebar is collapsed", () => {
    const result = effectivePanelWidth({
      windowWidth: 1000,
      sidebarWidth: 260,
      sidebarCollapsed: true,
      storedWidth: 1200,
    });

    expect(result.max).toBe(1000 - CONVERSATION_MIN_WIDTH - PANEL_CHROME_WIDTH);
    expect(result.width).toBe(result.max);
  });

  it("keeps the 240 px minimum when the window is too narrow for both", () => {
    const result = effectivePanelWidth({
      windowWidth: 700,
      sidebarWidth: 260,
      sidebarCollapsed: false,
      storedWidth: 1200,
    });

    // 700 - 260 - 360 - 7 is negative: the minimum wins.
    expect(result).toEqual({ width: 240, max: 240 });
  });

  it("leaves a stored width below the window's allowance untouched", () => {
    const result = effectivePanelWidth({
      windowWidth: 900,
      sidebarWidth: 260,
      sidebarCollapsed: false,
      storedWidth: 240,
    });

    // 900 - 260 - 360 - 7 = 273.
    expect(result).toEqual({ width: 240, max: 273 });
  });
});
