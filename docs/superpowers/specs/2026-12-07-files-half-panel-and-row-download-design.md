# Files panel: half for the open file, download from the row's menu: design

Short design for the changes requested on 2026-12-07 after using the deployed Desk: on a desktop the preview of an open file is sometimes too small; a file should be downloadable without opening its preview; the preview and the file browser need a line between them; and the preview's own Copy path and Download buttons are then redundant. The owner approved the design in conversation the same day.

## Intent

With a file open on a desktop, the file gets half of the Files panel, whatever the length of the file list, and a user can download a file from the list without opening it.

## Findings the design rests on

- In the split layout (a window at least 768 px wide and 560 px high) the tree takes its natural height up to half of the panel's body and the preview section takes the rest, never less than 240 px. The project name row, the "File preview" label and the note are taken out before the split, so beside a long list the preview gets about 40% of the body. In a short window it stays at 240 px, of which the file has about 140 px under its header and its two buttons.
- The menu of a file row (its ⋯ button) has Rename, Copy relative path and Delete. Its Copy relative path does what the preview's Copy path does: both copy the project-relative path.
- A download needs the bearer token, which a plain link cannot carry. The preview fetches the raw route with `download=1` as a blob and hands it to the browser through an anchor that carries the file's name.
- The app has no toast system. The Files view reports a failed upload in a line under the project name, and a copied path in a line at the end of the tree.

## Goals

- With a file open in the split layout, the browser region and the preview region each take half of the Files view's height.
- A line separates the two regions, across the panel's full width.
- The menu of a file row has Download, which downloads the file without opening its preview, also for a file that has no preview.
- The preview shows no Copy path button and no Download button.

## Non-goals

- Downloading a folder.
- A divider the user can drag.
- The progress of a download, beyond the words "Downloading…".
- Any change to the layout of a window under 768 px wide or under 560 px high, where the preview has the panel to itself with **Back**. (One change came after the eleventh acceptance run: there the lines that report an upload or a download stay at the top of the panel, and nothing else of those layouts moved.)

## Constraints

- In the split layout the panel's body does not scroll as a whole: each region
  scrolls inside itself. In a narrower or shorter window, without a preview,
  the whole view scrolls in the panel when the list overflows, the project's
  name included, and a short list keeps the height of its rows (§4.7 of the
  UI design).
- Interface text lives in `frontend/src/i18n/en.ts` and `zh.ts`, the same keys in both. This design needs no new text.
- The UI specification, the other documents, and the mockup change together with the interface.

## Approaches

Splitting the panel. Three ways were considered. Keep "tree first, preview gets the rest" and only move the title, the label and the note out of the count: the preview would still shrink beside a long list, which is the fault reported. Two regions of equal height, each a column that scrolls inside itself: chosen, because the preview is half in every case; a short list leaves the rest of its half empty. A divider the user can drag: more to build, and it was not asked for.

Download from the menu. A plain link to the raw route with the `download` attribute cannot carry the token. The fetch of the preview, moved into a shared function and called from the menu, is chosen.

Where the download's state shows. A line at the end of the tree, where "Copied." shows, can be out of view in a long list. A line under the project name, where a failed upload shows, is always in view: chosen. Corrected after the eleventh acceptance run: in the two layouts where the panel scrolls the whole view the line left the screen with a long list; it stays at the top of the panel there. A further correction, on 2026-12-08, after the live site showed the rows moving by the line's height where an open folder's row crossed the panel's top edge: the tree keeps its place itself.

## Decisions

- The Files view has two regions. The browser region holds the project name row, the upload error, the download state and the tree; the preview region holds the label, the preview box and the note. With a file open in the split layout each region takes exactly half of the view's height; without a file the browser region fills the view there. In a narrower or shorter window without a preview the whole view scrolls in the panel, as the UI design says.
- The line is an element of its own between the two regions, 1 px high, in the panel's line colour, from one edge of the panel to the other, like the line under the Files and Status tabs. Neither region carries a border or padding of its own: the browser would add them to that region's share, and the halves would differ. The panel's padding becomes a custom property so that the Files view can reach the edges.
- The bounds do not change. The two regions share the panel only from 768 px wide and 560 px high; in a narrower or shorter window the preview has the panel to itself with **Back**, and from 560 to 699 px high the note is hidden.
- The tree keeps its place when a line under the project's name appears, changes or goes away. In the two layouts where the panel scrolls the whole view, the view scrolls the panel by the height the line adds or removes — the rule a browser's own scroll anchoring follows; where the project's name is in view the line pushes the tree down under it instead. The view scrolls rather than leaving it to the browser: Chromium dropped the adjustment where the box it anchored on was a folder's chevron that had a change of its own since it was last laid out, and Safari has no scroll anchoring.
- The menu of a file row gains Download, after Copy relative path and before Delete, for files only. It uses the fetch the preview used and hands the browser the file under its name. While a download runs, a line under the project name says "Downloading…"; when one fails, that line holds the sentence the preview showed, and it goes at the next attempt. A rejected token ends the session, as everywhere else.
- The preview loses its row of actions in both layouts. The menu's Copy relative path stays the way to copy a path. On a phone the list is hidden while a file is open, so downloading there means going back to the list first.
- The mockup shows the same: two regions with the line between them, a menu on each file row, and no buttons under the preview.
- UI design (§2.1, §4.7, §4.9), the walkthrough in §9 of the usage scenarios, the glossary's entry for the preview, and a dated decision in Status change with the interface. The spec and the plan of 2026-12-06 are kept as written and get a dated note.
- The change is part of the image, so it is deployed after the gates, and the acceptance check judges the site that runs.

## Left to the builder

- The distance between the end of the tree's scroll area and the line, and between the line and the label.
- The sizes a page test measures to show that the halves are equal and the line reaches both edges.
- How the mockup opens and closes the row's menu.

## Correction of 2026-12-07, during the build

The line was first written down as the preview region's top border, with the space below it as that region's padding. Chromium adds a region's own border and padding on top of its share, so the preview region came out 9 px taller than the browser. The line is an element between the two plain regions instead, as the decision above now says, and each region is exactly half.
