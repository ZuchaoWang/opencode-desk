import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import {
  type DeskEnv,
  deskEnv,
  mp3Bytes,
  mp4Bytes,
  portraitWebmBytes,
  wavBytes,
  webmBytes,
} from "./fixtures";
import {
  CONSOLE_RESOURCE,
  composer,
  control,
  expect,
  fileRow,
  fixtureBytes,
  login,
  openConversation,
  openFile,
  pagerPosition,
  pagerReachable,
  renameViaApi,
  test,
  uploadViaApi,
} from "./helpers";

test.describe("the file preview", () => {
  // A mutation of the shared report.pdf registers its undo here. The
  // afterEach runs it even when the test failed midway, so one spec's
  // failure cannot cascade into the next through a mutated fixture.
  let undo: ((page: Page) => Promise<void>) | null = null;

  test.afterEach(async ({ page }) => {
    const restore = undo;
    undo = null;
    if (restore !== null) await restore(page);
  });

  test.beforeEach(async ({ page }) => {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    const env = await deskEnv();
    await login(page, env);
    await openConversation(page, env, env.projects.statistics, env.conversations.survey.id);
  });

  test("a text file renders as text", async ({ page }) => {
    const env = await deskEnv();
    await openFile(page, env.files.text);
    await expect(page.getByText("Week 1: collected 42 records.")).toBeVisible();
  });

  // The hostile file's remote image is allowed by the sanitizer but blocked
  // by the preview's sandbox CSP ("Loading the image …"); this one test
  // provokes that console line on purpose, so the allowance lives only here.
  test.describe("the hostile markdown file", () => {
    test.use({ allowedConsole: [CONSOLE_RESOURCE, "Loading the image"] });

    test("a markdown file renders formatted and inert", async ({ page }) => {
      const env = await deskEnv();
      // Track cross-origin loads while the hostile file previews. Responses are
      // counted, not requests: the sandbox CSP stops a blocked image before any
      // network traffic, but the browser still emits the request event for it.
      const remoteResponses: string[] = [];
      page.on("response", (response) => {
        if (response.url().includes("example.invalid")) remoteResponses.push(response.url());
      });
      await openFile(page, env.files.markdown);
      const preview = page.locator('[class*="previewMarkdown"]');
      await expect(preview.getByRole("heading", { name: "Field notes" })).toBeVisible();
      await expect(preview.locator("strong", { hasText: "bold" })).toBeVisible();
      // The hostile content never became live markup: no scripts, no frames,
      // no event handlers, no javascript:/data: links.
      await expect(preview.locator("script")).toHaveCount(0);
      await expect(preview.locator("iframe")).toHaveCount(0);
      await expect(preview.locator("[onclick], [onerror], [onload]")).toHaveCount(0);
      await expect(preview.locator('a[href^="javascript:"]')).toHaveCount(0);
      await expect(preview.locator('a[href^="data:"]')).toHaveCount(0);
      // The sanitizer allows http(s) image markup, and the preview's sandbox
      // CSP ("img-src 'self' data: blob:") blocks every remote load, so nothing
      // outside the app is ever fetched.
      await expect(preview.locator('img[src*="example.invalid"]')).toHaveCount(1);
      expect(remoteResponses).toEqual([]);
    });
  });

  test("a csv renders as a table that scrolls inside its panel", async ({ page }) => {
    const env = await deskEnv();
    await openFile(page, env.files.csv);
    const table = page.locator("table");
    await expect(table.getByText("subj-01").first()).toBeVisible();
    const body = page.locator('[class*="previewBody"]');
    await expect(body).toBeVisible();
    const scroll = await body.evaluate((element) => ({
      wide: element.scrollWidth > element.clientWidth,
      overflowX: getComputedStyle(element).overflowX,
    }));
    // The panel is ~320 px; twelve columns are wider, so the table scrolls there.
    expect(scroll.overflowX).toBe("auto");
    expect(scroll.wide).toBe(true);
    await body.evaluate((element) => element.scrollTo({ left: 400 }));
    await expect
      .poll(() => body.evaluate((element) => element.scrollLeft), { timeout: 3_000 })
      .toBeGreaterThan(0);
  });

  test("a csv can be viewed as plain text and back as a table", async ({ page }) => {
    const env = await deskEnv();
    await openFile(page, env.files.csv);
    const toggle = page.getByRole("button", { name: "View as text" });
    await expect(page.locator("table")).toBeVisible();
    await toggle.click();
    await expect(page.locator("table")).toHaveCount(0);
    const body = page.locator('[class*="previewBody"]');
    await expect(body.locator("pre")).toContainText("site,visit,subject");
    await page.getByRole("button", { name: "View as table" }).click();
    await expect(page.locator("table")).toBeVisible();
    await expect(body.locator("pre")).toHaveCount(0);
  });

  test("a multi-page pdf renders and its page navigation works", async ({ page }) => {
    const env = await deskEnv();
    await openFile(page, env.files.pdf);
    await expect(page.getByRole("img", { name: env.files.pdf, exact: true })).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByText("Page 1 of 3")).toBeVisible();
    await page.getByRole("button", { name: "Next page" }).click();
    await expect(page.getByText("Page 2 of 3")).toBeVisible();
    await page.getByRole("button", { name: "Next page" }).click();
    await expect(page.getByText("Page 3 of 3")).toBeVisible();
    await expect(page.getByRole("button", { name: "Next page" })).toBeDisabled();
    await page.getByRole("button", { name: "Previous page" }).click();
    await expect(page.getByText("Page 2 of 3")).toBeVisible();
  });

  test("the PDF page buttons stay in view while a tall page scrolls", async ({ page }) => {
    const env = await deskEnv();
    // A wide panel makes the page taller than the preview's body, so the page
    // has to scroll inside it; this test also uses the panel's wider maximum.
    await page.evaluate(() => localStorage.setItem("desk.panel", JSON.stringify({ width: 800 })));
    await page.reload();
    await expect(page.getByText("Connected").first()).toBeVisible();
    await expect(fileRow(page, env.files.pdf)).toBeVisible();
    await openFile(page, env.files.pdf);
    const body = page.locator('[class*="previewBody"]');
    const next = page.getByRole("button", { name: "Next page" });
    // The page must be taller than the preview body, or there is nothing to
    // scroll and the rule holds trivially.
    const canvas = page.locator('[class*="previewCanvas"]');
    await expect(canvas).toBeVisible({ timeout: 20_000 });
    // pdf.js sizes the canvas when it renders the page; the empty element is
    // visible before that at its default 300×150.
    await expect
      .poll(
        async () => {
          const [canvasBox, bodyBox] = await Promise.all([
            canvas.boundingBox(),
            body.boundingBox(),
          ]);
          if (canvasBox === null || bodyBox === null) return -1;
          return canvasBox.height - bodyBox.height;
        },
        { timeout: 20_000 },
      )
      .toBeGreaterThan(0);
    const visible = async (): Promise<boolean> => {
      const [b, n] = await Promise.all([body.boundingBox(), next.boundingBox()]);
      if (b === null || n === null) throw new Error("a region had no box");
      return n.y >= b.y - 1 && n.y + n.height <= b.y + b.height + 1;
    };
    expect(await visible()).toBe(true);
    await body.evaluate((el) => {
      el.scrollTop = el.scrollHeight / 2;
    });
    expect(await visible()).toBe(true);
    await next.click();
    await expect(page.getByText("Page 2 of 3")).toBeVisible();
  });

  // Phones in landscape, with and without the desktop layout (from 768 px
  // wide), a short laptop window, and the heights around 560 px, where the
  // browser and the preview start to share the panel.
  test("at window sizes from a phone in landscape to a laptop the PDF page buttons can be pressed without scrolling the panel", async ({
    page,
  }) => {
    const env = await deskEnv();
    await openFile(page, env.files.pdf);
    await expect(page.getByText("Page 1 of 3")).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('[class*="previewCanvas"]')).toBeVisible({ timeout: 20_000 });
    const sizes: Array<[number, number]> = [
      [568, 320],
      [667, 375],
      [740, 360],
      [812, 375],
      [926, 428],
      [1024, 540],
      [1280, 560],
      [1280, 600],
      [1366, 650],
      [1280, 800],
      // And back: a window that shrinks from the desktop layout takes the other.
      [1024, 540],
    ];
    for (const [width, height] of sizes) {
      await page.setViewportSize({ width, height });
      const preview = page.locator('[class*="previewBody"]');
      await preview.evaluate((element) => {
        element.scrollTop = 0;
      });
      // The preview keeps a scroll area at every size, and the buttons sit in
      // it: whole in view, above the bottom navigation, hit at their centre,
      // with the panel's body not needing to scroll.
      const opened = await pagerPosition(page);
      const label = `${width}×${height}: ${JSON.stringify(opened)}`;
      expect(opened.previewVisible, label).toBeGreaterThanOrEqual(70);
      expect(pagerReachable(opened), label).toBe(true);
      await preview.evaluate((element) => {
        element.scrollTop = element.scrollHeight;
      });
      const scrolled = await pagerPosition(page);
      expect(
        pagerReachable(scrolled),
        `${width}×${height}, preview scrolled: ${JSON.stringify(scrolled)}`,
      ).toBe(true);
    }

    await page.getByRole("button", { name: "Next page" }).click();
    await expect(page.getByText("Page 2 of 3")).toBeVisible();
  });

  // The two layouts meet at whole pixels: one pixel under a bound the preview
  // keeps its natural height in the panel, at the bound on a PC it fills the
  // panel; on a phone the bottom navigation shows under 768 px wide.
  test("the two layouts meet at 768 px wide and at 560 px high", async ({ page }) => {
    const env = await deskEnv();
    await openFile(page, env.files.text);
    await expect(page.getByText("Week 1: collected 42 records.")).toBeVisible();
    const box = page.locator('[class*="previewBox"]');
    const body = page.locator("#side-panel-body");
    const tree = page.locator('[class*="treeScroll"]');
    const back = page.getByRole("button", { name: "Back to files" });
    const nav = page.getByRole("navigation", { name: "Conversation views" });
    const sizes: Array<[number, number, "desktop" | "replace"]> = [
      [1280, 559, "replace"],
      [1280, 560, "desktop"],
      [767, 800, "replace"],
      [768, 800, "desktop"],
    ];
    for (const [width, height, layout] of sizes) {
      await page.setViewportSize({ width, height });
      const label = `${width}×${height} takes the ${layout} layout`;
      await expect(back, label).toBeVisible();
      await expect(page.getByRole("button", { name: "Back to files" }), label).toHaveCount(1);
      await expect(tree, label).toBeHidden();
      const backLabel = back.locator('[class*="previewBackLabel"]');
      if (layout === "desktop") {
        await expect(backLabel, label).toBeVisible();
        await expect(backLabel, label).toHaveText("Back to files");
      } else {
        await expect(backLabel, label).toBeHidden();
        const backBox = await back.boundingBox();
        if (backBox === null) throw new Error(`${label}: the back button had no box`);
        expect(Math.round(backBox.width), label).toBe(28);
        expect(Math.round(backBox.height), label).toBe(28);
      }
      if (width < 768) {
        await expect(nav, label).toBeVisible();
      } else {
        await expect(nav, label).toBeHidden();
      }
      const [b, p] = await Promise.all([box.boundingBox(), body.boundingBox()]);
      if (b === null || p === null) throw new Error("a region had no box");
      const measured = JSON.stringify({
        box: b.height,
        body: p.height,
        gap: p.y + p.height - (b.y + b.height),
      });
      if (layout === "desktop") {
        // The preview fills the panel's body, less its 16 px padding at each end.
        expect(b.height, label).toBeGreaterThanOrEqual(p.height - 34);
        expect(
          Math.abs(p.y + p.height - (b.y + b.height) - 16),
          `${label} ${measured}`,
        ).toBeLessThanOrEqual(1);
      } else {
        // The replace layout keeps the short text's natural height.
        expect(b.height, `${label} ${measured}`).toBeLessThan(p.height * 0.7);
      }
    }
  });

  test("a file open on a PC takes the whole Files panel and Back returns to the list", async ({
    page,
  }) => {
    const env = await deskEnv();
    await openFile(page, env.files.text);
    await expect(page.getByText("Week 1: collected 42 records.")).toBeVisible();

    const tree = page.locator('[class*="treeScroll"]');
    const folderTitle = page.locator('[class*="treeSection"] [class*="folderTitle"]');
    const region = page.locator('[class*="previewSection"]');
    const box = page.locator('[class*="previewBox"]');
    const panel = page.locator("#side-panel-body");
    const back = page.getByRole("button", { name: "Back to files" });
    await expect(back).toBeVisible();
    await expect(tree).toBeHidden();
    await expect(folderTitle).toBeHidden();

    const [r, b, p] = await Promise.all([
      region.boundingBox(),
      box.boundingBox(),
      panel.boundingBox(),
    ]);
    if (r === null || b === null || p === null) throw new Error("a region had no box");
    const sizes = JSON.stringify({ region: r.height, box: b.height, panel: p.height });
    // The preview fills the panel's body, less its 16 px padding at each end.
    expect(b.height, sizes).toBeGreaterThanOrEqual(p.height - 34);
    expect(Math.abs(r.y - (p.y + 16)), sizes).toBeLessThanOrEqual(1);
    expect(Math.abs(r.y + r.height - (p.y + p.height - 16)), sizes).toBeLessThanOrEqual(1);
    // The panel's body does not scroll; the preview body owns its own scroll.
    expect(await panel.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);

    // Back returns to the browser, which takes the whole panel again.
    await back.click();
    await expect(page).toHaveURL(new RegExp(`chats/${env.conversations.survey.id}/files$`));
    await expect(page.locator('[class*="previewBox"]')).toHaveCount(0);
    await expect(fileRow(page, env.files.text)).toBeVisible();
    const treeBox = await tree.boundingBox();
    if (treeBox === null) throw new Error("the tree had no box");
    expect(treeBox.y).toBeGreaterThanOrEqual(p.y + 15);
    expect(treeBox.y + treeBox.height).toBeLessThanOrEqual(p.y + p.height - 15);
  });

  test("opening a preview moves the keyboard to Back to files unless the composer has it", async ({
    page,
  }) => {
    const env = await deskEnv();
    await openFile(page, env.files.text);
    await expect(page.getByText("Week 1: collected 42 records.")).toBeVisible();
    const back = page.getByRole("button", { name: "Back to files" });
    await expect(back).toBeFocused();
    await back.click();
    await expect(fileRow(page, env.files.text)).toBeVisible();

    // Opening the same preview from the address while the composer has the
    // keyboard leaves the focus in the composer.
    await composer(page).focus();
    await expect(composer(page)).toBeFocused();
    await page.evaluate(
      (hash) => {
        window.location.hash = hash;
      },
      `#/projects/${encodeURIComponent(env.projects.statistics)}/chats/${env.conversations.survey.id}/files/${encodeURIComponent(env.files.text)}`,
    );
    await expect(page.getByText("Week 1: collected 42 records.")).toBeVisible();
    await expect(composer(page)).toBeFocused();
  });

  test.describe("the state line above a full-panel preview", () => {
    test.use({ allowedConsole: [CONSOLE_RESOURCE] });

    test("a download failure that arrives while a file is open stays visible above the preview", async ({
      page,
    }) => {
      const env = await deskEnv();
      const rawDownload = (url: URL) =>
        url.pathname.endsWith("/files/raw") && url.searchParams.get("download") === "1";
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      await page.route(rawDownload, async (route) => {
        await held;
        await route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ error: "internal", message: "the disk is offline" }),
        });
      });

      // Start a download from the list, then open a file while it runs.
      await fileRow(page, env.files.pdf).getByRole("button", { name: "Actions" }).click();
      await page.getByRole("menuitem", { name: "Download" }).click();
      await expect(page.getByText("Downloading…", { exact: true })).toBeVisible();
      await openFile(page, env.files.text);
      await expect(page.getByText("Week 1: collected 42 records.")).toBeVisible();

      const running = page.locator('[class*="treeSection"] [role="status"]');
      await expect(running).toBeVisible();
      const [runningBox, previewBox] = await Promise.all([
        running.boundingBox(),
        page.locator('[class*="previewBox"]').boundingBox(),
      ]);
      if (runningBox === null || previewBox === null)
        throw new Error("a line or preview had no box");
      expect(runningBox.y + runningBox.height).toBeLessThanOrEqual(previewBox.y + 1);

      release();
      const failed = page.locator('[class*="treeSection"] [role="alert"]');
      await expect(failed).toHaveText("Could not download. Try again.");
      await expect(failed).toBeVisible();
      const [failedBox, previewAfter] = await Promise.all([
        failed.boundingBox(),
        page.locator('[class*="previewBox"]').boundingBox(),
      ]);
      if (failedBox === null || previewAfter === null)
        throw new Error("a line or preview had no box");
      expect(failedBox.y + failedBox.height).toBeLessThanOrEqual(previewAfter.y + 1);
      await page.unroute(rawDownload);
    });
  });

  // The replace layout is one rule for every kind of preview. In a short window
  // that keeps the desktop layout, a Markdown page, a wide table, a text file
  // and an image each leave the panel still and Back in reach. The
  // Markdown fixture carries the remote image that the sandbox blocks ("Loading
  // the image …"), once at each window size, so the allowance lives here.
  test.describe("the replace layout for every kind of preview", () => {
    test.use({ allowedConsole: ["Loading the image"] });

    test("every kind of preview keeps the panel still and Back in reach", async ({ page }) => {
      const env = await deskEnv();
      // Whether a preview is open: in the replace layout the tree is hidden
      // behind it, at every window size, until Back is pressed.
      let opened = false;
      const sizes: Array<[number, number]> = [
        [1280, 540],
        [812, 375],
      ];
      for (const [width, height] of sizes) {
        await page.setViewportSize({ width, height });
        for (const name of [env.files.markdown, env.files.csv, env.files.text, env.files.image]) {
          if (opened) await page.getByRole("button", { name: "Back to files" }).click();
          await openFile(page, name);
          opened = true;
          await expect(page.locator('[class*="previewBody"] [class*="loader"]')).toHaveCount(0);
          await expect(page.locator('[class*="previewBody"] > *').first()).toBeVisible();
          const measured = await page.evaluate(() => {
            const panel = document.getElementById("side-panel-body");
            const back = document.querySelector<HTMLButtonElement>('[class*="previewBack"]');
            const box = back?.getBoundingClientRect();
            // The element at the button's centre: the button itself when
            // nothing covers it.
            const centre = box
              ? document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
              : null;
            return {
              outerScroll: panel ? panel.scrollHeight - panel.clientHeight : -1,
              previewHeight: document.querySelector('[class*="previewBody"]')?.clientHeight ?? -1,
              hit: (back?.contains(centre) ?? false) && box !== undefined,
              inView: box !== undefined && box.top >= 0 && box.bottom <= window.innerHeight + 0.5,
            };
          });
          const label = `${width}×${height} ${name}: ${JSON.stringify(measured)}`;
          expect(measured.outerScroll, label).toBeLessThanOrEqual(1);
          expect(measured.previewHeight, label).toBeGreaterThan(0);
          expect(measured.hit, label).toBe(true);
          expect(measured.inView, label).toBe(true);
        }
      }
    });
  });

  test("images render: an svg and a raster png", async ({ page }) => {
    const env = await deskEnv();
    await openFile(page, env.files.svg);
    await expect(page.locator('[class*="previewImage"]')).toBeVisible();
    await page.getByRole("button", { name: "Back to files" }).click();
    await expect(fileRow(page, env.files.image)).toBeVisible();
    await openFile(page, env.files.image);
    const image = page.locator('[class*="previewImage"]');
    await expect(image).toHaveCount(1);
    await expect
      .poll(
        async () =>
          (
            await image.evaluate((element: Element) => ({
              width: (element as HTMLImageElement).naturalWidth,
              complete: (element as HTMLImageElement).complete,
            }))
          )?.width,
      )
      .toBe(96);
  });

  test("the preview offers neither Copy path nor Download", async ({ page }) => {
    const env = await deskEnv();
    await openFile(page, env.files.pdf);
    await expect(page.getByText("Page 1 of 3")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole("button", { name: "Copy path" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Download", exact: true })).toHaveCount(0);

    // The same when the preview stands alone.
    await page.setViewportSize({ width: 812, height: 375 });
    await expect(page.getByRole("button", { name: "Back to files" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Copy path" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Download", exact: true })).toHaveCount(0);
  });

  test("renaming a file from the list and opening it shows the new name", async ({ page }) => {
    const env = await deskEnv();
    await openFile(page, env.files.pdf);
    await expect(page.getByRole("img", { name: env.files.pdf, exact: true })).toBeVisible({
      timeout: 20_000,
    });
    await expect(page).toHaveURL(/files\/report\.pdf$/);
    await page.getByRole("button", { name: "Back to files" }).click();
    await expect(fileRow(page, env.files.pdf)).toBeVisible();

    const row = fileRow(page, env.files.pdf);
    await row.getByRole("button", { name: "Actions" }).click();
    await page.getByRole("menuitem", { name: "Rename" }).click();
    const dialog = page.getByRole("dialog");
    // If anything below fails, the afterEach renames the fixture back.
    undo = (page) =>
      renameViaApi(env, page, env.projects.statistics, "final-report.pdf", env.files.pdf);
    await dialog.getByLabel("New name").fill("final-report.pdf");
    await dialog.getByRole("button", { name: "Rename" }).click();
    await expect(page).toHaveURL(/files$/);
    await expect(fileRow(page, "final-report.pdf")).toBeVisible();
    await expect(fileRow(page, env.files.pdf)).toHaveCount(0);

    // The preview opened from the list names the file under its new path.
    await openFile(page, "final-report.pdf");
    await expect(page).toHaveURL(
      new RegExp(`chats/${env.conversations.survey.id}/files/final-report\\.pdf$`),
    );
    await expect(page.getByRole("img", { name: "final-report.pdf", exact: true })).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByRole("img", { name: env.files.pdf, exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "Back to files" }).click();

    // Other specs read this fixture file by name, so the rename is undone.
    const renamed = fileRow(page, "final-report.pdf");
    await renamed.getByRole("button", { name: "Actions" }).click();
    await page.getByRole("menuitem", { name: "Rename" }).click();
    const restore = page.getByRole("dialog");
    await restore.getByLabel("New name").fill(env.files.pdf);
    await restore.getByRole("button", { name: "Rename" }).click();
    await expect(fileRow(page, env.files.pdf)).toBeVisible();
    undo = null;
  });

  test("deleting a file from the list removes its row and leaves the browser open", async ({
    page,
  }) => {
    const env = await deskEnv();
    // Saved before the deletion so the afterEach can restore the shared
    // fixture even when this test fails midway.
    const bytes = await fixtureBytes(env, env.projects.statistics, env.files.pdf);
    undo = (page) => uploadViaApi(env, page, env.projects.statistics, env.files.pdf, bytes);
    await openFile(page, env.files.pdf);
    await expect(page.getByRole("img", { name: env.files.pdf, exact: true })).toBeVisible({
      timeout: 20_000,
    });
    await expect(page).toHaveURL(/files\/report\.pdf$/);
    await page.getByRole("button", { name: "Back to files" }).click();
    await expect(fileRow(page, env.files.pdf)).toBeVisible();

    const row = fileRow(page, env.files.pdf);
    await row.getByRole("button", { name: "Actions" }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();

    // Back on the plain files route, the row is gone, and no stale bytes.
    await expect(page).toHaveURL(new RegExp(`chats/${env.conversations.survey.id}/files$`));
    await expect(fileRow(page, env.files.pdf)).toHaveCount(0);
    await expect(page.getByRole("img", { name: env.files.pdf, exact: true })).toHaveCount(0);
  });

  test("an upload in flight that replaces the open file refreshes its preview", async ({
    page,
  }) => {
    const env = await deskEnv();
    // The replacement overwrites a shared fixture: the afterEach restores the
    // seeded bytes even when this test fails midway.
    const bytes = await fixtureBytes(env, env.projects.statistics, env.files.text);
    undo = (page) => uploadViaApi(env, page, env.projects.statistics, env.files.text, bytes);

    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const uploadMatcher = (url: URL) => url.pathname.endsWith("/files/upload");
    await page.route(uploadMatcher, async (route) => {
      await held;
      await route.continue();
    });

    // The user picks a replacement through the Upload button, then opens the
    // file under the same name while the upload is still running.
    const chooserPromise = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Upload", exact: true }).click();
    const chooser = await chooserPromise;
    await chooser.setFiles([
      {
        name: env.files.text,
        mimeType: "text/plain",
        buffer: Buffer.from("Replacement contents written through the upload form.\n"),
      },
    ]);
    await expect(page.getByText("Uploading…", { exact: true })).toBeVisible();
    await openFile(page, env.files.text);
    await expect(page.getByText("Week 1: collected 42 records.")).toBeVisible();
    await expect(page).toHaveURL(/files\/readme\.txt$/);

    release();
    // The preview shows the replacement without being reopened: the new text
    // is there, the old text is gone, and the URL never left the preview
    // route — Back was not used.
    await expect(
      page.getByText("Replacement contents written through the upload form."),
    ).toBeVisible();
    await expect(page.getByText("Week 1: collected 42 records.")).toHaveCount(0);
    await expect(page).toHaveURL(/files\/readme\.txt$/);
    await page.unroute(uploadMatcher);
  });

  test("an upload of another file in flight leaves the preview of the open file alone", async ({
    page,
  }) => {
    const env = await deskEnv();
    // Every request for the open file's raw bytes is counted, the initial
    // load included.
    const rawBytesUrl = `${env.baseUrl}api/projects/${encodeURIComponent(
      env.projects.statistics,
    )}/files/raw?path=${encodeURIComponent(env.files.text)}`;
    let rawRequests = 0;
    page.on("request", (request) => {
      if (request.url() === rawBytesUrl) rawRequests += 1;
    });

    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const uploadMatcher = (url: URL) => url.pathname.endsWith("/files/upload");
    await page.route(uploadMatcher, async (route) => {
      await held;
      await route.continue();
    });

    // An upload of a different file is in flight when the preview opens.
    const chooserPromise = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Upload", exact: true }).click();
    const chooser = await chooserPromise;
    await chooser.setFiles([
      { name: "unrelated.txt", mimeType: "text/plain", buffer: Buffer.from("A different file.\n") },
    ]);
    await expect(page.getByText("Uploading…", { exact: true })).toBeVisible();
    await openFile(page, env.files.text);
    await expect(page.getByText("Week 1: collected 42 records.")).toBeVisible();
    const before = rawRequests;
    expect(before).toBeGreaterThanOrEqual(1);

    release();
    // The listing refetches and gains the row; then any straggler raw request
    // has a second to show up before the count is compared.
    await expect(fileRow(page, "unrelated.txt")).toHaveCount(1);
    await page.waitForTimeout(1_000);
    expect(rawRequests).toBe(before);
    await expect(page.getByText("Week 1: collected 42 records.")).toBeVisible();
    await expect(page).toHaveURL(/files\/readme\.txt$/);
    await page.unroute(uploadMatcher);
  });
});

test.describe("media previews", () => {
  const project = "Media previews";

  test.beforeEach(async ({ page }) => {
    const env = await deskEnv();
    const created = await page.request.post(`${env.baseUrl}api/projects`, {
      headers: { authorization: `Bearer ${env.tokens.demo}` },
      data: { name: project },
    });
    if (!created.ok() && created.status() !== 409) {
      throw new Error(`creating the project failed: ${created.status()}`);
    }
    const dir = env.dirOf("demo", project);
    await writeFile(join(dir, "clip.webm"), webmBytes);
    await writeFile(join(dir, "portrait.webm"), portraitWebmBytes);
    await writeFile(join(dir, "tone.wav"), wavBytes);
    await writeFile(join(dir, "broken.webm"), "not a video");
    await writeFile(join(dir, "clip.mp4"), mp4Bytes);
    await writeFile(join(dir, "tone.mp3"), mp3Bytes);
    // A conversation keeps the open file in its URL across viewport changes.
    // New Chat would switch to Chat as soon as the bottom navigation appears.
    const id = "ses_media001";
    if ((await control(env.mocks.demo, "session", { id })) === null) {
      await control(env.mocks.demo, "seed", { id, directory: dir, title: "Media previews" });
    }
    await login(page, env);
    await openConversation(page, env, project, id);
  });

  for (const [title, name, videoWidth, videoHeight] of [
    ["WebM loads in the preview and fits on a phone", "clip.webm", 160, 90],
    ["a tall WebM fits inside the preview without scrolling", "portrait.webm", 90, 160],
  ] as const) {
    test(title, async ({ page }) => {
      await openFile(page, name);
      const body = page.locator('[class*="previewBody"]');
      const video = body.locator("video[controls]");
      await expect(video).toHaveAttribute("src", /^blob:/);
      await expect(body.locator('[class*="loader"]')).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Back to files" })).toBeVisible();
      await expect(fileRow(page, name)).toBeHidden();
      await expect
        .poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState))
        .toBeGreaterThanOrEqual(2);
      expect(await video.evaluate((v: HTMLVideoElement) => v.duration)).toBeGreaterThan(0);

      let backToList = false;
      for (const [width, height] of [
        [1280, 800],
        [1280, 560],
        [812, 375],
        [568, 320],
        [390, 844],
      ] as const) {
        await page.setViewportSize({ width, height });
        if (backToList) await openFile(page, name);
        await expect(fileRow(page, name)).toBeHidden();
        await expect(video).toBeVisible();
        await expect(video).toHaveJSProperty("videoWidth", videoWidth);
        await expect(video).toHaveJSProperty("videoHeight", videoHeight);
        const fits = await video.evaluate((v) => {
          const body = v.parentElement;
          const panel = document.getElementById("side-panel-body");
          if (!body || !panel) return false;
          const box = v.getBoundingClientRect();
          const bounds = panel.getBoundingClientRect();
          return (
            box.left >= bounds.left &&
            box.right <= bounds.right &&
            box.top >= bounds.top &&
            box.bottom <= bounds.bottom &&
            body.scrollWidth <= body.clientWidth &&
            body.scrollHeight <= body.clientHeight
          );
        });
        expect(fits, `${width}×${height}`).toBe(true);
        backToList = width < 768 || height < 560;
        if (backToList) {
          await expect(fileRow(page, name)).toBeHidden();
          await page.getByRole("button", { name: "Back to files" }).click();
          await expect(fileRow(page, name)).toBeVisible();
        }
      }
    });
  }

  test("the player seeks, changes volume and goes fullscreen", async ({ page }) => {
    await openFile(page, "clip.webm");
    const body = page.locator('[class*="previewBody"]');
    const video = body.locator("video[controls]");
    await expect(video).toHaveAttribute("src", /^blob:/);
    await expect
      .poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState))
      .toBeGreaterThanOrEqual(2);

    // The whole file is in memory, so the player can seek to any part of it.
    const seek = await video.evaluate(async (v: HTMLVideoElement) => {
      const end = v.seekable.length > 0 ? v.seekable.end(v.seekable.length - 1) : 0;
      const target = end / 2;
      const seeked = new Promise<void>((resolve, reject) => {
        v.addEventListener("seeked", () => resolve(), { once: true });
        v.addEventListener("error", () => reject(new Error("the seek failed")), { once: true });
      });
      v.currentTime = target;
      await seeked;
      return { end, target, currentTime: v.currentTime };
    });
    expect(seek.end).toBeGreaterThan(1);
    expect(seek.currentTime).toBeCloseTo(seek.target, 1);

    const volume = await video.evaluate((v: HTMLVideoElement) => {
      v.volume = 0.25;
      v.muted = true;
      return { volume: v.volume, muted: v.muted };
    });
    expect(volume).toEqual({ volume: 0.25, muted: true });

    // Fullscreen needs a user gesture; a click on the player is one.
    await video.click();
    const entered = await video.evaluate(async (v: HTMLVideoElement) => {
      await v.requestFullscreen();
      const isFullscreen = document.fullscreenElement === v;
      await document.exitFullscreen();
      return isFullscreen;
    });
    expect(entered).toBe(true);
  });

  test("WAV loads in the audio player", async ({ page }) => {
    await openFile(page, "tone.wav");
    const audio = page.locator('[class*="previewBody"] audio[controls]');
    await expect(audio).toHaveAttribute("src", /^blob:/);
    await expect.poll(() => audio.evaluate((a: HTMLAudioElement) => a.duration)).toBeGreaterThan(0);
  });

  test("a file the browser cannot decode leaves a message instead of a player", async ({
    page,
  }) => {
    await openFile(page, "broken.webm");
    await expect(
      page.getByText("This browser cannot play this file", { exact: true }),
    ).toBeVisible();
    await expect(page.locator("video, audio")).toHaveCount(0);
  });

  for (const [name, tag] of [
    ["clip.mp4", "video"],
    ["tone.mp3", "audio"],
  ] as const) {
    test(`${name} plays in the ${tag} preview`, async ({ page }) => {
      await openFile(page, name);
      const player = page.locator(`[class*="previewBody"] ${tag}[controls]`);
      await expect(player).toHaveAttribute("src", /^blob:/);
      // Read paused as soon as play starts: the MP3 lasts less than a second.
      const started = await player.evaluate(async (media: HTMLMediaElement) => {
        await media.play();
        return { paused: media.paused, readyState: media.readyState, duration: media.duration };
      });
      expect(started.paused).toBe(false);
      expect(started.readyState).toBeGreaterThanOrEqual(2);
      expect(started.duration).toBeGreaterThan(0);
      await expect
        .poll(() => player.evaluate((media: HTMLMediaElement) => media.currentTime))
        .toBeGreaterThan(0.05);
      if (tag === "video") {
        await expect(player).toHaveJSProperty("videoWidth", 320);
        await expect(player).toHaveJSProperty("videoHeight", 180);
      }
    });
  }

  test("a paused video survives unrelated writes and reloads on replacement", async ({ page }) => {
    const env = await deskEnv();
    const directory = env.dirOf("demo", project);
    const name = "clip.webm";
    let requests = 0;
    page.on("request", (request) => {
      if (request.url().endsWith(`/files/raw?path=${name}`)) requests++;
    });
    await openFile(page, name);
    const video = page.locator('[class*="previewBody"] video');
    await expect(video).toHaveJSProperty("videoWidth", 160);
    const original = await video.evaluateHandle((v: HTMLVideoElement) => {
      v.pause();
      v.currentTime = 0.5;
      return v;
    });
    await expect(video).toHaveJSProperty("seeking", false);
    const before = requests;
    expect(before).toBeGreaterThan(0);
    // The new row proves the browser has received the event.
    const other = "notes.txt";
    await writeFile(join(directory, other), "New notes");
    await control(env.mocks.demo, "touchFile", { directory, file: other, event: "add" });
    // The tree is out of sight behind the preview on a PC, but its row arrives
    // with the listing refetch the event caused.
    await expect(fileRow(page, other)).toHaveCount(1);
    expect(await video.evaluate((v, previous) => v === previous, original)).toBe(true);
    await expect(video).toHaveJSProperty("currentTime", 0.5);
    expect(requests).toBe(before);

    // A named change to this video and an event without a project-relative
    // path both refresh the player. The directory itself maps to a null path.
    for (const file of [join(directory, name), directory]) {
      const src = await video.getAttribute("src");
      await control(env.mocks.demo, "touchFile", { directory, file, event: "change" });
      await expect(video).not.toHaveAttribute("src", src ?? "");
      await expect(video).toHaveJSProperty("videoWidth", 160);
      await expect(video).toHaveJSProperty("currentTime", 0);
    }
    // Uploading a broken replacement through the list, then opening it again.
    await page.getByRole("button", { name: "Back to files" }).click();
    await expect(fileRow(page, name)).toBeVisible();
    const picking = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Upload", exact: true }).click();
    await (await picking).setFiles({ name, mimeType: "video/webm", buffer: Buffer.from("broken") });
    await openFile(page, name);
    await expect(page.getByText("This browser cannot play this file")).toBeVisible();
  });
});

// A project of this spec's own, so no fixture project's file set is touched:
// the extensionless, dotfile, unknown-extension, and binary names are written
// into its workspace directory before any page reads the listing, and nothing
// needs restoring.
test.describe("text and binary files without a known preview extension", () => {
  test("shows text for UTF-8 files and no preview for binary ones", async ({ page }) => {
    const env = await deskEnv();
    const project = "Kind checks";
    const created = await page.request.post(`${env.baseUrl}api/projects`, {
      headers: { "content-type": "application/json", authorization: `Bearer ${env.tokens.demo}` },
      data: { name: project },
    });
    if (!created.ok() && created.status() !== 409) {
      throw new Error(`creating the project failed: ${created.status()}`);
    }
    const dir = env.dirOf("demo", project);
    await writeFile(join(dir, "first.md"), "The body of the first file.\n", "utf8");
    await writeFile(join(dir, "Dockerfile"), "FROM scratch\n", "utf8");
    await writeFile(join(dir, ".gitignore"), "node_modules/\n", "utf8");
    await mkdir(join(dir, ".opencode"), { recursive: true });
    await writeFile(join(dir, ".opencode", "agent.txt"), "Project instructions");
    await writeFile(join(dir, "opencode.json"), '{"model":"demo"}');
    await writeFile(join(dir, "opencode.jsonc"), "// project settings\n{}");
    await writeFile(join(dir, "settings.cfg"), "mode=fast\n", "utf8");
    await writeFile(join(dir, "archive.zip"), Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00]));

    await login(page, env);
    // The New chat page's panel holds the file browser; the preview opens
    // under it.
    await page.goto(`${env.baseUrl}#/projects/${encodeURIComponent(project)}/new-chat`);
    await expect(page.getByText("Connected").first()).toBeVisible();
    await expect(fileRow(page, "Dockerfile")).toBeVisible();

    const box = page.locator('[class*="previewBox"]');
    const name = box.locator('[class*="previewName"]');
    const body = box.locator('[class*="previewBody"]');
    const bodyLoader = box.locator('[class*="previewBody"] [class*="loader"]');
    const back = page.getByRole("button", { name: "Back to files" });
    const closePreview = async () => {
      await back.click();
      await expect(fileRow(page, "Dockerfile")).toBeVisible();
    };

    // An extensionless text file previews as text.
    await openFile(page, "Dockerfile");
    await expect(name).toHaveText("Dockerfile");
    await expect(body.locator("pre")).toHaveText("FROM scratch");
    await expect(bodyLoader).toHaveCount(0);
    await closePreview();

    // A dotfile and an unknown text extension do the same.
    await openFile(page, ".gitignore");
    await expect(name).toHaveText(".gitignore");
    await expect(body.locator("pre")).toHaveText("node_modules/");
    await closePreview();
    await openFile(page, "settings.cfg");
    await expect(name).toHaveText("settings.cfg");
    await expect(body.locator("pre")).toHaveText("mode=fast");
    await closePreview();

    await openFile(page, "opencode.json");
    await expect(body.locator("pre")).toHaveText('{"model":"demo"}');
    await closePreview();
    await openFile(page, "opencode.jsonc");
    await expect(body.locator("pre")).toContainText("// project settings");
    await closePreview();
    await fileRow(page, ".opencode").locator('[class*="rowMain"]').click();
    await openFile(page, "agent.txt");
    await expect(body.locator("pre")).toHaveText("Project instructions");
    await closePreview();
    await expect(fileRow(page, ".git")).toHaveCount(0);

    // A known binary extension shows the sentence without a request or loader.
    await openFile(page, "archive.zip");
    await expect(name).toHaveText("archive.zip");
    await expect(page.getByText("No preview available", { exact: true })).toBeVisible();
    await expect(bodyLoader).toHaveCount(0);
    await closePreview();

    // A switch to such a file from a previewable one clears the previous
    // body in the same render that names the new path and shows the sentence.
    // On a PC the list is a Back away, so each preview is opened from it.
    await openFile(page, "first.md");
    await expect(body).toContainText("The body of the first file.");
    await closePreview();
    await openFile(page, "archive.zip");
    await expect(name).toHaveText("archive.zip");
    await expect(page.getByText("No preview available", { exact: true })).toBeVisible();
    await expect(bodyLoader).toHaveCount(0);
    await closePreview();

    // A file without a preview kind downloads like any other, from its row.
    const saved = page.waitForEvent("download");
    await fileRow(page, "archive.zip").getByRole("button", { name: "Actions" }).click();
    await page.getByRole("menuitem", { name: "Download" }).click();
    expect((await saved).suggestedFilename()).toBe("archive.zip");
  });
});

// A project and a session of this spec's own, so no fixture project's file
// set or conversation list is touched: the tree needs more rows than the
// panel can show, and one file is taller than the preview's body.
test.describe("an open file takes the Files panel on a PC", () => {
  // Seeds the shared-panel project and session, then opens the preview of
  // `open-me.txt` at the current viewport. Idempotent: the session check and
  // the identical rewrite make a second call a no-op.
  async function openSharedPreview(page: Page, env: DeskEnv): Promise<void> {
    const project = "Shared panel";
    const created = await page.request.post(`${env.baseUrl}api/projects`, {
      headers: { "content-type": "application/json", authorization: `Bearer ${env.tokens.demo}` },
      data: { name: project },
    });
    if (!created.ok() && created.status() !== 409) {
      throw new Error(`creating the project failed: ${created.status()}`);
    }
    const chatId = "ses_sharep01";
    const dir = env.dirOf("demo", project);
    const seeded = await control<{ id: string } | null>(env.mocks.demo, "session", {
      id: chatId,
    });
    if (seeded === null) {
      await control(env.mocks.demo, "seed", { id: chatId, directory: dir, title: "Shared panel" });
    }
    const names = Array.from(
      { length: 40 },
      (_, index) => `tree-file-${String(index + 1).padStart(2, "0")}.txt`,
    );
    names.push("open-me.txt", "a-very-long-report-name-that-keeps-going-and-going.txt");
    await Promise.all(
      names.map((name, index) =>
        writeFile(
          join(dir, name),
          index === names.length - 1
            ? "The long-named file whose header must keep its name truncated.\n"
            : index === names.length - 2
              ? "The file whose preview stays in view.\n"
              : "Tree filler.\n",
          "utf8",
        ),
      ),
    );
    await writeFile(
      join(dir, "long-me.txt"),
      Array.from({ length: 200 }, (_, index) => `Long preview line ${index + 1}.`).join("\n"),
      "utf8",
    );

    await login(page, env);
    await openConversation(page, env, project, chatId);
    await expect(fileRow(page, "tree-file-01.txt")).toBeVisible();

    await openFile(page, "open-me.txt");
    await expect(page.getByText("The file whose preview stays in view.")).toBeVisible();
  }

  test("with a preview open the file fills the panel and scrolls inside itself, and Back returns to the browser", async ({
    page,
  }) => {
    const env = await deskEnv();
    await openSharedPreview(page, env);

    const folderTitle = page.locator('[class*="treeSection"] [class*="folderTitle"]');
    const tree = page.locator('[class*="treeScroll"]');
    const preview = page.locator('[class*="previewBox"]');
    const previewBody = page.locator('[class*="previewBody"]');
    // The panel's body carries a stable id: `[class*="body"]` would also
    // match the transcript's own body beside the panel on desktop.
    const panel = page.locator("#side-panel-body");
    const back = page.getByRole("button", { name: "Back to files" });
    await expect(back).toBeVisible();
    await expect(folderTitle).toBeHidden();
    await expect(tree).toBeHidden();
    const [b, p] = await Promise.all([preview.boundingBox(), panel.boundingBox()]);
    if (b === null || p === null) throw new Error("a region had no box");
    const sizes = JSON.stringify({ preview: b.height, body: p.height });
    // The preview box fills the panel's body, less its 16 px padding at each end.
    expect(b.height, sizes).toBeGreaterThanOrEqual(p.height - 34);
    expect(Math.abs(b.y - (p.y + 16)), sizes).toBeLessThanOrEqual(1);
    expect(Math.abs(b.y + b.height - (p.y + p.height - 16)), sizes).toBeLessThanOrEqual(1);

    // Back to the browser, then open the long file: the preview body owns the
    // scroll while the panel's body stays still.
    await back.click();
    await expect(tree).toBeVisible();
    await expect(fileRow(page, "tree-file-01.txt")).toBeVisible();
    await openFile(page, "long-me.txt");
    await expect(page.locator('[class*="previewName"]')).toHaveText("long-me.txt");
    const scroll = await previewBody.evaluate((element) => ({
      overflowY: getComputedStyle(element).overflowY,
      scrolls: element.scrollHeight > element.clientHeight,
    }));
    expect(scroll.overflowY).toBe("auto");
    expect(scroll.scrolls).toBe(true);
    await previewBody.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect
      .poll(() => previewBody.evaluate((element) => element.scrollTop))
      .toBeGreaterThan(0);
    expect(
      await panel.evaluate((element) => element.scrollHeight - element.clientHeight),
    ).toBeLessThanOrEqual(1);

    // Back to the plain files view: the browser takes the whole view again and
    // its long list scrolls inside itself.
    await back.click();
    await expect(page.locator('[class*="previewBox"]')).toHaveCount(0);
    await expect(fileRow(page, "tree-file-01.txt")).toBeVisible();
    expect(await tree.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(
      true,
    );
    const treeBox = await tree.boundingBox();
    if (treeBox === null) throw new Error("the tree had no box");
    expect(treeBox.y).toBeGreaterThanOrEqual(p.y + 15);
    expect(treeBox.y + treeBox.height).toBeLessThanOrEqual(p.y + p.height - 15);
  });

  // 560 px is the shortest window that takes the desktop layout; 40 px lower
  // the preview takes its natural height (the test below).
  for (const height of [600, 560]) {
    test(`at a desktop viewport ${height} px high the open file fills the panel`, async ({
      page,
    }) => {
      const env = await deskEnv();
      await page.setViewportSize({ width: 1280, height });
      await openSharedPreview(page, env);

      const box = page.locator('[class*="previewBox"]');
      const panel = page.locator("#side-panel-body");
      const [b, p] = await Promise.all([box.boundingBox(), panel.boundingBox()]);
      if (b === null || p === null) throw new Error("a region had no box");
      const sizes = JSON.stringify({ box: b.height, body: p.height });
      expect(b.height, sizes).toBeGreaterThanOrEqual(p.height - 34);
      expect(Math.abs(b.y - (p.y + 16)), sizes).toBeLessThanOrEqual(1);
      expect(Math.abs(b.y + b.height - (p.y + p.height - 16)), sizes).toBeLessThanOrEqual(1);
      await expect(page.getByRole("button", { name: "Back to files" })).toBeVisible();
      await expect(page.locator('[class*="treeScroll"]')).toBeHidden();
    });
  }

  test("at the smallest desktop window the Back label shows and a long file name still truncates", async ({
    page,
  }) => {
    const env = await deskEnv();
    await page.setViewportSize({ width: 768, height: 560 });
    await openSharedPreview(page, env);

    const back = page.getByRole("button", { name: "Back to files" });
    await expect(back).toHaveCount(1);
    await expect(back.locator('[class*="previewBackLabel"]')).toBeVisible();
    await expect(back).toHaveText("Back to files");

    // Back to the list, then open the long-named file: the Back label stays
    // visible and the name shrinks with its ellipsis instead of pushing the
    // label out of the header.
    await back.click();
    const longName = "a-very-long-report-name-that-keeps-going-and-going.txt";
    await openFile(page, longName);
    const name = page.locator('[class*="previewName"]');
    await expect(name).toHaveText(longName);
    await expect(page.locator('[class*="previewBackLabel"]')).toBeVisible();
    const measured = await name.evaluate((element) => {
      const style = getComputedStyle(element);
      const header = element.closest('[class*="previewHead"]');
      const backButton = header?.querySelector<HTMLButtonElement>('[class*="previewBack"]');
      const nameBox = element.getBoundingClientRect();
      const headerBox = header?.getBoundingClientRect();
      const backBox = backButton?.getBoundingClientRect();
      return {
        scrollWidth: element.scrollWidth,
        clientWidth: element.clientWidth,
        textOverflow: style.textOverflow,
        overflow: style.overflow,
        whiteSpace: style.whiteSpace,
        nameRight: nameBox.right,
        headerRight: headerBox?.right ?? -1,
        backRight: backBox?.right ?? -1,
        backVisible: backButton != null && backButton.offsetParent !== null,
      };
    });
    expect(measured.backVisible).toBe(true);
    expect(measured.textOverflow).toBe("ellipsis");
    expect(measured.overflow).toBe("hidden");
    expect(measured.whiteSpace).toBe("nowrap");
    expect(measured.scrollWidth).toBeGreaterThan(measured.clientWidth);
    expect(measured.clientWidth).toBeGreaterThan(0);
    expect(measured.backRight).toBeLessThanOrEqual(measured.headerRight + 1);
    expect(measured.nameRight).toBeLessThanOrEqual(measured.headerRight + 1);
    await expect(back).toBeVisible();
  });

  test("on a short viewport the preview takes its natural height and Back returns to the browser", async ({
    page,
  }) => {
    const env = await deskEnv();
    await page.setViewportSize({ width: 1280, height: 540 });
    await openSharedPreview(page, env);

    const tree = page.locator('[class*="treeScroll"]');
    const panel = page.locator("#side-panel-body");
    await expect(tree).toBeHidden();
    await expect(page.getByRole("button", { name: "Back to files" })).toBeVisible();
    // The body does not scroll, and the preview box lies whole inside it at
    // the single-line file's natural height, not filling it.
    const [p, b, scroll] = await Promise.all([
      page.locator('[class*="previewBox"]').boundingBox(),
      panel.boundingBox(),
      panel.evaluate((element) => element.scrollHeight - element.clientHeight),
    ]);
    if (p === null || b === null) throw new Error("a region had no box");
    expect(scroll).toBeLessThanOrEqual(1);
    expect(p.height).toBeGreaterThan(0);
    expect(p.height).toBeLessThan(b.height * 0.7);
    expect(p.y).toBeGreaterThanOrEqual(b.y - 1);
    expect(p.y + p.height).toBeLessThanOrEqual(b.y + b.height + 1);

    await page.getByRole("button", { name: "Back to files" }).click();
    await expect(tree).toBeVisible();
    await expect(fileRow(page, "tree-file-01.txt")).toBeVisible();
  });
});
