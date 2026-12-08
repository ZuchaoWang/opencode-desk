import { deskEnv } from "../fixtures";
import {
  expect,
  fileRow,
  login,
  openConversation,
  openFile,
  pagerPosition,
  pagerReachable,
  test,
} from "../helpers";

// The mobile project's specs: the 390×844 viewport swaps the side panel for
// the bottom navigation, and the header carries the back action.
test.describe("mobile", () => {
  test("Home shows the sidebar with the projects", async ({ page }) => {
    const env = await deskEnv();
    await login(page, env);
    const sidebar = page.getByRole("complementary", { name: "Projects" });
    await expect(sidebar).toBeVisible();
    await expect(sidebar.getByRole("link", { name: "Diabetes research" })).toBeVisible();
    await expect(sidebar.getByRole("link", { name: "New project" })).toBeVisible();
  });

  test("the bottom navigation switches Chat, Files, and Status", async ({ page }) => {
    const env = await deskEnv();
    const seed = env.conversations.survey;
    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);
    const nav = page.getByRole("navigation", { name: "Conversation views" });
    await expect(nav).toBeVisible();

    await nav.getByRole("link", { name: "Files" }).click();
    await expect(page).toHaveURL(/\/files$/);
    await expect(
      page.locator('[class*="projectName"]', { hasText: "statistics" }).first(),
    ).toHaveText("statistics");
    await expect(page.getByLabel("Message", { exact: true })).toBeHidden();

    await nav.getByRole("link", { name: "Status" }).click();
    await expect(page).toHaveURL(/\/status$/);
    await expect(page.getByRole("heading", { name: "Primary agent" })).toBeVisible();

    await nav.getByRole("link", { name: "Chat" }).click();
    await expect(page).not.toHaveURL(/\/(files|status)$/);
    await expect(page.getByLabel("Message", { exact: true })).toBeVisible();
  });

  test("a preview replaces the body and Back returns to Files", async ({ page }) => {
    const env = await deskEnv();
    const seed = env.conversations.survey;
    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);
    const nav = page.getByRole("navigation", { name: "Conversation views" });
    await nav.getByRole("link", { name: "Files" }).click();

    await openFile(page, env.files.text);
    await expect(page).toHaveURL(new RegExp(`files/${env.files.text}$`));
    await expect(page.getByText("Week 1: collected 42 records.")).toBeVisible();
    // The tree is out of the way while the preview replaces the body.
    await expect(fileRow(page, env.files.csv)).toBeHidden();

    await page.getByRole("button", { name: "Back to files" }).click();
    await expect(page).toHaveURL(new RegExp(`chats/${seed.id}/files$`));
    await expect(fileRow(page, env.files.csv)).toBeVisible();
  });

  test("on New Chat the panel's body is marked only while Files shows a preview", async ({
    page,
  }) => {
    const env = await deskEnv();
    const seed = env.conversations.survey;
    await login(page, env);
    // The mark lets the body hand its height down, which only the Files view
    // uses. A preview of New Chat lives in the page's own state, and a tap on
    // the bottom bar closes it, so Status is never shown under the mark.
    await page.goto(`${env.baseUrl}#/projects/${seed.project}/new-chat`);
    const nav = page.getByRole("navigation", { name: "Conversation views" });
    const body = page.locator("#side-panel-body");
    await nav.getByRole("button", { name: "Files" }).click();
    await expect(body).not.toHaveAttribute("data-preview-open");

    await openFile(page, env.files.text);
    await expect(body).toHaveAttribute("data-preview-open", "true");
    await nav.getByRole("button", { name: "Status" }).click();
    await expect(page.getByRole("heading", { name: "Primary agent" })).toBeVisible();
    await expect(body).not.toHaveAttribute("data-preview-open");
  });

  test("the PDF pager is visible without scrolling and Back stays reachable", async ({ page }) => {
    const env = await deskEnv();
    const seed = env.conversations.survey;
    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);
    const nav = page.getByRole("navigation", { name: "Conversation views" });
    await nav.getByRole("link", { name: "Files" }).click();

    await openFile(page, env.files.pdf);
    await expect(page.getByText("Page 1 of 3")).toBeVisible({ timeout: 20_000 });
    const body = page.locator('[class*="previewBody"]');
    const next = page.getByRole("button", { name: "Next page" });
    const [b, n] = await Promise.all([body.boundingBox(), next.boundingBox()]);
    if (b === null || n === null) throw new Error("a region had no box");
    expect(n.y).toBeGreaterThanOrEqual(b.y - 1);
    expect(n.y + n.height).toBeLessThanOrEqual(b.y + b.height + 1);

    await next.click();
    await expect(page.getByText("Page 2 of 3")).toBeVisible();
    await page.getByRole("button", { name: "Back to files" }).click();
    await expect(page).toHaveURL(new RegExp(`chats/${seed.id}/files$`));
    await expect(fileRow(page, env.files.csv)).toBeVisible();
  });

  test("in landscape the PDF page buttons can be pressed without scrolling the panel", async ({
    page,
  }) => {
    const env = await deskEnv();
    const seed = env.conversations.survey;
    await page.setViewportSize({ width: 667, height: 375 });
    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);
    await page
      .getByRole("navigation", { name: "Conversation views" })
      .getByRole("link", { name: "Files" })
      .click();

    await openFile(page, env.files.pdf);
    await expect(page.getByText("Page 1 of 3")).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('[class*="previewCanvas"]')).toBeVisible({ timeout: 20_000 });
    // A page is taller than the preview's area, so the preview scrolls and
    // the buttons have to hold their place at its bottom, above the
    // navigation.
    const opened = await pagerPosition(page);
    expect(opened.previewContent).toBeGreaterThan(opened.previewVisible);
    expect(opened.previewVisible, JSON.stringify(opened)).toBeGreaterThanOrEqual(120);
    expect(pagerReachable(opened), JSON.stringify(opened)).toBe(true);
    await page.locator('[class*="previewBody"]').evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    const scrolled = await pagerPosition(page);
    expect(pagerReachable(scrolled), JSON.stringify(scrolled)).toBe(true);

    await page.getByRole("button", { name: "Next page" }).click();
    await expect(page.getByText("Page 2 of 3")).toBeVisible();
  });

  test("the page itself stays put and only its scroll areas move", async ({ page }) => {
    const env = await deskEnv();
    await login(page, env);
    await openConversation(page, env, env.projects.statistics, env.conversations.survey.id);
    // The transcript mounts once the conversation has loaded; the connection
    // badge alone can appear before it.
    await expect(page.getByLabel("Message", { exact: true })).toBeVisible();

    const state = await page.evaluate(() => {
      const transcript = document.querySelector<HTMLElement>('[class*="scroll"]');
      const content = document.querySelector<HTMLElement>('[class*="content"]');
      const scrolling = document.scrollingElement;
      const shell = document.querySelector<HTMLElement>("[data-view]");
      return {
        html: getComputedStyle(document.documentElement).overscrollBehaviorY,
        body: getComputedStyle(document.body).overscrollBehaviorY,
        transcript: transcript === null ? null : getComputedStyle(transcript).overscrollBehaviorY,
        content: content === null ? null : getComputedStyle(content).overscrollBehaviorY,
        beyondViewport: scrolling === null ? -1 : scrolling.scrollHeight - scrolling.clientHeight,
        shell: shell === null ? -1 : Math.round(shell.getBoundingClientRect().height),
        viewport: window.innerHeight,
      };
    });
    // Neither the page nor its scroll areas hand a drag to the browser, which
    // would bounce the whole shell or pull the page down to refresh.
    expect(state.html).toBe("none");
    expect(state.body).toBe("none");
    expect(state.transcript).toBe("contain");
    expect(state.content).toBe("contain");
    // No part of the page lies beyond the viewport, so a drag has nothing of
    // the page to move.
    expect(state.beyondViewport).toBeLessThanOrEqual(1);
    expect(state.shell).toBe(state.viewport);

    // A wheel over the header, outside every scroll area, leaves the page
    // where it is.
    await page.mouse.move(195, 12);
    await page.mouse.wheel(0, 600);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
  });

  test("a vertical drag outside a scroll area is cancelled before the browser moves the page", async ({
    page,
  }) => {
    const env = await deskEnv();
    await login(page, env);
    await openConversation(page, env, env.projects.statistics, env.conversations.survey.id);
    await expect(page.getByLabel("Message", { exact: true })).toBeVisible();

    const result = await page.evaluate(() => {
      const touch = (target: Element, y: number) =>
        new Touch({ identifier: 1, target, clientX: 120, clientY: y, pageX: 120, pageY: y });
      // The same gesture shape the browser hands the page: one finger, a
      // start and a move. Returns whether the page told the browser not to
      // scroll.
      const drag = (target: Element, from: number, to: number) => {
        const start = touch(target, from);
        target.dispatchEvent(
          new TouchEvent("touchstart", {
            touches: [start],
            targetTouches: [start],
            changedTouches: [start],
            bubbles: true,
            cancelable: true,
          }),
        );
        const end = touch(target, to);
        const move = new TouchEvent("touchmove", {
          touches: [end],
          targetTouches: [end],
          changedTouches: [end],
          bubbles: true,
          cancelable: true,
        });
        target.dispatchEvent(move);
        return move.defaultPrevented;
      };

      // A box of its own, tall enough to scroll, so the check of a drag that
      // is allowed does not depend on the fixture's transcript length.
      const box = document.createElement("div");
      box.style.cssText =
        "position:fixed;top:120px;left:0;width:120px;height:100px;overflow-y:auto";
      const inner = document.createElement("div");
      inner.style.height = "500px";
      box.append(inner);
      document.body.append(box);
      box.scrollTop = 50;
      try {
        const header = document.querySelector('[class*="header"]');
        return {
          outside: header === null ? null : drag(header, 20, 120),
          inside: drag(inner, 220, 120),
        };
      } finally {
        box.remove();
      }
    });

    // The page cancels the drag where only it could move, and leaves the drag
    // to a scroll area that can still take it.
    expect(result.outside).toBe(true);
    expect(result.inside).toBe(false);
    // The shell still has nothing of its own to scroll.
    expect(
      await page.evaluate(
        () => window.scrollY === 0 && document.documentElement.scrollHeight <= innerHeight + 1,
      ),
    ).toBe(true);
  });

  test("the installed app turns pinch and double-tap zoom off", async ({ page }) => {
    const env = await deskEnv();
    // iOS reports an installed home-screen app this way; Chromium and Android
    // use the display-mode media query, which follows the manifest.
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "standalone", { value: true, configurable: true });
    });
    await page.goto(`${env.baseUrl}#/login`);
    await expect(page.getByRole("button", { name: "Log in" })).toBeVisible();

    const state = await page.evaluate(() => {
      const meta = document.querySelector('meta[name="viewport"]')?.getAttribute("content") ?? "";
      const gesture = new Event("gesturestart", { bubbles: true, cancelable: true });
      document.dispatchEvent(gesture);
      return {
        meta,
        standalone: document.documentElement.dataset.standalone === "true",
        touchAction: getComputedStyle(document.documentElement).touchAction,
        gestureBlocked: gesture.defaultPrevented,
      };
    });

    // The viewport asks for no zoom; `touch-action` allows panning only; and
    // Safari's pinch event is cancelled for the browsers that ignore both.
    expect(state.meta).toContain("maximum-scale=1");
    expect(state.meta).toContain("user-scalable=no");
    expect(state.standalone).toBe(true);
    expect(state.touchAction).toContain("pan-x");
    expect(state.touchAction).toContain("pan-y");
    expect(state.touchAction).not.toContain("pinch-zoom");
    expect(state.gestureBlocked).toBe(true);
  });

  test("a browser tab keeps pinch zoom", async ({ page }) => {
    const env = await deskEnv();
    await page.goto(`${env.baseUrl}#/login`);
    await expect(page.getByRole("button", { name: "Log in" })).toBeVisible();

    const state = await page.evaluate(() => {
      const meta = document.querySelector('meta[name="viewport"]')?.getAttribute("content") ?? "";
      const gesture = new Event("gesturestart", { bubbles: true, cancelable: true });
      document.dispatchEvent(gesture);
      return {
        meta,
        standalone: document.documentElement.dataset.standalone === "true",
        touchAction: getComputedStyle(document.documentElement).touchAction,
        gestureBlocked: gesture.defaultPrevented,
      };
    });

    // A reader in the browser keeps the zoom the browser offers; the fallback
    // below lets them pan a magnified page instead of being trapped.
    expect(state.meta).not.toContain("maximum-scale");
    expect(state.meta).not.toContain("user-scalable=no");
    expect(state.standalone).toBe(false);
    expect(state.touchAction).toBe("auto");
    expect(state.gestureBlocked).toBe(false);
  });

  test("if a browser still magnifies the page, it is not held in place", async ({ page }) => {
    const env = await deskEnv();
    await login(page, env);
    await openConversation(page, env, env.projects.statistics, env.conversations.survey.id);
    await expect(page.getByLabel("Message", { exact: true })).toBeVisible();

    // The page asks for no zoom, so CDP's page scale is clamped and cannot
    // stand in for a browser that ignores the request (iOS does). Report the
    // same scale the watcher would see and let it decide.
    const setScale = async (value: number) => {
      await page.evaluate((scale) => {
        const viewport = window.visualViewport;
        if (viewport === null) return;
        Object.defineProperty(viewport, "scale", { value: scale, configurable: true });
        viewport.dispatchEvent(new Event("resize"));
      }, value);
    };

    const state = () =>
      page.evaluate(() => ({
        marked: document.documentElement.dataset.zoomed === "true",
        root: getComputedStyle(document.documentElement).overscrollBehaviorY,
      }));

    // A synthetic one-finger drag returns whether the page told the browser
    // not to scroll.
    const dragHeader = () =>
      page.evaluate(() => {
        const header = document.querySelector('[class*="header"]');
        if (header === null) return null;
        const touch = (y: number) =>
          new Touch({ identifier: 1, target: header, clientX: 120, clientY: y });
        const start = touch(200);
        header.dispatchEvent(
          new TouchEvent("touchstart", {
            touches: [start],
            targetTouches: [start],
            changedTouches: [start],
            bubbles: true,
            cancelable: true,
          }),
        );
        const end = touch(100);
        const move = new TouchEvent("touchmove", {
          touches: [end],
          targetTouches: [end],
          changedTouches: [end],
          bubbles: true,
          cancelable: true,
        });
        header.dispatchEvent(move);
        return move.defaultPrevented;
      });

    // Magnified: the root hands the pan back and the guard stands down.
    await setScale(2);
    await page.waitForFunction(() => document.documentElement.dataset.zoomed === "true");
    expect(await state()).toEqual({ marked: true, root: "auto" });
    expect(await dragHeader()).toBe(false);

    // Normal: the page is held still again.
    await setScale(1);
    await page.waitForFunction(() => document.documentElement.dataset.zoomed !== "true");
    expect(await state()).toEqual({ marked: false, root: "none" });
    expect(await dragHeader()).toBe(true);
  });

  test("the login page keeps its own scrolling on a short window", async ({ page }) => {
    const env = await deskEnv();
    await page.setViewportSize({ width: 390, height: 240 });
    await page.goto(`${env.baseUrl}#/login`);
    await expect(page.getByRole("button", { name: "Log in" })).toBeVisible();

    const state = await page.evaluate(() => {
      const doc = document.scrollingElement;
      const form = document.querySelector("form");
      if (doc === null || form === null) return null;
      doc.scrollTop = 80;
      const scrolled = doc.scrollTop;
      doc.scrollTop = 0;
      const touch = (y: number) =>
        new Touch({ identifier: 1, target: form, clientX: 120, clientY: y });
      const start = touch(180);
      form.dispatchEvent(
        new TouchEvent("touchstart", {
          touches: [start],
          targetTouches: [start],
          changedTouches: [start],
          bubbles: true,
          cancelable: true,
        }),
      );
      const end = touch(100);
      const move = new TouchEvent("touchmove", {
        touches: [end],
        targetTouches: [end],
        changedTouches: [end],
        bubbles: true,
        cancelable: true,
      });
      form.dispatchEvent(move);
      return { scrolled, prevented: move.defaultPrevented };
    });

    // The guard belongs to the signed-in shell only: the login page still
    // scrolls when the keyboard leaves it a short window.
    if (state === null) throw new Error("the login page was not laid out");
    expect(state.scrolled).toBeGreaterThan(0);
    expect(state.prevented).toBe(false);
  });

  test("the header's back action returns Home", async ({ page }) => {
    const env = await deskEnv();
    const seed = env.conversations.survey;
    await login(page, env);
    await openConversation(page, env, seed.project, seed.id);
    // The header's back action is an icon link (Mantine ActionIcon as a Link).
    await page.getByRole("link", { name: "Home" }).click();
    await expect(page).toHaveURL(/#\/$/);
    // Home's headline is hidden on the mobile viewport; the project list shows.
    await expect(page.getByRole("complementary", { name: "Projects" })).toBeVisible();
    await expect(
      page.getByRole("complementary", { name: "Projects" }).getByRole("link", { name: "default" }),
    ).toBeVisible();
  });
});
