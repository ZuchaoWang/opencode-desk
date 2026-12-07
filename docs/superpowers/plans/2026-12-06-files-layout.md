# Files view layout implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

> **Note of 2026-12-07, after the plan was carried out.** The plan is kept as it was written; two of its statements were corrected afterwards, and [UI design](../../project/ui_design.md#47-files) and the decision of that day in [Status](../../project/status.md#3-decisions) hold the rule. The file browser has no minimum height: the "120 px" below was a cap, written in the style sheet as `max-height: max(50%, 120px)`, never a minimum, and the sixth acceptance run looked for it in vain. Where the height runs out the browser gives way first. And the browser and the open file share the panel only in a window at least 768 px wide and 560 px high; in every other window the open file has the panel to itself, with **Back**, because in a window 375 px high the split left it 24 px and put a PDF's page buttons below the window. Later on 2026-12-07 the rule changed again, at the owner's request: with a file open the browser and the preview each take half of the view and a line runs between them; [the plan of that change](2026-12-07-files-half-panel-and-row-download.md) holds it.

**Goal:** The Files view shows more files in the same space, keeps the open file in a fixed area beside the browser, and keeps the PDF page buttons in view.

**Architecture:** Layout only, in the Files view's components and their CSS modules. The side panel's body stops scrolling as a whole on desktop: the file browser and the preview become two regions that each scroll inside themselves. The PDF pager sticks to the bottom of the preview's scroll area. Mobile keeps its behaviour, where a preview replaces the browser.

**Tech Stack:** React, Mantine theme tokens, CSS modules (`frontend/src/styles/files.module.css`, `side-panel.module.css`), Playwright.

**Spec:** `docs/superpowers/specs/2026-12-06-conversation-progress-and-files-layout-design.md`

## Global Constraints

- Use Mantine's theme and the existing CSS tokens (`--desk-ink`, `--desk-muted`, `--desk-line`, `--desk-bg-soft`, …). No new colour values.
- Tests first: each task writes its failing test, watches it fail, then implements.
- `bash scripts/check.sh` passes before every commit; `bash scripts/e2e.sh` passes before the last commit.
- Do not change behaviour that this plan does not name: upload, new folder, rename, delete, copy path, download, the mobile swap of browser and preview.
- Existing tests stay valid: `markdown.spec.ts` and `composer-behavior.spec.ts` measure positions in the transcript and the composer; `preview.spec.ts` measures the CSV table's own scroll and the image's size.
- Do not edit `docs/` or `frontend/design/` in this plan. The notes file of Task 4 is where the documentation and mockup changes are written down.
- Do not reformat files the task does not change. Files are `kebab-case`.

## Review Focus

1. A preview opened from a tree that was scrolled down: the tree keeps its scroll position, the preview is not scrolled out of view. (Task 2)
2. The panel at a short viewport height (desktop 1280×600): the tree keeps a usable minimum height of about 120 px and the preview the rest. (Task 2)
3. A long file name: the row stays one line with an ellipsis; the row height does not grow. (Task 1)
4. A PDF whose page is shorter than the preview area: the pager sits right under the page, not floating in the middle. (Task 3)
5. Mobile (390×844): the preview still replaces the browser, the back button is reachable, and the pager is visible without scrolling. (Task 3)

---

### Task 1: Compact rows

**Files:**
- Modify: `frontend/src/styles/files.module.css` (the tree row rules: padding, min-height, gaps)
- Test: `frontend/tests/e2e-textual/files.spec.ts`

**Interfaces:** none.

- [ ] **Step 1: Write the failing test**

```ts
test("file rows are compact: one row is at most 30 px high", async ({ page }) => {
  // seed 30 files in the project; open the Files view
  const rows = page.locator('[class*="rowMain"]');
  const first = await rows.first().boundingBox();
  expect(first!.height).toBeLessThanOrEqual(30);
  const heights = await Promise.all((await rows.all()).slice(0, 20).map((row) => row.boundingBox()));
  const total = heights.reduce((sum, box) => sum + box!.height, 0);
  expect(total).toBeLessThanOrEqual(640); // 20 rows in 32 px each, gaps included
});
```

- [ ] **Step 2: Run and watch it fail**

Run: `bash scripts/e2e.sh files.spec`
Expected: FAIL — the row is about 38 px high.

- [ ] **Step 3: Implement.** A row is at most 30 px high: about 3 px of padding above and below a single line, the gap between rows 2 px or less, the name on one line with an ellipsis. The size label stays on the row. Font sizes do not grow.

- [ ] **Step 4: Run `bash scripts/e2e.sh files.spec preview.spec mobile`** — Expected: PASS.

- [ ] **Step 5: Commit**: `fix(files): compact file rows`

### Task 2: A fixed area for the open file

**Files:**
- Modify: `frontend/src/pages/conversation/files-view.tsx`, `frontend/src/pages/conversation/preview-view.tsx`
- Modify: `frontend/src/styles/files.module.css`, `frontend/src/styles/side-panel.module.css`
- Test: `frontend/tests/e2e-textual/preview.spec.ts`

**Interfaces:** none. Class names that tests already match stay: `previewBox`, `previewBody`, `row`, `rowName`, `rowMain`.

- [ ] **Step 1: Write the failing test**

```ts
test("with a preview open the browser takes at most half the panel and the two scroll on their own", async ({ page }) => {
  // seed 40 files; open a text file's preview at the desktop viewport
  const tree = page.locator('[class*="treeScroll"]');      // name the new scroll regions
  const preview = page.locator('[class*="previewBody"]');
  const panel = page.locator('[class*="body"]');           // the side panel's body
  const [t, p, b] = await Promise.all([tree.boundingBox(), preview.boundingBox(), panel.boundingBox()]);
  expect(t!.height).toBeLessThanOrEqual(b!.height * 0.5 + 1);
  expect(p!.y).toBeGreaterThanOrEqual(t!.y + t!.height - 1);
  expect(p!.y + p!.height).toBeLessThanOrEqual(b!.y + b!.height + 1);
  expect(await tree.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  // scroll the tree to its end: the preview does not move
  await tree.evaluate((el) => { el.scrollTop = el.scrollHeight; });
  expect((await preview.boundingBox())!.y).toBe(p!.y);
  // close the preview (go back to the tree): the tree takes the whole panel
});
```

- [ ] **Step 2: Run and watch it fail** — Run: `bash scripts/e2e.sh preview.spec` — Expected: FAIL — no scroll region for the tree; the preview is below the whole tree.

- [ ] **Step 3: Implement.** On desktop the side panel's body is a column that does not scroll. It holds, in order: the title row (project name, Upload, New folder), the tree region, and the preview section when a file is open.
  - Without a preview the tree region fills the body and scrolls inside.
  - With a preview the tree region is at most 50 % of the body's height (and never less than 120 px) and scrolls inside; the preview section fills the rest, `min-height: 0`, with the preview's body scrolling inside.
  - Mobile is unchanged.
  Give the tree's scroll region a class that contains `treeScroll`, or tell the reviewer which existing class plays that part.

- [ ] **Step 4: Run `bash scripts/e2e.sh preview.spec files.spec mobile address-switch markdown`** — Expected: PASS.

- [ ] **Step 5: Commit**: `fix(files): keep the open file in a fixed area beside the browser`

### Task 3: PDF page buttons always in view

**Files:**
- Modify: `frontend/src/components_reusable/pdf-document.tsx`, `frontend/src/styles/files.module.css`
- Test: `frontend/tests/e2e-textual/preview.spec.ts`, `frontend/tests/e2e-textual/mobile/mobile.spec.ts`
- Modify: `frontend/tests/e2e-visual/capture.ts` (a `preview-pdf` capture)

**Interfaces:** none.

- [ ] **Step 1: Write the failing tests**

```ts
test("the PDF page buttons stay in view while a tall page scrolls", async ({ page }) => {
  // open the three-page PDF; the page must be taller than the preview body (assert it: canvas height > body height)
  const body = page.locator('[class*="previewBody"]');
  const next = page.getByRole("button", { name: "Next page" });
  const visible = async () => {
    const [b, n] = await Promise.all([body.boundingBox(), next.boundingBox()]);
    return n!.y >= b!.y - 1 && n!.y + n!.height <= b!.y + b!.height + 1;
  };
  expect(await visible()).toBe(true);
  await body.evaluate((el) => { el.scrollTop = el.scrollHeight / 2; });
  expect(await visible()).toBe(true);
  await next.click();
  expect(page.getByText("Page 2 of 3")).toBeVisible();
});
```
Use the button's accessible name as the component gives it; read it from `pdf-document.tsx` and `en.ts`.

- [ ] **Step 2: Run and watch them fail** — Expected: FAIL — the pager is below the fold at scroll position 0.

- [ ] **Step 3: Implement.** The pager (`‹`, `Page n of N`, `›`) is the last element of the preview's scroll area with `position: sticky; bottom: 0` and the panel's background, so it is in view at every scroll position and sits right under a short page. When `Prev`/`Next` is disabled it stays visible.

- [ ] **Step 4: Add the `preview-pdf` capture** in `capture.ts`, after `preview-csv`, and run `bash scripts/e2e-visual.sh` — Expected: the PNG shows the split panel with the pager in view. Look at the two PNGs (desktop and mobile) yourself.

- [ ] **Step 5: Run `bash scripts/e2e.sh`** — Expected: PASS.

- [ ] **Step 6: Commit**: `fix(files): keep the PDF page buttons in view`

### Task 4: Notes for the documentation and the mockup

**Files:**
- Create: `/tmp/opencode/ui-work/notes-files-layout.md`

- [ ] **Step 1: Write the notes.** Another worker changes `docs/` and `frontend/design/` from them. For each of the three changes give:
  - the final numbers (row height and padding, the tree region's share and minimum, the pager's position rule);
  - the sentences to change, each with file, line and the new sentence: `docs/project/ui_design.md` §2.1 (right panel), §4.7 (Files), §4.9 (File preview), §7.1 (Files); `docs/project/concepts.md` where the Files panel and the preview are described;
  - where the mockup shows the same thing (`frontend/design/index.html`, `styles.css`, `app.js`: file and line) and what it should show instead.
- [ ] **Step 2: No commit** (the file is outside the repository).
