# Half panel for the open file and download from the row's menu: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

> **Note of execution, 2026-12-07.** The plan is kept as it was written. Eight of its statements were corrected while it was carried out. (1) The line is an element of its own between the two regions, and neither region carries a border or padding: as Tasks 1 and 4 first describe it, the preview region came out 9 px taller than the browser. (2) In the mockup the `open-file` action reads the path from the row, where the new markup puts it, and the browser needs `flex: 1 1 0` beside the preview. (3) The file does not keep 140 px at 560 px high: it has about 137 px there once the preview's buttons are gone, against 138 before. Whether it has more above 560 px depends on the length of the list and on the height of the window. With a long list it has more from 600 px up: about 157 px against 138 at 600 px high and 229 against 138 at 800. With a short list it has more up to about 700 px high (157 against 138 at 600) and less above that (229 against 276 at 800), because the list keeps its half and leaves the rest of it empty. The figures before the change are measured with a short list at 560, 600 and 800 px high; those for a long list are computed from the old rules of the style sheet, which gave the preview its minimum of 240 px at all three heights. 140 was the floor of an old page test, not a measurement. The page test asserts the frame of the file instead. (4) The last assertion of one page test: the plan expected the address to end in `/files` after a download, but the test opens the conversation's own address, where the Files tree already shows, and a download does not navigate, so the assertion is now that the address is as it was. (5) The plan's `page.waitForRequest(rawDownload)` did not type-check: `page.route` takes a predicate of a `URL` and `page.waitForRequest` one of a `Request`, so the call now wraps the helper in the same matcher. (6) The comment that Task 3 gives `file-preview.tsx` and the sentence that Task 5 gives §4.9 of the UI design said that a file is copied and downloaded from the menu of its row: the menu copies a file's path and downloads the file itself; both say so now. (7) The line that reports a download was not always in view: in the two layouts where the panel scrolls the whole view it left the screen with a long list, which the eleventh acceptance run found; it stays at the top of the panel there. In the mockup those layouts scrolled only the tree, where the application scrolls the whole view, and the mockup reported a download with a toast; the mockup now does what the application does in both. (8) The rows of the tree could still move by the line's height where an open folder's row crossed the panel's top edge: the browser's scroll anchoring computed the adjustment and then dropped it, because the folder's chevron, the box it anchored on, still carried a change of its own since it was last laid out, and a browser without scroll anchoring never makes it. The view now scrolls the panel itself when these lines change height, by the browser's rule: the tree keeps its place where the project's name is out of view, and a line pushes the tree down under the name otherwise. Two page tests hold the tree's place, at a phone's size and in a short wide window, and a third holds the rule at the top of the list.

**Goal:** In a window at least 768 px wide and 560 px high, an open file takes half of the Files panel, with a line between it and the file browser. The menu of a file row gets **Download**, so a file downloads without opening its preview. The preview loses its **Copy path** and **Download** buttons. The mockup and the documents say and show the same.

**Design:** [the design of 2026-12-07](../specs/2026-12-07-files-half-panel-and-row-download-design.md), approved by the owner. Read it first; this plan only names files, code and tests.

**Architecture:** React and Mantine as today. The Files view becomes two regions: a browser region (class `treeSection`) and the preview region (`previewSection`, which exists). A new hook, `useFileDownload`, holds the download that the preview used to do; the tree's menu calls it. One pure helper, `downloadErrorText`, decides the sentence of a failed download and has a unit test. The mockup is plain HTML, CSS and JavaScript and gets the same regions, the line, and a menu on its file rows.

**Tech Stack:** TypeScript, React, Mantine `Menu`, CSS modules, Vitest, Playwright.

## How the work is split

Three streams change three sets of files that do not overlap, so they run at the same time, each in its own worktree and on its own branch off `feat/files-half-panel`:

| Stream | Branch and worktree | Changes | Tasks |
|---|---|---|---|
| App | `feat/files-half-app`, `.worktrees/half-app` | `frontend/src/**`, `frontend/tests/**` | 1, 2, 3 |
| Mockup | `feat/files-half-mockup`, `.worktrees/half-mockup` | `frontend/design/**` | 4 |
| Documents | `feat/files-half-docs`, `.worktrees/half-docs` | `docs/**` | 5 |

Task 6 merges the three and is done in the main checkout.

**Rules for every stream**

- Stay inside the files named in your tasks. Do not edit this plan, do not touch `main`, do not push.
- `bash scripts/check.sh` passes before every commit. `bash scripts/format.sh` fixes formatting first.
- Write the test before the code, see it fail for the reason the task names, then make it pass.
- A commit message follows the repository's style: `type(scope): a sentence in lower case`, the body wrapped at 72 columns.
- Report at the end: each commit with its hash, each command with its result, and every place where you departed from this plan and why.

**Commands in the app worktree** (once: `bash scripts/setup.sh`, which installs from the lockfile)

- Unit tests of one file: `bash scripts/test.sh frontend/tests/unit/file-errors.test.ts`
- Page tests of one spec file: `bash scripts/e2e.sh preview.spec.ts` (the argument is a Playwright filter; it builds first and takes a few minutes)

**Commands in the mockup worktree:** none of the scripts. The mockup is the file `frontend/design/index.html` opened in a browser.

## Facts the plan rests on

- The page tests find a file row with the selector `[class*="row"]`. Every class name that contains "browser" contains "row" too, so the browser region's class is `treeSection`. Do not name a class with "row" in it.
- The panel's body (`#side-panel-body`) has 16 px of padding and is a column from 768 px wide. The Files view (`.files`) fills it.
- Today, with a file open in the split layout, the tree takes its natural height up to half of the view and the preview takes the rest, never under 240 px. The project name row, the "File preview" label and the note come out before the split.
- The menu of a file row is a Mantine `Menu` with `withinPortal`: its dropdown is not cut by the tree's scroll area.
- `rawUrl(projectId, path, { download: true })` builds the raw route with `download=1`. `apiFetchBlob(url, { token })` sends the bearer token. A plain link cannot carry it.
- The app has no toast. The Files view shows a failed upload in a line under the project name (`treeError`), and a copied path in a line at the end of the tree.
- `global.css` sets `box-sizing: border-box` on every element.

---

### Task 1: Two regions of equal height, with the line between them

**Files:**

- Modify: `frontend/src/styles/side-panel.module.css`
- Modify: `frontend/src/styles/files.module.css`
- Modify: `frontend/src/pages/conversation/files-view.tsx`
- Modify: `frontend/src/pages/conversation/preview-view.tsx`
- Test: `frontend/tests/e2e-textual/preview.spec.ts`

**What changes for a user:** with a file open on a desktop, the browser (project name, its actions, the tree) is the upper half of the Files view and the preview the lower half, whatever the length of the tree. A line runs between them from one edge of the panel to the other. Without a file the browser fills the view. In a window under 768 px wide or under 560 px high nothing changes: the preview has the panel to itself with **Back**.

**Steps:**

- [x] Change the tests first, in the describe `a preview and the browser share the panel` and in the first describe:

  Replace the test `with a preview open the browser takes at most half the panel and the two scroll on their own` with:

  ```ts
  test("with a preview open the browser and the preview each take half the panel and scroll on their own", async ({
    page,
  }) => {
    const env = await deskEnv();
    await openSharedPreview(page, env);

    const browser = page.locator('[class*="treeSection"]');
    const region = page.locator('[class*="previewSection"]');
    const tree = page.locator('[class*="treeScroll"]');
    const preview = page.locator('[class*="previewBody"]');
    // The panel's body carries a stable id: `[class*="body"]` would also
    // match the transcript's own body beside the panel on desktop.
    const panel = page.locator("#side-panel-body");
    const [b, r, p, body] = await Promise.all([
      browser.boundingBox(),
      region.boundingBox(),
      preview.boundingBox(),
      panel.boundingBox(),
    ]);
    if (b === null || r === null || p === null || body === null) {
      throw new Error("a region had no box");
    }
    const sizes = JSON.stringify({ browser: b.height, preview: r.height, body: body.height });
    // Two regions of equal height, whatever the length of the tree: this
    // project has 41 rows.
    expect(Math.abs(b.height - r.height), sizes).toBeLessThanOrEqual(1);
    // The browser ends where the preview begins, and the two fill the body.
    expect(Math.abs(b.y + b.height - r.y), sizes).toBeLessThanOrEqual(1);
    expect(p.y).toBeGreaterThanOrEqual(r.y);
    expect(r.y + r.height).toBeLessThanOrEqual(body.y + body.height + 1);
    // 41 rows cannot fit half the body: the tree scrolls inside itself.
    expect(await tree.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
    // Scrolling the tree to its end does not move the preview.
    await tree.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    expect((await preview.boundingBox())?.y).toBe(p.y);

    // Back to the plain files view: the browser takes the whole view again.
    await page.getByRole("tab", { name: "Files" }).click();
    await expect(page.locator('[class*="previewBox"]')).toHaveCount(0);
    const alone = await browser.boundingBox();
    if (alone === null) throw new Error("the browser had no box");
    expect(alone.height).toBeGreaterThan(body.height * 0.9);
  });
  ```

  Replace the loop `for (const height of [600, 560])` with its test by:

  ```ts
  // 560 px is the shortest window that still shows the browser beside the
  // preview; 40 px lower the preview replaces the browser (the test below).
  for (const height of [600, 560]) {
    test(`at a desktop viewport ${height} px high the two regions stay equal halves`, async ({
      page,
    }) => {
      const env = await deskEnv();
      await page.setViewportSize({ width: 1280, height });
      await openSharedPreview(page, env);

      const browser = page.locator('[class*="treeSection"]');
      const region = page.locator('[class*="previewSection"]');
      const file = page.locator('[class*="previewBody"]');
      const [b, r, f] = await Promise.all([
        browser.boundingBox(),
        region.boundingBox(),
        file.boundingBox(),
      ]);
      if (b === null || r === null || f === null) throw new Error("a region had no box");
      const sizes = JSON.stringify({ browser: b.height, preview: r.height, file: f.height });
      expect(Math.abs(b.height - r.height), sizes).toBeLessThanOrEqual(1);
      // The file keeps at least what it had before the halves: 140 px under
      // its header.
      expect(f.height, sizes).toBeGreaterThanOrEqual(140);
    });
  }
  ```

  Add this test to the first describe, `the file preview`, after the test `the two layouts meet at 768 px wide and at 560 px high`:

  ```ts
  test("a line runs between the two regions from one edge of the panel to the other", async ({
    page,
  }) => {
    const env = await deskEnv();
    // The statistics project has six files: a short list leaves the rest of
    // the browser's half empty, and the halves stay equal.
    await openFile(page, env.files.text);
    await expect(page.getByText("Week 1: collected 42 records.")).toBeVisible();

    const browser = page.locator('[class*="treeSection"]');
    const region = page.locator('[class*="previewSection"]');
    const [b, r, line] = await Promise.all([
      browser.boundingBox(),
      region.boundingBox(),
      region.evaluate((element) => {
        const panel = document.getElementById("side-panel-body");
        const tabs = document.getElementById("side-tab-files")?.parentElement ?? null;
        const style = getComputedStyle(element);
        const box = element.getBoundingClientRect();
        const panelBox = panel?.getBoundingClientRect();
        return {
          width: Number.parseFloat(style.borderTopWidth),
          colour: style.borderTopColor,
          left: box.left,
          right: box.right,
          panelLeft: panelBox?.left ?? -1,
          panelRight: panelBox?.right ?? -1,
          tabsColour: tabs === null ? "" : getComputedStyle(tabs).borderBottomColor,
        };
      }),
    ]);
    if (b === null || r === null) throw new Error("a region had no box");
    const sizes = JSON.stringify({ browser: b.height, preview: r.height });
    expect(Math.abs(b.height - r.height), sizes).toBeLessThanOrEqual(1);
    // The line: one pixel, in the colour of the line under the Files and
    // Status tabs, at the end of the browser, across the panel's whole width.
    expect(line.width).toBe(1);
    expect(line.colour).toBe(line.tabsColour);
    expect(Math.abs(line.left - line.panelLeft)).toBeLessThanOrEqual(1);
    expect(Math.abs(line.right - line.panelRight)).toBeLessThanOrEqual(1);
    expect(Math.abs(r.y - (b.y + b.height)), sizes).toBeLessThanOrEqual(1);

    // In the replace layout there is no line: the preview stands alone.
    await page.setViewportSize({ width: 812, height: 375 });
    await expect(page.getByRole("button", { name: "Back to files" })).toBeVisible();
    expect(await region.evaluate((element) => getComputedStyle(element).borderTopWidth)).toBe(
      "0px",
    );
  });
  ```

- [x] Run `bash scripts/e2e.sh preview.spec.ts`. **Expected:** the three new tests fail because `[class*="treeSection"]` matches nothing and the regions are not equal; every other test passes.

- [x] In `side-panel.module.css`, make the body's padding a custom property:

  ```css
  .body {
    /* The padding is a custom property too: the Files view carries the line
       between its two regions through it, from one edge of the panel to the
       other. */
    --panel-pad: 16px;
    flex: 1;
    padding: var(--panel-pad);
    overflow: auto;
  }
  ```

- [x] In `files.module.css`, make these changes. The header comment of the file becomes:

  ```css
  /* The Files browser and the read-only preview. In the split layout the view
     is two regions of equal height once a file is open — the browser above,
     with a line under it, and the preview below — and each scrolls inside
     itself. Narrower or shorter, the preview alone is shown, with the back
     button — the conversation body is already replaced by the panel through
     the app shell. */
  ```

  `.files` loses its `gap`, and the browser region follows it:

  ```css
  .files {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-height: 0;
  }

  /* The browser region: the project's name with its actions, the lines that
     report an upload or a download, and the tree. Without a file open it is
     the whole view; with one open in the split layout it is the upper half. */
  .treeSection {
    display: flex;
    flex: 1 1 auto;
    flex-direction: column;
    gap: 4px;
    min-height: 0;
  }
  ```

  In the media query `(max-width: 767.98px), (max-height: 559.98px)`, the first rule hides the browser region whole instead of the title and the tree:

  ```css
    .files[data-preview-open] .treeSection,
    .files[data-preview-open] .previewLabel,
    .files[data-preview-open] .note {
      display: none;
    }
  ```

  The media query `(min-width: 768px) and (min-height: 560px)` becomes, whole:

  ```css
  @media (min-width: 768px) and (min-height: 560px) {
    /* The panel's body does not scroll as a whole: the tree fills the browser
       region and scrolls inside itself. */
    .treeScroll {
      flex: 1 1 auto;
      min-height: 0;
      overflow: auto;
    }

    /* With a file open the view is cut in half: the browser region and the
       preview region each take exactly half, whatever the length of the
       tree, and each scrolls inside itself. The line between them is the
       preview region's top edge. The region reaches through the panel's
       padding, so the line runs from one edge of the panel to the other. */
    .files[data-preview-open] .treeSection,
    .files[data-preview-open] .previewSection {
      flex: 1 1 0;
      min-height: 0;
    }

    .files[data-preview-open] .treeScroll {
      margin-bottom: 8px;
    }

    .files[data-preview-open] .previewSection {
      margin: 0 calc(-1 * var(--panel-pad));
      padding: 8px var(--panel-pad) 0;
      border-top: 1px solid var(--desk-line);
    }

    .previewSection .previewBox {
      flex: 1 1 auto;
      min-height: 0;
    }

    .previewBody {
      flex: 1 1 auto;
      min-height: 0;
      max-height: none;
    }
  }
  ```

  The last media query of the file (the note hidden from 560 to 699 px high) stays as it is. In the comment above the replace layout's media query, the sentence "The preview alone, as on a phone: tree, header, and note step aside, and the back button appears in the preview header." becomes "The preview alone, as on a phone: the browser region, the label and the note step aside, and the back button appears in the preview header."; the rest of that comment stays.

- [x] In `files-view.tsx`, wrap the browser's parts in the new region and move the note into it. The return becomes:

  ```tsx
    return (
      <div className={files.files} data-preview-open={openPath !== null || undefined}>
        <div className={files.treeSection}>
          <div className={files.folderTitle}>
            <p className={files.projectName}>{projectName}</p>
            <div className={files.folderActions}>
              <button
                type="button"
                className={files.treeButton}
                disabled={uploading}
                onClick={() => inputRef.current?.click()}
              >
                {uploading ? t("Uploading…") : t("Upload")}
              </button>
              <NewFolderButton projectId={projectId} />
            </div>
          </div>
          <input
            ref={inputRef}
            type="file"
            multiple
            hidden
            onChange={(event) => {
              void uploadPicked(event.target.files);
              event.target.value = "";
            }}
          />
          {uploadError !== null ? <p className={files.treeError}>{uploadError}</p> : null}
          <FileTree
            projectId={projectId}
            selectedPath={openPath}
            onOpen={openFile}
            onPreviewPathChanged={changePreviewPath}
          />
          {/* Without a file the note closes the browser region; with one it
              closes the preview region instead (PreviewView). */}
          {openPath === null ? (
            <p className={files.note}>{t("Local version history is saved automatically.")}</p>
          ) : null}
        </div>
        {openPath !== null ? (
          <PreviewView
            projectId={projectId}
            path={openPath}
            uploadVersion={uploadVersion}
            onBack={onBack}
          />
        ) : null}
      </div>
    );
  ```

  The comment at the top of the file gets a second paragraph:

  ```tsx
  // The view is two regions: the browser (the project's name with its actions,
  // the state lines and the tree) and, with a file open, the preview. In the
  // split layout each takes half of the view; see the style module.
  ```

- [x] In `preview-view.tsx`, the note closes the region. The header comment and the return become:

  ```tsx
  // The preview region of the Files view: the small heading, the preview box,
  // and the note under it. On mobile the box replaces the browser (the shell
  // swaps the panel for the conversation body); on desktop the region is the
  // lower half of the view once a file is open.
  ```

  ```tsx
      <section className={files.previewSection} aria-label={t("File preview")}>
        <p className={files.previewLabel}>{t("File preview")}</p>
        <FilePreview
          projectId={projectId}
          path={path}
          name={name}
          uploadVersion={uploadVersion}
          onBack={onBack}
        />
        <p className={files.note}>{t("Local version history is saved automatically.")}</p>
      </section>
  ```

- [x] Run `bash scripts/format.sh`, then `bash scripts/check.sh`, then `bash scripts/e2e.sh preview.spec.ts` and `bash scripts/e2e.sh mobile/mobile.spec.ts`. **Expected:** all green. In particular the tests `the two layouts meet at 768 px wide and at 560 px high` and `on a viewport too short for both, the preview replaces the browser and Back returns to it` still pass untouched.

- [x] Commit: `feat(files): the open file and the browser each take half the panel, with a line between`.

---

### Task 2: Download from the menu of a file row

**Files:**

- Create: `frontend/src/hooks/use-file-download.ts`
- Modify: `frontend/src/utils/file-errors.ts`
- Test: `frontend/tests/unit/file-errors.test.ts`
- Modify: `frontend/src/components_reusable/file-tree.tsx`
- Modify: `frontend/src/pages/conversation/files-view.tsx`
- Test: `frontend/tests/e2e-textual/files.spec.ts`

**What changes for a user:** the ⋯ menu of a file row has **Download** after **Copy relative path** and before **Delete**. It downloads the file under its name without opening the preview; a folder's menu has no Download. While a download runs, a line under the project name says "Downloading…". A failed download shows its sentence there and the sentence goes at the next attempt.

**Steps:**

- [x] Add to `frontend/tests/unit/file-errors.test.ts` (and import `downloadErrorText`):

  ```ts
  describe("downloadErrorText", () => {
    it("keeps the server's sentence for a file that is gone", () => {
      expect(downloadErrorText(404, "No such file: report.pdf", "retry")).toBe(
        "No such file: report.pdf",
      );
    });

    it("falls back when the server sent no sentence", () => {
      expect(downloadErrorText(404, null, "retry")).toBe("retry");
    });

    it("falls back for every other failure, whatever the server said", () => {
      expect(downloadErrorText(500, "the disk is offline", "retry")).toBe("retry");
      expect(downloadErrorText(0, null, "retry")).toBe("retry");
    });
  });
  ```

- [x] Run `bash scripts/test.sh frontend/tests/unit/file-errors.test.ts`. **Expected:** fails because `downloadErrorText` is not exported.

- [x] Add to `frontend/src/utils/file-errors.ts`, after `downloadFeedback`:

  ```ts
  // The sentence for a download that failed for another reason than the end
  // of the session: the server's own for a file that is gone, when it sent
  // one, and otherwise the fallback the caller translated.
  export function downloadErrorText(
    status: number,
    serverMessage: string | null,
    fallback: string,
  ): string {
    if (downloadFeedback(status) === "not_found" && serverMessage !== null) return serverMessage;
    return fallback;
  }
  ```

- [x] Run the same command. **Expected:** green.

- [x] Add the page tests to `frontend/tests/e2e-textual/files.spec.ts`, inside the describe `the file browser`, after the test `the row menu's Copy path gives feedback and fills the clipboard`. Add `readFile` to the import from `node:fs/promises` and `fixtureBytes` to the import from `./helpers`.

  ```ts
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

    test("the menu offers Download to a file only, after Copy relative path and before Delete", async ({
      page,
    }) => {
      const env = await deskEnv();
      // A folder of this spec's own, made through the API before the page
      // reads the listing. A later run finds it there and the 409 is fine.
      const made = await page.request.post(
        `${env.baseUrl}api/projects/${encodeURIComponent(env.projects.statistics)}/files/mkdir`,
        {
          headers: { "content-type": "application/json", authorization: `Bearer ${env.tokens.demo}` },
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
      await expect(page.getByRole("menuitem")).toHaveText(["Rename", "Delete"]);
    });

    test("Download returns the original file under its name, without opening a preview", async ({
      page,
    }) => {
      const env = await deskEnv();
      await login(page, env);
      await openConversation(page, env, env.projects.statistics, env.conversations.survey.id);
      const original = await fixtureBytes(env, env.projects.statistics, env.files.pdf);

      // The request carries the session's token, which a plain link could not.
      const session = await page.evaluate(() => localStorage.getItem("desk.session"));
      const request = page.waitForRequest(rawDownload);
      const saved = page.waitForEvent("download");
      await pickDownload(page, env.files.pdf);
      const [sent, download] = await Promise.all([request, saved]);
      expect(sent.headers().authorization).toBe(`Bearer ${session}`);
      expect(download.suggestedFilename()).toBe(env.files.pdf);
      const file = await download.path();
      if (file === null) throw new Error("the download was not saved to disk");
      expect(await readFile(file)).toEqual(original);

      // Nothing opened: there is no preview, and the address still ends in
      // /files.
      await expect(page.locator('[class*="previewBox"]')).toHaveCount(0);
      await expect(page).toHaveURL(new RegExp(`chats/${env.conversations.survey.id}/files$`));
    });

    test("the browser says so while a download runs, and a failure stays until the next attempt", async ({
      page,
    }) => {
      const env = await deskEnv();
      await login(page, env);
      await openConversation(page, env, env.projects.statistics, env.conversations.survey.id);

      // The state line lives under the project's name and above the tree. The
      // sidebar shows the project's name too, so the search starts at the
      // browser region.
      const where = async () => {
        const [name, tree, line] = await Promise.all([
          page.locator('[class*="treeSection"] [class*="projectName"]').boundingBox(),
          page.locator('[class*="treeScroll"]').boundingBox(),
          page.locator('[class*="treeSection"] [role="status"], [class*="treeSection"] [role="alert"]').boundingBox(),
        ]);
        if (name === null || tree === null || line === null) throw new Error("a line had no box");
        return line.y >= name.y + name.height && line.y + line.height <= tree.y + 1;
      };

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
      expect(await where()).toBe(true);
      release();
      expect((await saved).suggestedFilename()).toBe(env.files.pdf);
      await expect(running).toHaveCount(0);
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
      expect(await where()).toBe(true);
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
  ```

- [x] Run `bash scripts/e2e.sh files.spec.ts`. **Expected:** the four new tests fail: the menu has no Download item (the first three at `getByRole("menuitem", { name: "Download" })`, the fourth the same way). Every other test passes.

- [x] Create `frontend/src/hooks/use-file-download.ts`:

  ```ts
  // Downloads a project file: the raw route with `download=1`, fetched with
  // the bearer token (a plain link could not carry it) and handed to the
  // browser under the file's name. The state is what the Files view shows
  // under the project's name: "running" while one or more downloads run,
  // "failed" with its sentence until the next attempt, and "idle" otherwise.
  // A rejected token ends the session, as everywhere else.
  import type { FileEntry } from "@desk/contract";
  import { useState } from "react";
  import { ApiError, apiFetchBlob } from "../api/client";
  import { rawUrl } from "../api/deskApi";
  import { useAppDispatch, useAppSelector } from "../store";
  import { sessionExpired } from "../store/session";
  import { downloadErrorText, downloadFeedback } from "../utils/file-errors";
  import { useTranslation } from "./use-language";

  export type DownloadState =
    | { status: "idle" }
    | { status: "running" }
    | { status: "failed"; message: string };

  // Hands the bytes to the browser's own download, under the file's name.
  function saveBlob(blob: Blob, name: string): void {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = name;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  export function useFileDownload(projectId: string): {
    state: DownloadState;
    download: (entry: FileEntry) => Promise<void>;
  } {
    const { t } = useTranslation();
    const dispatch = useAppDispatch();
    const token = useAppSelector((state) => state.auth.token);
    const [running, setRunning] = useState(0);
    const [failure, setFailure] = useState<string | null>(null);

    const download = async (entry: FileEntry) => {
      setRunning((count) => count + 1);
      setFailure(null);
      try {
        const blob = await apiFetchBlob(rawUrl(projectId, entry.path, { download: true }), {
          token,
        });
        saveBlob(blob, entry.name);
      } catch (error) {
        const status = error instanceof ApiError ? error.status : 0;
        if (downloadFeedback(status) === "session") {
          if (token !== null) dispatch(sessionExpired());
          return;
        }
        setFailure(
          downloadErrorText(
            status,
            error instanceof ApiError && error.message !== "" ? error.message : null,
            t("Could not download. Try again."),
          ),
        );
      } finally {
        setRunning((count) => count - 1);
      }
    };

    return {
      state:
        running > 0
          ? { status: "running" }
          : failure === null
            ? { status: "idle" }
            : { status: "failed", message: failure },
      download,
    };
  }
  ```

- [x] In `frontend/src/components_reusable/file-tree.tsx`:

  The header comment's second sentence becomes: "every row has a menu with rename and delete (files add copy relative path and download)". In `TreeProps`, add:

  ```ts
    // Downloads a file through its row's menu, without opening its preview.
    onDownload: (entry: FileEntry) => void;
  ```

  `DirNode` takes `onDownload` beside `copy` and passes it to its recursive call. The file items of the menu become:

  ```tsx
                    {entry.kind === "file" ? (
                      <>
                        <Menu.Item onClick={() => copy(entry.path)}>
                          {t("Copy relative path")}
                        </Menu.Item>
                        <Menu.Item onClick={() => onDownload(entry)}>{t("Download")}</Menu.Item>
                      </>
                    ) : null}
  ```

  `FileTree` passes `onDownload` to the root `DirNode`.

- [x] In `frontend/src/pages/conversation/files-view.tsx`, import the hook and use it:

  ```tsx
  import { useFileDownload } from "../../hooks/use-file-download";
  ```

  ```tsx
    const { state: downloadState, download } = useFileDownload(projectId);
  ```

  Under the upload error, inside `.treeSection`, and in the tree's props:

  ```tsx
          {downloadState.status === "running" ? (
            <p className={files.treeEmpty} role="status">
              {t("Downloading…")}
            </p>
          ) : downloadState.status === "failed" ? (
            <p className={files.treeError} role="alert">
              {downloadState.message}
            </p>
          ) : null}
  ```

  ```tsx
            onDownload={(entry) => void download(entry)}
  ```

- [x] Run `bash scripts/format.sh`, `bash scripts/check.sh`, `bash scripts/e2e.sh files.spec.ts`. **Expected:** all green.

- [x] Commit: `feat(files): a row's menu downloads the file without opening its preview`.

---

### Task 3: The preview loses its Copy path and Download buttons

**Files:**

- Modify: `frontend/src/components_reusable/file-preview.tsx`
- Modify: `frontend/src/styles/files.module.css`
- Modify: `frontend/src/hooks/use-copy.ts` (its comment only)
- Modify: `frontend/src/i18n/en.ts`, `frontend/src/i18n/zh.ts`
- Test: `frontend/tests/e2e-textual/preview.spec.ts`

**What changes for a user:** the preview has no buttons of its own, in both layouts. Copying a path stays in the row's menu (Copy relative path), downloading too.

**Steps:**

- [x] Change the tests first in `frontend/tests/e2e-textual/preview.spec.ts`:

  Replace the test `a download keeps its name and Copy path gives feedback` with:

  ```ts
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
  ```

  In the describe `the replace layout for every kind of preview`, rename the test to `every kind of preview keeps the panel still and Back in reach` and replace what it measures: the button is the preview's **Back**, not an action under the preview. In the `page.evaluate`, replace the four lines that find `download` by:

  ```ts
            const back = document.querySelector<HTMLButtonElement>('[class*="previewBack"]');
            const box = back?.getBoundingClientRect();
  ```

  and `download?.contains(centre)` and `box !== undefined` stay as they are, so `hit` and `inView` now read the **Back** button. Update the comment above the describe ("the two actions in reach" becomes "**Back** in reach").

  In the describe `a file that has no preview kind`, delete the locator `download` and its three `await expect(download).toBeVisible();` lines. Replace the comment "and Download returns the original" in the first block by "and its row's menu returns the original", and after the three blocks that check the sentence, add:

  ```ts
    // A file without a preview kind downloads like any other, from its row:
    // the tree is still beside the preview here.
    const saved = page.waitForEvent("download");
    await fileRow(page, "Dockerfile").getByRole("button", { name: "Actions" }).click();
    await page.getByRole("menuitem", { name: "Download" }).click();
    expect((await saved).suggestedFilename()).toBe("Dockerfile");
  ```

- [x] Run `bash scripts/e2e.sh preview.spec.ts`. **Expected:** `the preview offers neither Copy path nor Download` fails on the two buttons that still exist; the others pass (the new block in the no-kind test passes already, since Task 2 built the menu).

- [x] In `frontend/src/components_reusable/file-preview.tsx`: delete the states `downloading`, `downloadError` and `setDownloadError(null)` in the effect, the function `download`, `fileMissing`, the `<div className={styles.previewActions}>` with its two buttons and the error line under it, and the imports that only they used (`useCopy`, `downloadFeedback`). The header comment's last three sentences become:

  ```ts
  // preview kind shows "No preview available" without a fetch. A 404 means the
  // open path is gone and shows the not-found sentence. The preview has no
  // buttons of its own: a file is copied and downloaded from the menu of its
  // row (file-tree.tsx).
  ```

- [x] In `frontend/src/styles/files.module.css`, delete the rule `.previewActions`.
- [x] In `frontend/src/hooks/use-copy.ts`, the header comment becomes:

  ```ts
  // Copy text to the clipboard with a short "Copied." confirmation, for the
  // tree's Copy relative path. A browser that refuses the clipboard simply
  // gives no feedback.
  ```

- [x] In `frontend/src/i18n/en.ts` and `zh.ts`, delete the key `"Copy path"` (it had no other use).
- [x] Run `bash scripts/format.sh`, `bash scripts/check.sh`, `bash scripts/e2e.sh preview.spec.ts`. **Expected:** all green. The i18n test that compares the keys of both languages passes because the key is gone from both.
- [x] Commit: `feat(files): the preview loses its Copy path and Download buttons`.

---

### Task 4: The mockup shows the same

**Files:**

- Modify: `frontend/design/index.html`
- Modify: `frontend/design/styles.css`
- Modify: `frontend/design/app.js`

**What changes in the mockup:** with a file open, from 768 px wide and 560 px high, the browser is the upper half of the Files panel and the preview the lower half, with a line between them from one edge to the other. Every file row has the ⋯ button with the app's menu (Rename, Copy relative path, Download, Delete); a folder row has no button. The preview has no buttons under it.

**Steps:**

- [x] In `index.html`, in the template `tpl-files-sample`: replace the comment that starts "No file is open until one is chosen" by:

  ```html
      <!-- No file is open until one is chosen, and after Back none is: the tree
           then fills the panel body alone. From 768 px wide and 560 px high (a
           fraction of a pixel under either bound counts as under it) the body
           is cut in half, which does not scroll as a whole: the browser — the
           project's name with its actions and the tree — is the upper half and
           the opened file the lower half, whatever the length of the tree, a
           line runs between them from one edge of the panel to the other, and
           both halves scroll inside themselves. Each file row has the app's
           menu; the preview has no buttons of its own. Narrower or shorter,
           the preview alone replaces the browser, shrinking to fit so its page
           controls stay in view. From 560 to 699 px high the note under the
           preview is hidden. -->
  ```

- [x] Wrap the project name row and the tree in the browser region, and add the note to it:

  ```html
      <div class="browser">
        <div class="foldertitle">…unchanged…</div>
        <div class="tree">…the rows…</div>
        <p class="muted spaced" data-i18n="Local version history is saved automatically.">Local version history is saved automatically.</p>
      </div>
  ```

  Delete the block `<div class="fileactions">…</div>` (the two buttons under the preview).

- [x] Turn every file row into a row with two buttons. A file row is today one `<button class="filerow indent" data-action="open-file" …>`. It becomes:

  ```html
  <div class="filerow indent" data-parent="references" data-path="references/clinical-studies.pdf"><button type="button" class="filerowmain" data-action="open-file">▤ &nbsp; <span class="filename">clinical-studies.pdf</span> <span class="size">2.4 MB</span></button><button type="button" class="rowmenubtn" data-action="row-menu" data-i18n-aria="Actions" aria-label="Actions" aria-haspopup="menu" aria-expanded="false">⋯</button></div>
  ```

  This command does all seventeen at once, from the worktree root; check afterwards that `grep -c 'class="rowmenubtn"' frontend/design/index.html` prints 17 and `grep -c 'data-action="open-file"' frontend/design/index.html` still prints 17:

  ```bash
  sed -i -E 's#<button type="button" class="filerow( indent)?" data-action="open-file"( data-parent="[^"]*")? data-path="([^"]*)">([^&]*?) &nbsp; (.*) <span class="size">(.*)</span></button>#<div class="filerow\1"\2 data-path="\3"><button type="button" class="filerowmain" data-action="open-file">\4 \&nbsp; <span class="filename">\5</span> <span class="size">\6</span></button><button type="button" class="rowmenubtn" data-action="row-menu" data-i18n-aria="Actions" aria-label="Actions" aria-haspopup="menu" aria-expanded="false">⋯</button></div>#' frontend/design/index.html
  ```

  It was tried on a copy of the file: it changes all seventeen file rows, the root's `research-notes.md` included, and leaves the two folder rows (`data-action="toggle-folder"`), which stay single buttons.

- [x] In `styles.css`:

  `.panel` gets its padding as a property, and the narrow-desktop media query follows it:

  ```css
  .panel {
    /* The padding is a custom property too: the line between the browser and
       the preview is carried through it to both edges of the panel. */
    --pad: 18px;
    flex: 1;
    min-height: 0;
    overflow: auto;
    padding: var(--pad);
  }
  ```

  ```css
  @media (max-width: 1150px) {
    .app { grid-template-columns: 220px minmax(0, 1fr) 295px; }
    .app.page-mode { grid-template-columns: 220px minmax(0, 1fr); }
    .scroll { padding: 25px 22px; }
    .panel { --pad: 13px; }
    .righthead { padding-left: 13px; padding-right: 13px; }
  }
  ```

  Replace the comment and the rules from `/* No file is open until one is chosen` down to `.right:not(.preview-mode) .tree {…}` by:

  ```css
  /* No file is open until one is chosen, and after Back none is: the browser
     then fills the panel body alone. From 768 px wide and 560 px high (a
     fraction of a pixel under either bound counts as under it) the body is
     cut in half, which does not scroll as a whole: the browser — the
     project's name with its actions and the tree — is the upper half and the
     opened file the lower half, whatever the length of the tree, a line runs
     between them from one edge of the panel to the other, and both halves
     scroll inside themselves. Narrower or shorter, the preview alone replaces
     the browser, shrinking to fit so its page controls stay in view. From 560
     to 699 px high the note under the preview is hidden. */
  #files {
    display: flex;
    flex-direction: column;
    overflow: auto;
  }

  /* The browser: the project's name with its actions and the tree. Without a
     file it is the whole body; with one, in the split layout, the upper half. */
  .browser {
    display: flex;
    flex: 1 1 auto;
    flex-direction: column;
    min-height: 0;
  }

  #files .foldertitle {
    flex: none;
  }

  .tree {
    flex: 1 1 auto;
    min-height: 0;
    overflow: auto;
    margin: 12px 0 16px;
  }

  .preview-mode .tree {
    margin-bottom: 8px;
  }

  .previewarea {
    flex: 1 1 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    /* The line between the two halves, carried through the panel's padding
       from one edge of the panel to the other. */
    margin: 0 calc(-1 * var(--pad));
    padding: 8px var(--pad) 0;
    border-top: 1px solid var(--line);
  }

  /* In both layouts, without an opened file the tree alone fills the body. */
  .right:not(.preview-mode) .previewarea { display: none; }
  ```

  The rows: `.filerow` becomes the wrapper, and the two buttons follow it:

  ```css
  .filerow {
    display: flex;
    align-items: center;
    width: 100%;
    min-height: 30px;
    padding: 0 6px;
    border-radius: 6px;
    font-size: 12px;
    line-height: 20px;
    white-space: nowrap;
  }

  .filerow:hover {
    background: var(--bg-soft);
  }

  .filerowmain {
    display: flex;
    flex: 1;
    align-items: center;
    gap: 8px;
    min-width: 0;
    padding: 4px 0;
    text-align: left;
  }

  .filerowmain:hover,
  .rowmenubtn:hover {
    background: none;
  }

  /* The row's menu button, the application's ⋯: a button of its own, so it
     never opens the file. */
  .rowmenubtn {
    flex: none;
    width: 22px;
    height: 22px;
    border-radius: 6px;
    color: var(--muted);
    font-size: 15px;
    line-height: 1;
  }

  .rowmenubtn:hover {
    color: var(--ink);
  }
  ```

  Keep `.filerow .filename`, `.filerow.indent`, `.filerow.selected` (after `.filerow:hover`, so a selected row keeps its colour) and `.filerow .size` as they are. Delete the two rules `.fileactions` and `.fileactions button`. Add the menu:

  ```css
  /* The menu of a file row: fixed, so the tree's scroll area does not cut it;
     its place is set when it opens (app.js). */
  .rowmenu {
    position: fixed;
    z-index: 20;
    min-width: 150px;
    padding: 4px;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: var(--bg);
    box-shadow: 0 6px 20px rgb(38 52 46 / 0.12);
  }

  .rowmenuitem {
    display: block;
    width: 100%;
    padding: 6px 10px;
    border-radius: 5px;
    font-size: 12px;
    text-align: left;
  }

  .rowmenuitem.danger {
    color: #a33d31;
  }
  ```

  The note of the browser shows only while no file is open, so it goes whenever a file is. Add beside the rule `.preview-mode .tree` above:

  ```css
  .preview-mode .browser > .muted.spaced {
    display: none;
  }
  ```

  In the media query `(max-width: 767.98px), (max-height: 559.98px)`, replace the first rule and the comment above it ("The two actions under the preview stay, as they do in the app.") by these two rules. The browser steps aside whole, with the label and the note of the preview, and the line goes with it:

  ```css
    .preview-mode .browser,
    .preview-mode .previewarea > .small.tight,
    .preview-mode .previewarea > .muted.spaced {
      display: none;
    }

    /* No line where the preview stands alone. */
    .preview-mode .previewarea {
      margin: 0;
      padding: 0;
      border-top: 0;
    }
  ```

  The other rules of that query (the back button, the panel's top padding, the shrinking preview) stay. The rule `.preview-mode .muted.spaced { display: none; }` of the query `(min-width: 768px) and (min-height: 560px) and (max-height: 699px)` stays too: it hides the note of the preview on a short split panel.

- [x] In `app.js`:

  In the dictionary `ZH`, delete the line `'Copy path': '复制路径',` and add the translations the menu needs, copied from `frontend/src/i18n/zh.ts`: `Rename`, `Delete`, `Actions`, `Copy relative path`, `Copied.`.

  In `renderFiles()`, first line: `closeRowMenu();`. Delete the block that wraps a row's text in a `.filename` span (from the comment `// A file's name stays on one line` to the end of that `forEach`): the template carries the span now.

  Add the menu, before `// --- delegated actions ---`:

  ```js
  // --- the menu of a file row ---

  let rowMenu = null;

  function closeRowMenu() {
    if (!rowMenu) return;
    rowMenu.menu.remove();
    rowMenu.button.setAttribute('aria-expanded', 'false');
    rowMenu = null;
  }

  // The application's menu: rename, copy relative path and download for a
  // file, delete for both. Rename and delete only say so: the mockup changes
  // no files.
  function openRowMenu(button) {
    closeRowMenu();
    const path = button.closest('.filerow')?.dataset.path ?? '';
    const menu = el('div', 'rowmenu');
    menu.setAttribute('role', 'menu');
    for (const [action, label, danger] of [
      ['rename-entry', 'Rename', false],
      ['copy-relative-path', 'Copy relative path', false],
      ['download', 'Download', false],
      ['delete-entry', 'Delete', true],
    ]) {
      const item = el('button', danger ? 'rowmenuitem danger' : 'rowmenuitem', t(label));
      item.type = 'button';
      item.setAttribute('role', 'menuitem');
      item.dataset.action = action;
      item.dataset.path = path;
      menu.append(item);
    }
    document.body.append(menu);
    // Under the button, right edges together and inside the window; above
    // the button when the window ends below it.
    const box = button.getBoundingClientRect();
    const { width, height } = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(box.right - width, window.innerWidth - width - 8))}px`;
    menu.style.top = `${box.bottom + height + 8 > window.innerHeight ? box.top - height - 4 : box.bottom + 4}px`;
    button.setAttribute('aria-expanded', 'true');
    rowMenu = { menu, button };
  }

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !rowMenu) return;
    const button = rowMenu.button;
    closeRowMenu();
    button.focus();
  });
  ```

  In `actions`, replace `download` and `'copy-path'` by:

  ```js
    'row-menu': (node) => openRowMenu(node),
    download: (node) => {
      const path = node.dataset.path ?? currentPath;
      toast(`${t('Download')} — ${path.split('/').pop()}`);
    },
    'copy-relative-path': (node) => copyPath(node.dataset.path ?? currentPath),
    'rename-entry': () => toast(`${t('Rename')} — demo`),
    'delete-entry': () => toast(`${t('Delete')} — demo`),
  ```

  `copyPath` says "Copied." as the application does:

  ```js
  async function copyPath(path) {
    try {
      await navigator.clipboard.writeText(path);
      toast(`${t('Copied.')} ${path}`);
    } catch {
      toast(path);
    }
  }
  ```

  The delegated click handler closes the menu where it should:

  ```js
  document.addEventListener('click', (event) => {
    const trigger = event.target.closest('[data-action]');
    // A click anywhere else closes the menu of a file row.
    if (!trigger) {
      closeRowMenu();
      return;
    }
    const action = actions[trigger.dataset.action];
    if (!action) return;
    event.preventDefault();
    // An item runs its action and the menu goes with it; the button that
    // opens a menu has opened its own.
    if (trigger.dataset.action !== 'row-menu') closeRowMenu();
    action(trigger);
  });
  ```

- [x] Check by hand in a headless browser (Playwright is installed in the main checkout; `createRequire('/home/nemo/projects/opencode-desk/package.json')('@playwright/test')` loads it): at 1280×800 and 768×650, open `references/clinical-studies.pdf`: the browser and the preview are each half of `#files`, a line runs between them across the panel's width, no button is under the preview, and the page does not scroll as a whole. Open the ⋯ menu of a row: four items in the order above, in English and in Chinese; Escape closes it and the button has focus again; a click elsewhere closes it; Download shows the toast. At 767×650 and 1280×540 the preview stands alone with **Back**, without a line, and the tree is hidden. At 390×844 the same. The console shows no error. Take a screenshot at 1280×800 with the menu open and one at 1280×540, and say where they are.
- [x] Commit: `design: the mockup halves its Files panel and gives file rows a menu`.

---

### Task 5: The documents follow

**Files:**

- Modify: `docs/project/ui_design.md` (§2.1, §4.7, §4.9, §7.1)
- Modify: `docs/project/usage_scenarios.md` (§9)
- Modify: `docs/project/concepts.md` (the entry **Preview**)
- Modify: `docs/project/status.md` (§3)
- Modify: `docs/superpowers/specs/2026-12-06-conversation-progress-and-files-layout-design.md`
- Modify: `docs/superpowers/plans/2026-12-06-files-layout.md`

**Rule to state everywhere:** in a window at least 768 px wide and 560 px high, once a file is open, the file browser and its preview are two regions of equal height, whatever the length of the tree; a line runs between them from one edge of the panel to the other; each region scrolls inside itself. The bounds and the replace layout do not change. The menu of a file row has Rename, Copy relative path, Download and Delete; a folder's has Rename and Delete. Download returns the original file without opening its preview. The preview has no buttons of its own.

**Steps:**

- [x] `ui_design.md`, §2.1, the paragraph that begins "The right panel holds two top-level tabs": replace the sentence from "Inside the Files tab" up to "gives way first." by:

  > Inside the Files tab the panel's body does not scroll as a whole: in a window at least 768 px wide and 560 px high the file browser fills the body and scrolls inside itself until a file is opened, and from then on the browser and the preview are two regions of equal height, divided by a line that runs from one edge of the panel to the other, and each region scrolls inside itself.

- [x] `ui_design.md`, §4.7, the first paragraph: after "so the tree shows many files at once." add:

  > Every row has a menu: rename and delete for a folder; rename, copy relative path, download, and delete for a file. Download returns the original file without opening its preview.

  Replace the sentence from "In a window at least 768 px wide and 560 px high, a preview open beside the tree" up to "without a preview the tree fills the body and scrolls inside itself." by:

  > In a window at least 768 px wide and 560 px high, a preview open beside the tree takes half of the panel's body and the tree the other half, whatever the length of the tree; a line runs between the two regions from one edge of the panel to the other, and each region scrolls inside itself. Without a preview the tree fills the body and scrolls inside itself.

- [x] `ui_design.md`, §4.9, the first paragraph: replace "it takes the lower part of the right panel, beside the file browser: the rest of the panel's body, and never less than 240 px." by:

  > it is the lower half of the right panel's body, beside the file browser, with a line between the two regions.

  Replace "The download action always returns the original file." by:

  > The preview has no buttons of its own: a file is copied and downloaded from the menu of its row (§4.7), and a download always returns the original file.

  Replace "shows "No preview available"; the download action still returns the original file." by:

  > shows "No preview available" and downloads from its row like any other file.

- [x] `ui_design.md`, §7.1: after "Files are referenced by copying their project-relative path and pasting it into a message." add:

  > A file is downloaded from the menu of its row; a folder cannot be downloaded.

- [x] `usage_scenarios.md`, §9: the **Action** line becomes:

  > - **Action:** Open the file from the Files panel and preview it, or pick Download from its row's menu.

  In the **Result** line, replace "Download returns the original `.docx` or slide file, even if conversion fails." by:

  > Download, picked from the file's row, returns the original `.docx` or slide file, even if conversion fails, and needs no preview.

  and replace "In a window at least 768 px wide and 560 px high the preview then opens beside the browser and keeps its place while the browser scrolls;" by:

  > In a window at least 768 px wide and 560 px high the panel is then cut in half: the browser above and the preview below, with a line between them, each scrolling inside itself;

- [x] `concepts.md`, the entry **Preview**: replace "With a file open, the two share the panel in a window at least 768 px wide and 560 px high;" by:

  > With a file open, the two share the panel in a window at least 768 px wide and 560 px high, each taking half;

- [x] `status.md`, §3: add this decision after the last one (the entry of 2026-12-07 that begins "The file browser and the open file share the Files panel"). Keep the style of the entries around it: one bullet, long lines, links relative.

  > - **2026-12-07 — With a file open, the preview and the file browser each take half of the Files panel, and a file downloads from its row's menu.** The owner asked for it on 2026-12-07, after a day with the layout of the night before: the open file was still too small at times, a file should download without opening its preview, the preview and the browser needed a line between them, and the preview's own Copy path and Download buttons were then redundant. In a window at least 768 px wide and 560 px high the Files view is now two regions of equal height once a file is open: the project's name with its actions and the tree above, the preview below, whatever the length of the tree. Before, the tree took its natural height up to half and the preview got the rest, about 40% of the view beside a long list. A line runs between the two regions from one edge of the panel to the other, in the colour of the line under the Files and Status tabs. The menu of a file row gained Download, after Copy relative path and before Delete, and the preview lost its two buttons; Copy relative path was already the same copy. While a download runs a line under the project's name says so, and a failure shows there, where it is always in view, until the next attempt. On a phone the list is hidden while a file is open, so downloading there means going back to the list first. The bounds did not change: under 768 px wide or 560 px high the preview keeps the whole panel with **Back**. Rejected: a divider the user can drag, which costs more to build and was not asked for, and a minimum height for the preview, which the equal halves make unnecessary. The [mockup](../../frontend/design/index.html) shows the same, with a menu on each file row. The design is [of the same day](../superpowers/specs/2026-12-07-files-half-panel-and-row-download-design.md).

- [x] `docs/superpowers/specs/2026-12-06-conversation-progress-and-files-layout-design.md`: under the title, add a note in the style of the plan of that day:

  > **Note of 2026-12-07, later the same day.** The layout rule of this design was replaced at the owner's request: with a file open the file browser and the preview each take half of the panel, a line runs between them, and the preview has no buttons of its own because a file downloads from its row's menu. [The design of that change](2026-12-07-files-half-panel-and-row-download-design.md) and [UI design](../../project/ui_design.md#47-files) hold the rule. The text below is kept as it was written.

- [x] `docs/superpowers/plans/2026-12-06-files-layout.md`: append to the note at its top:

  > Later on 2026-12-07 the rule changed again, at the owner's request: with a file open the browser and the preview each take half of the view and a line runs between them; [the plan of that change](2026-12-07-files-half-panel-and-row-download.md) holds it.

- [x] Search the documents for what is now false: `grep -rn "at most half\|240 px\|Copy path\|gives way" docs README.md` must print only the dated notes and the historical records that say so. Fix any other hit.
- [x] Commit: `docs: the half panel and download from the row's menu`.

---

### Task 6: Merge the three streams and run the whole gates

Done in the main checkout, on `feat/files-half-panel`, after each stream passed its review.

**Steps:**

- [x] App first, as it is: `git merge --ff-only feat/files-half-app`.
- [x] Mockup: `git -C .worktrees/half-mockup rebase feat/files-half-panel`, then `git merge --ff-only feat/files-half-mockup`.
- [x] Documents: the same with `feat/files-half-docs`.
- [x] `bash scripts/check.sh`. **Expected:** exit 0.
- [x] `bash scripts/e2e.sh`. **Expected:** every test passes on both viewports (about eight minutes).
- [x] `bash scripts/e2e-visual.sh`, then look at the captures of the Files view with an open file on both viewports, in `test-output/e2e-visual/`: the two halves, the line, no button under the preview.
- [x] Hold the mockup to the application's rule with a script in the style of `/tmp/opencode/ui-work/browser/mock-files-sync.mjs`, pointed at `frontend/design/index.html`: the halves are equal, the line spans the panel, no button under the preview, the menu on file rows only.
- [ ] Fast-forward `dev`, then deploy with `bash /tmp/opencode/deploy/redeploy.sh <commit>` and run the acceptance check, as the earlier changes of this kind did.

## What proves each of the four requests

| The owner's request | Page tests | Live |
|---|---|---|
| On a PC the open file takes half the height | `with a preview open the browser and the preview each take half the panel and scroll on their own`; `at a desktop viewport 600 px high…` and `…560 px high the two regions stay equal halves` | measured on the deployed site at 1280×800 |
| The file menu gets Download | the four tests of `the row menu's Download`; the no-kind test in `preview.spec.ts` | a download from the menu of a row of a conversation the owner knows |
| A line between the preview and the browser | `a line runs between the two regions from one edge of the panel to the other` | a screenshot |
| The preview loses Copy path and Download | `the preview offers neither Copy path nor Download` | a screenshot |
