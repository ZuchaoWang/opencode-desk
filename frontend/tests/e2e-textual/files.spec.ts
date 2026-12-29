import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { deskEnv } from "./fixtures";
import {
  CONSOLE_RESOURCE,
  expect,
  fileRow,
  fixtureBytes,
  login,
  openConversation,
  renameViaApi,
  test,
} from "./helpers";

test.describe("the file browser", () => {
  // The rename test mutates readme.txt, which other specs read by name: its
  // undo runs in the afterEach even when the test failed midway.
  let undo: ((page: Page) => Promise<void>) | null = null;

  test.afterEach(async ({ page }) => {
    const restore = undo;
    undo = null;
    if (restore !== null) await restore(page);
  });

  test.beforeEach(async ({ page }) => {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  });

  test("hides the .git repository entry", async ({ page }) => {
    const env = await deskEnv();
    await login(page, env);
    await openConversation(page, env, env.projects.statistics, env.conversations.survey.id);
    // The files view's project label; the sidebar renders the same class.
    await expect(
      page.locator('[class*="projectName"]', { hasText: "statistics" }).first(),
    ).toHaveText("statistics");
    await expect(page.getByText(".git", { exact: true })).toHaveCount(0);
    await expect(fileRow(page, "table.csv")).toBeVisible();
  });

  test("a real upload lands the file and the same file can be picked again", async ({ page }) => {
    const env = await deskEnv();
    await login(page, env);
    await openConversation(page, env, env.projects.statistics, env.conversations.survey.id);
    const input = page.locator('input[type="file"]');

    await input.setInputFiles([
      { name: "uploaded.txt", mimeType: "text/plain", buffer: Buffer.from("first copy\n") },
    ]);
    await expect(fileRow(page, "uploaded.txt")).toBeVisible();

    // Picking the same file name again overwrites in place; no error, one row.
    await input.setInputFiles([
      { name: "uploaded.txt", mimeType: "text/plain", buffer: Buffer.from("second copy\n") },
    ]);
    await expect(fileRow(page, "uploaded.txt")).toHaveCount(1);
  });

  test("a row shows the size in the unit that matches the file", async ({ page }) => {
    const env = await deskEnv();
    await login(page, env);
    await openConversation(page, env, env.projects.statistics, env.conversations.survey.id);
    // 12 KiB, as the mockup's row shows it. A label one unit too high would
    // read "12 MB", a size a user on mobile data would not download.
    await page
      .locator('input[type="file"]')
      .setInputFiles([
        { name: "twelve-kb.txt", mimeType: "text/plain", buffer: Buffer.alloc(12 * 1024, "a") },
      ]);
    await expect(fileRow(page, "twelve-kb.txt")).toContainText("12 KB");
  });

  test("the new-folder dialog takes focus, Escape creates nothing, and Create gives focus back", async ({
    page,
  }) => {
    const env = await deskEnv();
    await login(page, env);
    await openConversation(page, env, env.projects.statistics, env.conversations.survey.id);

    const trigger = page.getByRole("button", { name: "New folder" });
    const dialog = page.getByRole("dialog");
    await trigger.click();
    await expect(dialog).toBeVisible();
    // The keyboard lands in the dialog: the name input takes focus on open.
    await expect(dialog.getByLabel("Folder name")).toBeFocused();

    // Escape closes the dialog without creating anything, and focus comes
    // back to the button that opened it.
    await dialog.getByLabel("Folder name").fill("drafts");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(page.getByText("drafts", { exact: true })).toHaveCount(0);
    await expect(trigger).toBeFocused();

    // A real creation closes the dialog and gives focus back the same way.
    await trigger.click();
    await dialog.getByLabel("Folder name").fill("records");
    await dialog.getByRole("button", { name: "Create" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText("records", { exact: true })).toBeVisible();
    await expect(trigger).toBeFocused();
  });

  test("rename moves the row through its dialog", async ({ page }) => {
    const env = await deskEnv();
    await login(page, env);
    await openConversation(page, env, env.projects.statistics, env.conversations.survey.id);

    const row = fileRow(page, env.files.text);
    await row.getByRole("button", { name: "Actions" }).click();
    await page.getByRole("menuitem", { name: "Rename" }).click();
    const dialog = page.getByRole("dialog");
    // If anything below fails, the afterEach renames the fixture back.
    undo = (page) => renameViaApi(env, page, env.projects.statistics, "intro.txt", env.files.text);
    await dialog.getByLabel("New name").fill("intro.txt");
    await dialog.getByRole("button", { name: "Rename" }).click();
    await expect(fileRow(page, "intro.txt")).toBeVisible();
    await expect(fileRow(page, env.files.text)).toHaveCount(0);
    // Other specs read this fixture file by name, so the rename is undone.
    const renamed = fileRow(page, "intro.txt");
    await renamed.getByRole("button", { name: "Actions" }).click();
    await page.getByRole("menuitem", { name: "Rename" }).click();
    const restore = page.getByRole("dialog");
    await restore.getByLabel("New name").fill(env.files.text);
    await restore.getByRole("button", { name: "Rename" }).click();
    await expect(fileRow(page, env.files.text)).toBeVisible();
    undo = null;
  });

  test("the rename dialog takes focus and Escape changes nothing", async ({ page }) => {
    const env = await deskEnv();
    await login(page, env);
    await openConversation(page, env, env.projects.statistics, env.conversations.survey.id);

    const row = fileRow(page, env.files.text);
    await row.getByRole("button", { name: "Actions" }).click();
    await page.getByRole("menuitem", { name: "Rename" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    // The keyboard lands in the dialog: the name input takes focus on open.
    await expect(dialog.getByLabel("New name")).toBeFocused();

    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    // Nothing changed: the fixture kept its name.
    await expect(fileRow(page, env.files.text)).toBeVisible();
    await expect(page.getByText("intro.txt", { exact: true })).toHaveCount(0);
    // Focus came back to the row's menu trigger, so the page stays usable.
    await expect(row.getByRole("button", { name: "Actions" })).toBeFocused();
  });

  test("the row menu's Copy path gives feedback and fills the clipboard", async ({ page }) => {
    const env = await deskEnv();
    await login(page, env);
    await openConversation(page, env, env.projects.statistics, env.conversations.survey.id);

    const row = fileRow(page, env.files.csv);
    await row.getByRole("button", { name: "Actions" }).click();
    await page.getByRole("menuitem", { name: "Copy relative path" }).click();
    await expect(page.getByText("Copied.")).toBeVisible();
    const clipboard = await page.evaluate(() => navigator.clipboard.readText());
    expect(clipboard).toBe(env.files.csv);
  });

  // The download of the row's menu. The 401 of the last test is answered on
  // purpose, and the browser logs it as a failed resource.
  test.describe("the row menu's Download", () => {
    test.use({ allowedConsole: [CONSOLE_RESOURCE] });

    // The one request a download makes: the raw route, with `download=1`.
    const rawDownload = (url: URL) =>
      url.pathname.endsWith("/files/raw") && url.searchParams.get("download") === "1";

    async function pickDownload(page: Page, name: string): Promise<void> {
      await fileRow(page, name).getByRole("button", { name: "Actions" }).click();
      await page.getByRole("menuitem", { name: "Download" }).click();
    }

    // Where the state line lives when the view is not scrolled: under the
    // project's name and above the tree. The sidebar shows the project's
    // name too, so the search starts at the browser region.
    async function where(page: Page): Promise<boolean> {
      const [name, tree, line] = await Promise.all([
        page.locator('[class*="treeSection"] [class*="projectName"]').boundingBox(),
        page.locator('[class*="treeScroll"]').boundingBox(),
        page
          .locator('[class*="treeSection"] [role="status"], [class*="treeSection"] [role="alert"]')
          .boundingBox(),
      ]);
      if (name === null || tree === null || line === null) throw new Error("a line had no box");
      return line.y >= name.y + name.height && line.y + line.height <= tree.y + 1;
    }

    test("the menu offers Download to a file only, after Copy relative path and before Delete", async ({
      page,
    }) => {
      const env = await deskEnv();
      // A folder of this spec's own, made through the API before the page
      // reads the listing. A later run finds it there and the 409 is fine.
      const made = await page.request.post(
        `${env.baseUrl}api/projects/${encodeURIComponent(env.projects.statistics)}/files/mkdir`,
        {
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${env.tokens.demo}`,
          },
          data: { path: "", name: "menu-check" },
        },
      );
      if (!made.ok() && made.status() !== 409) {
        throw new Error(`creating the folder failed: ${made.status()}`);
      }
      await login(page, env);
      await openConversation(page, env, env.projects.statistics, env.conversations.survey.id);

      await fileRow(page, env.files.pdf).getByRole("button", { name: "Actions" }).click();
      await expect(page.getByRole("menuitem")).toHaveText([
        "Rename",
        "Copy relative path",
        "Download",
        "Delete",
      ]);
      // The first menu is gone before the second one is read.
      await page.keyboard.press("Escape");
      await expect(page.getByRole("menuitem", { name: "Rename" })).toBeHidden();

      await fileRow(page, "menu-check").getByRole("button", { name: "Actions" }).click();
      await expect(page.getByRole("menuitem")).toHaveText(["Upload here", "Rename", "Delete"]);
    });

    test("Download returns the original file under its name, without opening a preview", async ({
      page,
    }) => {
      const env = await deskEnv();
      await login(page, env);
      await openConversation(page, env, env.projects.statistics, env.conversations.survey.id);
      const original = await fixtureBytes(env, env.projects.statistics, env.files.pdf);
      const before = page.url();

      // The request carries the session's token, which a plain link could not.
      const session = await page.evaluate(() => localStorage.getItem("desk.session"));
      // `route` hands its predicate a URL, `waitForRequest` a Request: the
      // same matcher, rewrapped for the one that differs.
      const request = page.waitForRequest((candidate) => rawDownload(new URL(candidate.url())));
      const saved = page.waitForEvent("download");
      await pickDownload(page, env.files.pdf);
      const [sent, download] = await Promise.all([request, saved]);
      expect(sent.headers().authorization).toBe(`Bearer ${session}`);
      expect(download.suggestedFilename()).toBe(env.files.pdf);
      const file = await download.path();
      if (file === null) throw new Error("the download was not saved to disk");
      expect(await readFile(file)).toEqual(original);

      // Nothing opened: there is no preview, and the address is as it was.
      await expect(page.locator('[class*="previewBox"]')).toHaveCount(0);
      await expect(page).toHaveURL(before);
    });

    test("the browser says so while a download runs, and a failure stays until the next attempt", async ({
      page,
    }) => {
      const env = await deskEnv();
      await login(page, env);
      await openConversation(page, env, env.projects.statistics, env.conversations.survey.id);

      // 1. The answer is held: the line says that the download runs.
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      await page.route(rawDownload, async (route) => {
        await held;
        await route.continue();
      });
      const running = page.getByText("Downloading…", { exact: true });
      const saved = page.waitForEvent("download");
      await pickDownload(page, env.files.pdf);
      await expect(running).toBeVisible();
      // The wait is also where the user clicked: the row's menu trigger shows
      // a spinner while its bytes are fetched, and the line carries one too.
      const actions = fileRow(page, env.files.pdf).getByRole("button", { name: "Actions" });
      await expect(actions).toHaveAttribute("aria-busy", "true");
      expect(await where(page)).toBe(true);
      release();
      expect((await saved).suggestedFilename()).toBe(env.files.pdf);
      await expect(running).toHaveCount(0);
      await expect(actions).not.toHaveAttribute("aria-busy", "true");
      await page.unroute(rawDownload);

      // 2. The server fails and its sentence is not for a missing file: the
      //    fallback shows.
      const failWith = (status: number, message: string) =>
        page.route(rawDownload, (route) =>
          route.fulfill({
            status,
            contentType: "application/json",
            body: JSON.stringify({ error: status === 404 ? "not_found" : "internal", message }),
          }),
        );
      const failed = page.locator('[class*="treeSection"] [role="alert"]');
      await failWith(500, "the disk is offline");
      await pickDownload(page, env.files.pdf);
      await expect(failed).toHaveText("Could not download. Try again.");
      expect(await where(page)).toBe(true);
      await page.unroute(rawDownload);

      // 3. The file is gone: the server's sentence shows.
      await failWith(404, "No such file: report.pdf");
      await pickDownload(page, env.files.pdf);
      await expect(failed).toHaveText("No such file: report.pdf");
      await page.unroute(rawDownload);

      // 4. The next attempt goes well, and the sentence goes with it.
      const recovered = page.waitForEvent("download");
      await pickDownload(page, env.files.pdf);
      await recovered;
      await expect(failed).toHaveCount(0);
    });

    // Where the state line sits while the request is held or has failed: a
    // line that lies inside the panel body's box with its top edge at the
    // body's top edge is in view at every scroll position, and the list
    // cannot show through it. The line that sticks is the box that wraps
    // the line of text and covers the strip above it; without it, the line
    // of text is all there is, and `box` is null. `flowTop` is the box's
    // top edge in the panel, measured unscrolled: once the box is stuck it
    // no longer follows the scroll, so its bottom edge is measured against
    // the tree in the scroll's own coordinates through it.
    async function linePlace(
      page: Page,
      flowTop?: number,
    ): Promise<{
      inside: boolean;
      flush: boolean;
      box: {
        flowTop: number;
        belowText: number;
        treeGap: number;
        panelColour: boolean;
      } | null;
    } | null> {
      return page.evaluate((top) => {
        const body = document.getElementById("side-panel-body");
        const wrapped = document.querySelector('[class*="treeSection"] [class*="stateLine"]');
        const line =
          wrapped ??
          document.querySelector(
            '[class*="treeSection"] [role="status"], [class*="treeSection"] [role="alert"]',
          );
        if (body === null || line === null) return null;
        const panel = body.getBoundingClientRect();
        const lineBox = line.getBoundingClientRect();
        let box: {
          flowTop: number;
          belowText: number;
          treeGap: number;
          panelColour: boolean;
        } | null = null;
        if (wrapped !== null) {
          const text = wrapped.firstElementChild;
          const tree = document.querySelector('[class*="treeScroll"]');
          if (text !== null && tree !== null) {
            const textBox = text.getBoundingClientRect();
            const treeBox = tree.getBoundingClientRect();
            const slot = document.querySelector('[class*="panelSlot"]');
            const colour = getComputedStyle(wrapped).backgroundColor;
            box = {
              flowTop: top ?? lineBox.top - panel.top,
              belowText: lineBox.bottom - textBox.bottom,
              treeGap:
                top === undefined
                  ? treeBox.top - lineBox.bottom
                  : treeBox.top - panel.top + body.scrollTop - (top + lineBox.height),
              panelColour:
                slot !== null &&
                colour === getComputedStyle(slot).backgroundColor &&
                colour !== "transparent" &&
                colour !== "rgba(0, 0, 0, 0)",
            };
          }
        }
        return {
          inside:
            lineBox.top >= panel.top - 1 &&
            lineBox.left >= panel.left - 1 &&
            lineBox.right <= panel.right + 1 &&
            lineBox.bottom <= panel.bottom + 1,
          flush: Math.abs(lineBox.top - panel.top) <= 1,
          box,
        };
      }, flowTop);
    }

    // The two layouts where the panel's body scrolls the whole Files view —
    // a window narrower than 768 px, and one at least 768 px wide but under
    // 560 px high, each without a preview. With a list longer than the
    // panel, the lines that report a download must stay at the top of the
    // panel while the view scrolls under them: flush with the body's top
    // edge, with the picked row holding its place.
    async function theLinesStayInView(page: Page, width: number, height: number): Promise<void> {
      const env = await deskEnv();
      await page.setViewportSize({ width, height });

      // A list long enough to scroll the panel, written before the page
      // reads the listing, with names that sort after every row the other
      // tests leave in this project. Removed again even when the test fails
      // midway.
      const dir = env.dirOf("demo", env.projects.statistics);
      const fillers = Array.from(
        { length: 45 },
        (_, index) => `zz-scroll-${String(index + 1).padStart(2, "0")}.txt`,
      );
      await Promise.all(
        fillers.map((name) => writeFile(join(dir, name), "Scroll filler.\n", "utf8")),
      );
      try {
        await login(page, env);
        await openConversation(page, env, env.projects.statistics, env.conversations.survey.id);
        // On the phone layout the conversation opens on the chat, and the
        // Files view is a link of the bottom navigation; the desktop
        // panel already shows the files.
        const filesLink = page
          .getByRole("navigation", { name: "Conversation views" })
          .getByRole("link", { name: "Files" });
        if (await filesLink.isVisible()) await filesLink.click();
        await expect(fileRow(page, env.files.pdf)).toBeVisible();

        const running = page.getByText("Downloading…", { exact: true });
        const failed = page.locator('[class*="treeSection"] [role="alert"]');
        const failWith = (status: number, message: string) =>
          page.route(rawDownload, (route) =>
            route.fulfill({
              status,
              contentType: "application/json",
              body: JSON.stringify({ error: status === 404 ? "not_found" : "internal", message }),
            }),
          );

        // 1. Before any scrolling, the line sits where it always has: under
        //    the project's name and above the tree, for a running download
        //    and for a failure's sentence alike.
        let release = () => {};
        const first = new Promise<void>((resolve) => {
          release = resolve;
        });
        await page.route(rawDownload, async (route) => {
          await first;
          await route.continue();
        });
        const saved = page.waitForEvent("download");
        await pickDownload(page, env.files.pdf);
        await expect(running).toBeVisible();
        expect(await where(page)).toBe(true);
        release();
        expect((await saved).suggestedFilename()).toBe(env.files.pdf);
        await expect(running).toHaveCount(0);
        await page.unroute(rawDownload);
        await failWith(500, "the disk is offline");
        await pickDownload(page, env.files.pdf);
        await expect(failed).toHaveText("Could not download. Try again.");
        expect(await where(page)).toBe(true);
        await page.unroute(rawDownload);

        // In flow the box ends where the tree begins, covers the margin
        // under the text, and is opaque in the panel's colour; its top edge
        // in the panel is where the stick begins, kept for the stuck
        // measurements below.
        const flow = await linePlace(page);
        if (flow === null) throw new Error("the line had no box");
        if (flow.box !== null) {
          expect(
            flow.box.belowText,
            "the box covers the margin under the text",
          ).toBeGreaterThanOrEqual(10);
          expect(
            Math.abs(flow.box.treeGap),
            "the box ends where the tree begins",
          ).toBeLessThanOrEqual(1);
          expect(flow.box.panelColour, "the list does not show through the box").toBe(true);
        }

        // 2. Scrolled to the end, the panel scrolls the whole view, and the
        //    lines stay at its top while the list runs under them.
        await page.evaluate(() => {
          const body = document.getElementById("side-panel-body");
          if (body === null) throw new Error("the panel body is missing");
          body.scrollTop = body.scrollHeight;
        });
        const scrolls = await page.evaluate(() => {
          const body = document.getElementById("side-panel-body");
          if (body === null) throw new Error("the panel body is missing");
          return body.scrollHeight > body.clientHeight;
        });
        expect(scrolls).toBe(true);

        const last = fileRow(page, "zz-scroll-45.txt");
        await last.getByRole("button", { name: "Actions" }).click();
        const rowWas = await last.boundingBox();
        if (rowWas === null) throw new Error("the last row had no box");
        const address = page.url();
        release = () => {};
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
        await page.getByRole("menuitem", { name: "Download" }).click();
        await expect(running).toBeVisible();
        const place =
          flow.box !== null ? await linePlace(page, flow.box.flowTop) : await linePlace(page);
        if (place === null) throw new Error("the running line had no box");
        expect(place.inside, "the running line inside the panel body").toBe(true);
        expect(place.flush, "the running line flush with the body's top").toBe(true);
        if (place.box !== null) {
          expect(
            place.box.belowText,
            "the stuck box covers the margin under the text",
          ).toBeGreaterThanOrEqual(10);
          expect(
            Math.abs(place.box.treeGap),
            "the stuck box covers no row of the tree",
          ).toBeLessThanOrEqual(1);
          expect(place.box.panelColour, "the list does not show through the box").toBe(true);
        }
        const rowIs = await last.boundingBox();
        if (rowIs === null) throw new Error("the last row had no box");
        expect(Math.abs(rowIs.y - rowWas.y), "the picked row holds its place").toBeLessThanOrEqual(
          1,
        );
        await expect(page).toHaveURL(address);
        release();
        await expect(failed).toHaveText("Could not download. Try again.");
        const failedPlace =
          flow.box !== null ? await linePlace(page, flow.box.flowTop) : await linePlace(page);
        if (failedPlace === null) throw new Error("the failure line had no box");
        expect(failedPlace.inside, "the failure line inside the panel body").toBe(true);
        expect(failedPlace.flush, "the failure line flush with the body's top").toBe(true);
        if (failedPlace.box !== null) {
          expect(
            failedPlace.box.belowText,
            "the stuck box covers the margin under the text",
          ).toBeGreaterThanOrEqual(10);
          expect(
            Math.abs(failedPlace.box.treeGap),
            "the stuck box covers no row of the tree",
          ).toBeLessThanOrEqual(1);
          expect(failedPlace.box.panelColour, "the list does not show through the box").toBe(true);
        }
        await page.unroute(rawDownload);
      } finally {
        await Promise.allSettled(fillers.map((name) => rm(join(dir, name))));
      }
    }

    test("at a phone's size the lines of a download stay at the top of the panel while the list scrolls", async ({
      page,
    }) => {
      await theLinesStayInView(page, 390, 844);
    });

    test("in a short wide window the lines of a download stay at the top of the panel while the list scrolls", async ({
      page,
    }) => {
      await theLinesStayInView(page, 1280, 540);
    });

    // A tree long enough to scroll and whose first row is a top-level folder,
    // so that a scroll can cut that row with the panel's top edge. There a
    // browser's own scroll anchoring does not keep the rows: Chromium anchors
    // on the folder's chevron, whose own change still counts as a reason to
    // skip one adjustment, and Safari has no scroll anchoring at all. Made
    // before the page reads the listing and removed after, also by a test
    // that fails midway.
    interface LongTree {
      dir: string;
      folders: string[];
      files: string[];
      picked: string;
    }

    async function aTreeThatScrolls(): Promise<LongTree> {
      const env = await deskEnv();
      const dir = env.dirOf("demo", env.projects.statistics);
      const folders = ["aa-outer", "aa-outer/bb-inner"];
      const files: string[] = [];
      for (const [folder, prefix] of [
        ["aa-outer/bb-inner", "inner"],
        ["aa-outer", "outer"],
      ] as const) {
        for (let index = 1; index <= 5; index += 1) {
          files.push(join(folder, `${prefix}-${String(index).padStart(2, "0")}.txt`));
        }
      }
      for (let index = 1; index <= 45; index += 1) {
        files.push(`zz-scroll-${String(index).padStart(2, "0")}.txt`);
      }
      await Promise.all(folders.map((folder) => mkdir(join(dir, folder), { recursive: true })));
      await Promise.all(
        files.map((name) => writeFile(join(dir, name), "Scroll filler.\n", "utf8")),
      );
      return { dir, folders, files, picked: "outer-03.txt" };
    }

    async function theTreeRemoved(tree: LongTree): Promise<void> {
      await Promise.allSettled(tree.files.map((name) => rm(join(tree.dir, name))));
      await Promise.allSettled(
        [...tree.folders]
          .reverse()
          .map((folder) => rm(join(tree.dir, folder), { recursive: true, force: true })),
      );
    }

    // The Files view with both folders open, so that rows of open folders sit
    // among the rows, and the tree read after each opening.
    async function theTreeOpened(page: Page): Promise<void> {
      const env = await deskEnv();
      await login(page, env);
      await openConversation(page, env, env.projects.statistics, env.conversations.survey.id);
      // On the phone layout the conversation opens on the chat, and the Files
      // view is a link of the bottom navigation.
      const filesLink = page
        .getByRole("navigation", { name: "Conversation views" })
        .getByRole("link", { name: "Files" });
      if (await filesLink.isVisible()) await filesLink.click();
      await expect(fileRow(page, env.files.pdf)).toBeVisible();
      await fileRow(page, "aa-outer").locator('[class*="rowMain"]').click();
      await expect(fileRow(page, "bb-inner")).toBeVisible();
      await fileRow(page, "bb-inner").locator('[class*="rowMain"]').click();
      await expect(fileRow(page, "inner-01.txt")).toBeVisible();
      await expect(fileRow(page, "outer-01.txt")).toBeVisible();
    }

    // With a long list the panel scrolls the whole view, and the line of a
    // download takes its height from that scroll: the tree keeps its place,
    // while the line comes and once it has gone.
    async function theTreeHoldsItsPlace(page: Page, width: number, height: number): Promise<void> {
      const tree = await aTreeThatScrolls();
      await page.setViewportSize({ width, height });
      try {
        await theTreeOpened(page);
        // The first row of the tree is the top-level folder; its top edge
        // goes 10 px above the panel's visible top, a position a scroll of a
        // long list reaches (and one where Chromium's anchoring gives up).
        const placed = await page.evaluate(() => {
          const body = document.getElementById("side-panel-body");
          const first = body === null ? null : body.querySelector('[class*="rowMain"]');
          const name = document.querySelector('[class*="treeSection"] [class*="projectName"]');
          if (body === null || first === null || name === null) return null;
          const edge = () => body.getBoundingClientRect().top + body.clientTop;
          body.scrollTop += first.getBoundingClientRect().top - edge() + 10;
          return {
            rowTop: first.getBoundingClientRect().top - edge(),
            nameOut: name.getBoundingClientRect().bottom <= edge(),
            scrolls: body.scrollHeight > body.clientHeight,
          };
        });
        if (placed === null) throw new Error("the panel or the tree is missing");
        expect(placed.scrolls, "the panel scrolls the whole view").toBe(true);
        expect(placed.rowTop, "the folder's row crosses the top edge").toBeLessThan(-8);
        expect(placed.nameOut, "the project's name is out of view").toBe(true);

        const picked = fileRow(page, tree.picked);
        await picked.getByRole("button", { name: "Actions" }).click();
        const pickedAt = await picked.boundingBox();
        if (pickedAt === null) throw new Error("the picked row had no box");

        let release = () => {};
        const held = new Promise<void>((resolve) => {
          release = resolve;
        });
        await page.route(rawDownload, async (route) => {
          await held;
          await route.continue();
        });
        const saved = page.waitForEvent("download");
        const running = page.getByText("Downloading…", { exact: true });
        await page.getByRole("menuitem", { name: "Download" }).click();
        await expect(running).toBeVisible();
        const whileRunning = await picked.boundingBox();
        if (whileRunning === null) throw new Error("the picked row had no box");
        expect(
          Math.abs(whileRunning.y - pickedAt.y),
          "the picked row holds its place while the line runs",
        ).toBeLessThanOrEqual(1);

        release();
        expect((await saved).suggestedFilename()).toBe(tree.picked);
        await expect(running).toHaveCount(0);
        const afterTheLine = await picked.boundingBox();
        if (afterTheLine === null) throw new Error("the picked row had no box");
        expect(
          Math.abs(afterTheLine.y - pickedAt.y),
          "the picked row holds its place once the line is gone",
        ).toBeLessThanOrEqual(1);
        await page.unroute(rawDownload);
      } finally {
        await theTreeRemoved(tree);
      }
    }

    test("at a phone's size the tree holds its place when the line of a download comes and goes", async ({
      page,
    }) => {
      await theTreeHoldsItsPlace(page, 390, 844);
    });

    test("in a short wide window the tree holds its place when the line of a download comes and goes", async ({
      page,
    }) => {
      await theTreeHoldsItsPlace(page, 1280, 540);
    });

    // Unscrolled, the project's name is in view: the line takes its height
    // from the view there and pushes the tree down under the name, as a
    // browser that adjusts does. The view must not scroll in that case.
    test("at the top of the list the line of a download pushes the tree down under the project's name", async ({
      page,
    }) => {
      const tree = await aTreeThatScrolls();
      await page.setViewportSize({ width: 1280, height: 540 });
      try {
        await theTreeOpened(page);
        await page.evaluate(() => {
          const body = document.getElementById("side-panel-body");
          if (body !== null) body.scrollTop = 0;
        });
        const name = page.locator('[class*="treeSection"] [class*="projectName"]');
        const picked = fileRow(page, tree.picked);
        await picked.getByRole("button", { name: "Actions" }).click();
        const nameAt = await name.boundingBox();
        const pickedAt = await picked.boundingBox();
        if (nameAt === null || pickedAt === null) throw new Error("a box is missing");

        let release = () => {};
        const held = new Promise<void>((resolve) => {
          release = resolve;
        });
        await page.route(rawDownload, async (route) => {
          await held;
          await route.continue();
        });
        const saved = page.waitForEvent("download");
        await page.getByRole("menuitem", { name: "Download" }).click();
        await expect(page.getByText("Downloading…", { exact: true })).toBeVisible();
        const nameNow = await name.boundingBox();
        const pickedNow = await picked.boundingBox();
        if (nameNow === null || pickedNow === null) throw new Error("a box is missing");
        expect(Math.abs(nameNow.y - nameAt.y), "the project's name stays").toBeLessThanOrEqual(1);
        expect(pickedNow.y - pickedAt.y, "the tree moves down under the line").toBeGreaterThan(30);
        const scrolled = await page.evaluate(
          () => document.getElementById("side-panel-body")?.scrollTop ?? 0,
        );
        expect(scrolled, "the panel stays at the top").toBeLessThanOrEqual(1);
        release();
        await saved;
        await page.unroute(rawDownload);
      } finally {
        await theTreeRemoved(tree);
      }
    });

    test("a rejected token during a download ends the session", async ({ page }) => {
      const env = await deskEnv();
      await login(page, env);
      await openConversation(page, env, env.projects.statistics, env.conversations.survey.id);
      await page.route(rawDownload, (route) =>
        route.fulfill({
          status: 401,
          contentType: "application/json",
          body: JSON.stringify({ error: "unauthorized", message: "The session has ended." }),
        }),
      );

      await pickDownload(page, env.files.pdf);
      await expect(page).toHaveURL(/#\/login/);
    });
  });

  test("the delete confirmation takes focus and Escape keeps the file", async ({ page }) => {
    const env = await deskEnv();
    await login(page, env);
    await openConversation(page, env, env.projects.statistics, env.conversations.survey.id);
    const input = page.locator('input[type="file"]');
    await input.setInputFiles([
      { name: "keepme.txt", mimeType: "text/plain", buffer: Buffer.from("keep me\n") },
    ]);
    await expect(fileRow(page, "keepme.txt")).toBeVisible();

    const row = fileRow(page, "keepme.txt");
    await row.getByRole("button", { name: "Actions" }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("Delete keepme.txt?");
    // The dialog owns the keyboard while it is open, and it starts on the
    // safe action: a stray Enter cannot delete.
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    // Nothing was deleted.
    await expect(fileRow(page, "keepme.txt")).toBeVisible();
    // Focus came back to the row's menu trigger, so the page stays usable.
    await expect(row.getByRole("button", { name: "Actions" })).toBeFocused();
  });

  test("delete removes the row through its confirmation dialog", async ({ page }) => {
    const env = await deskEnv();
    await login(page, env);
    await openConversation(page, env, env.projects.statistics, env.conversations.survey.id);
    // The spec deletes a file of its own, so no shared fixture is touched and
    // a failure here cannot cascade into the next spec.
    const input = page.locator('input[type="file"]');
    await input.setInputFiles([
      { name: "deleteme.txt", mimeType: "text/plain", buffer: Buffer.from("delete me\n") },
    ]);
    await expect(fileRow(page, "deleteme.txt")).toBeVisible();

    const row = fileRow(page, "deleteme.txt");
    await row.getByRole("button", { name: "Actions" }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Delete deleteme.txt?");
    await dialog.getByRole("button", { name: "Delete" }).click();
    await expect(fileRow(page, "deleteme.txt")).toHaveCount(0);
  });
});

test.describe("upload atomicity", () => {
  // The over-limit part answers 413 on purpose; the browser logs the request.
  test.use({ allowedConsole: [CONSOLE_RESOURCE] });

  test("a two-file upload that fails on one file leaves neither behind", async ({ page }) => {
    const env = await deskEnv();
    await login(page, env);
    await openConversation(page, env, env.projects.statistics, env.conversations.survey.id);
    const input = page.locator('input[type="file"]');

    // The second file is past the suite's small upload limit. The request
    // fails as a whole, so the first file must not appear either.
    await input.setInputFiles([
      { name: "atomic-ok.txt", mimeType: "text/plain", buffer: Buffer.from("a".repeat(4096)) },
      {
        name: "atomic-big.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("b".repeat(32 * 1024)),
      },
    ]);
    await expect(page.getByText("this file is larger than the upload limit")).toBeVisible();

    // A later successful upload refetches the listing from the server, so the
    // absence below is the server's answer and needs no page reload.
    await input.setInputFiles([
      { name: "atomic-marker.txt", mimeType: "text/plain", buffer: Buffer.from("marker\n") },
    ]);
    await expect(fileRow(page, "atomic-marker.txt")).toBeVisible();
    await expect(fileRow(page, "atomic-ok.txt")).toHaveCount(0);
    await expect(fileRow(page, "atomic-big.txt")).toHaveCount(0);

    // Both names, each now under the limit, land together in one request.
    await input.setInputFiles([
      { name: "atomic-ok.txt", mimeType: "text/plain", buffer: Buffer.from("ok\n") },
      { name: "atomic-big.txt", mimeType: "text/plain", buffer: Buffer.from("big now fits\n") },
    ]);
    await expect(fileRow(page, "atomic-ok.txt")).toBeVisible();
    await expect(fileRow(page, "atomic-big.txt")).toBeVisible();
  });

  test("an upload whose first file is past the limit answers and lands nothing", async ({
    page,
  }) => {
    const env = await deskEnv();
    await login(page, env);
    await openConversation(page, env, env.projects.statistics, env.conversations.survey.id);
    const input = page.locator('input[type="file"]');

    // The over-limit part comes first, so the rest of the request is read
    // after the failure. The answer must still arrive, and nothing may land.
    await input.setInputFiles([
      {
        name: "atomic-first-big.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("b".repeat(32 * 1024)),
      },
      { name: "atomic-later.txt", mimeType: "text/plain", buffer: Buffer.from("later\n") },
    ]);
    await expect(page.getByText("this file is larger than the upload limit")).toBeVisible();

    await input.setInputFiles([
      { name: "atomic-after.txt", mimeType: "text/plain", buffer: Buffer.from("after\n") },
    ]);
    await expect(fileRow(page, "atomic-after.txt")).toBeVisible();
    await expect(fileRow(page, "atomic-first-big.txt")).toHaveCount(0);
    await expect(fileRow(page, "atomic-later.txt")).toHaveCount(0);
  });
});

test.describe("compact rows", () => {
  // A project of this spec's own, so no fixture project's file set is touched:
  // the rows are written into its workspace before any page reads the listing.
  test("file rows are compact: one row is at most 30 px high", async ({ page }) => {
    const env = await deskEnv();
    const project = "Row compactness";
    const created = await page.request.post(`${env.baseUrl}api/projects`, {
      headers: { "content-type": "application/json", authorization: `Bearer ${env.tokens.demo}` },
      data: { name: project },
    });
    if (!created.ok() && created.status() !== 409) {
      throw new Error(`creating the project failed: ${created.status()}`);
    }
    const dir = env.dirOf("demo", project);
    const names = Array.from(
      { length: 30 },
      (_, index) => `row-file-${String(index + 1).padStart(2, "0")}.txt`,
    );
    // A name longer than the panel: the row stays one line and its height
    // does not grow.
    names.push(
      "a-file-name-long-enough-to-be-cut-off-with-an-ellipsis-long-before-the-row-could-wrap.txt",
    );
    await Promise.all(names.map((name) => writeFile(join(dir, name), "Small contents.\n", "utf8")));

    await login(page, env);
    // The New chat page's panel holds the file browser, as in the kind spec.
    await page.goto(`${env.baseUrl}#/projects/${encodeURIComponent(project)}/new-chat`);
    await expect(page.getByText("Connected").first()).toBeVisible();
    await expect(fileRow(page, "row-file-01.txt")).toBeVisible();

    const rows = page.locator('[class*="rowMain"]');
    const boxes = (await Promise.all((await rows.all()).map((row) => row.boundingBox()))).map(
      (box) => {
        if (box === null) throw new Error("a row had no bounding box");
        return box;
      },
    );
    expect(boxes).toHaveLength(31);
    for (const box of boxes) {
      expect(box.height).toBeLessThanOrEqual(30);
    }
    const total = boxes.slice(0, 20).reduce((sum, box) => sum + box.height, 0);
    expect(total).toBeLessThanOrEqual(640); // 20 rows in 32 px each, gaps included
  });
});
