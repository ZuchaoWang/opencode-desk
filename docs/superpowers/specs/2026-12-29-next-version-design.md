# Next version: message times, a compact reasoning row, typing that does not slow down, subfolder upload, a full-panel preview, a wider panel, images and Mermaid in Markdown: design

Design for the seven changes the owner recorded on 2026-12-29 (`docs/project/status.md` §3, the entries of that date) and then asked to be built. Each was recorded with the cause or the facts it rests on; this document fixes the choices the records left open. It was reviewed against the code before the build, and the review's findings are folded in. The built diff was then reviewed as a whole by an independent reviewer; that review found no blocker, and its findings were fixed by the lane that wrote the code and are described here.

## Intent

- Every message shows when it was sent.
- A block of the model's reasoning shows only that the model thought and for how long.
- Typing in the composer takes the same time in a long conversation as in a short one.
- A file can be uploaded into a subfolder.
- On a PC an open file takes the whole Files panel, with a button back to the list.
- The right panel can be made wider.
- Markdown shows images that are in the project, and Mermaid diagrams.

## Decisions

### Message times

- Each message in the transcript shows its time above it: a muted line before a user bubble and before a pending bubble, and, for an agent reply, the time beside the **OpenCode** label at the top of the reply.
- The line is a sibling before the bubble, never inside it, so a bubble's text and the selectors that find it do not change. A `<time>` element with tabular numerals carries it.
- The time is the message's `createdAt`, which is OpenCode's `time.created`: when a user message was sent, when a reply started. It is shown with `formatDateTime` in the browser's time zone, the format the Status view uses.
- A message whose `createdAt` is 0 (a reply the stream created before its snapshot) shows no time, and a turn notice shows none.
- The long-conversation fixture's seeded messages get recent timestamps, so the view and its screenshots do not show 1970.

### Reasoning as one row

- A block of reasoning is one row in the tool row's shape: the tool row's completed mark, the name **Thinking**, and the duration. Its text is not shown and there is no link to it.
- The row appears when the block's text is not empty and the block is not still running in a streaming reply, as today. The duration is shown when the block has a completion time; a block that never completed shows the name alone, with no mark.
- The row keeps `data-reasoning` and takes no `data-status`, which the tool rows own.
- The backend keeps sending the reasoning text and the contract is unchanged; the interface does not show it.
- `frontend/src/utils/words.ts` and its test go, and so do the **Show all**, **Show less**, and **Thinking · {duration}** strings in both languages. **Thinking** and **Thinking… {duration}** stay.

### Typing independent of the conversation's length

- `MessageItem` and `Transcript` are wrapped in `React.memo`, so a draft change re-renders neither. Their props are referentially stable across a draft change for a saved conversation: the store's `byId` entry, its `messages`, `pending`, and `forms` arrays, and the reply callback are the same objects. New Chat passes module-level empty arrays instead of fresh literals, so the memo holds there too.
- No windowing is built. Rendering a window of the transcript was considered and left out: `content-visibility` makes the scroll height an estimate that changes while the user reads, and this codebase has already had to replace the browser's scroll anchoring once. The measured cost was React rendering and Markdown parsing, which the memo removes.
- Each message also carries `contain: paint`, so that a keystroke repaints the composer and not the messages that are out of view. Paint containment changes neither layout nor scroll height. It was added after the memo, because with the memo alone the time to the next frame at 1,200 messages was still noticeably above an empty page's. A focus ring inside a message is drawn inside its element's box, so containment cannot clip it at the message's edge.
- The transcript re-pins itself to the bottom when its scroll box or its content changes size, not only when it renders: with the memo a draft keystroke no longer re-renders it, and an image or a diagram can finish loading after the last render.
- The measurement that found the cause is rerun after the change: one keystroke must take about as long with 1,200 messages as on an empty page.
- Known limit: opening a long conversation still renders every message once.

### Upload to a subfolder

- A folder row's Actions menu gains **Upload here** as its first item, before Rename and Delete. It opens the same file picker as the Upload button, and the chosen files go to that folder. The Upload button at the top keeps uploading to the project root.
- The Files view keeps the target folder in a ref: the Upload button sets it to the root, **Upload here** sets it to the row's path, each right before it opens the picker, and the target is cleared when the picker answers or is cancelled. Both share the view's `uploading` state and its error line, and **Upload here** is disabled while an upload runs. While an upload runs the Upload button reads **Uploading…** and is disabled, and so is every **Upload here**; there is no separate progress line, so with a file open on a PC the panel shows nothing of an upload in progress.
- The backend takes the folder in `?path=` already; no backend change. New folder stays at the project root.

### The open file takes the whole panel on a PC

- With a file open in the desktop layout (a window at least 768 px wide and 560 px high), the Files panel shows the file alone: the tree and the project's name are hidden (the line between the regions and the visible "File preview" label are gone from the code), the preview fills the panel and scrolls inside itself, and the preview's header shows **Back to files** as an arrow with its label; in a narrower or shorter window the control is the arrow alone, under the same accessible name.
- Without a file open nothing changes on a PC: the tree fills the panel. In a narrower or shorter window nothing changes at all; the tree is already hidden there and the preview takes its natural height.
- The open file keeps its own address, and **Back to files** returns to the list's address. Renaming, deleting, and uploading are done from the list, so they need **Back to files** first.
- The lines that report an upload or a download live in the browser region. With a file open on a PC they are shown above the preview as well, so a failure that arrives while a file is open is not hidden.
- When a preview opens, keyboard focus moves to its **Back to files** button unless the focus is in the composer, which the composer form marks with `data-composer`, so the row that was clicked and is now hidden does not take the focus with it.
- The mockup, the UI design (§4.7), and the page tests that hold the two halves change with the interface.

### A wider right panel

- `PANEL_MAX_WIDTH` goes from 560 to 1200. The default (320) and the minimum (240) do not change.
- One pure helper computes what the panel may take in the desktop layout: the smaller of 1200 and the window width minus the sidebar's width (0 when it is collapsed) minus 360 px for the conversation minus the resize handles between them (5 px for the panel's, and 5 px more for the sidebar's when it is expanded; the two 1 px borders are inside the widths); never less than the 240 minimum, which wins when the window is too narrow for both. The helper returns the effective width and the effective maximum for a stored width.
- The shell sets the panel's width from the helper and recomputes it when the window changes size. The drag handle starts from the effective width, stops at the effective maximum, and reports both in its ARIA values. A window that changes size during a drag is not followed by that drag: the handle keeps the maximum it started with, the rendered width is clamped all the same, and the next drag starts from the new maximum.
- The stored width is the user's preferred width, kept in the browser and clamped to 240–1200. The rendered width is the smaller of it and what the window allows, so a width stored on a large window is not lost when the window shrinks.
- In a window under 768 px wide the panel's width is the layout's own, as today.

### Images and Mermaid in Markdown

- `Markdown` takes two optional primitives: the project and the folder, project-relative, that relative image paths are resolved against. A file preview passes the Markdown file's folder; the transcript passes the project root. Without a project a relative image shows its alternative text.
- A relative image source is resolved inside the project and fetched through `files/raw` with the bearer token, then shown from an object URL that is released when the image goes away, the way the image file preview does. A rejected token ends the session. An image that cannot be fetched shows its alternative text, or its file name when it has none, and the same text holds the place while the image loads.
- The bytes go through one reference-counted cache, keyed by the project, the path and the file's revision as the media preview watches it: one fetch serves every reference shown at the time, an entry is dropped when its last reference goes away, so a Markdown file reopened after its image was replaced fetches the new bytes, and a change of token clears every entry. The preview still shows the file as it is now.
- Resolution rules: a leading `/` means the project root; `.` and `..` segments are applied and a path that leaves the project is refused; a query string and a fragment are dropped; percent-encoding is decoded; a backslash, an empty source, and a protocol-relative source (`//host/…`) are refused.
- Remote `http` and `https` images stay blocked by the page's Content Security Policy, exactly as today: the markup passes the sanitizer and the browser refuses the load. Every other scheme stays blocked by the sanitizer. The policy does not change.
- A fenced code block with the language `mermaid` is rendered as a diagram in the browser with the `mermaid` package (13.0.0), loaded on demand so that it stays out of the main bundle, at its strict security level. `mermaid.render` answers an SVG string that the component injects itself; that string does not pass through the Markdown sanitizer, and the diagram's safety rests on Mermaid's strict level and the page's policy, which allows no inline script. Each diagram renders under an id of its own, and a block whose text keeps changing waits 300 ms before it renders, so a streaming reply does not render a diagram per piece. A block that is being drawn or that fails to draw shows its code, as a failed block did before, so a block in a streaming reply never vanishes; the diagram replaces the code when it is ready.
- Images and diagrams in a preview are limited to the preview's width.
- One renderer serves agent replies and `.md` previews, so both get this.

## Non-goals

- A new folder inside a subfolder, a virtualized transcript or file tree, a changed default panel width, a contract change, showing the reasoning text again, and loading remote images.

## Constraints

- Interface text lives in `frontend/src/i18n/en.ts` and `zh.ts`, the same keys in both. The only new key is **Upload here**; **Show all**, **Show less**, and **Thinking · {duration}** go.
- The page's Content Security Policy is unchanged.
- The UI specification, the other documents, `AGENTS.md`, and the mockup change with the interface.
- Nothing is deployed by this work, and nothing is pushed or merged to `main`.

## Left to the builder

- The exact spacing and colour of the time line, within the transcript's existing styles.
- How the mockup shows the time, the reasoning row, the full-panel preview, and the folder menu's new item.

## Verification

- `bash scripts/check.sh` and the whole `bash scripts/e2e.sh` on the combined branch. The existing page tests that hold the two halves, the reasoning text, the folder menu's items, the pending bubble's text, and the panel's 560 maximum are rewritten, not skipped.
- At least one new end-to-end test per change: the time line and the absent time for a reply without one; the reasoning row without text; an upload through a nested folder's menu; the full-panel preview on a PC and the state line above it; the panel at its new maximum and its cap in a narrow window; a project image in a Markdown preview and in a reply; a Mermaid block that renders and one that fails.
- Unit tests for the panel width helper and the relative-path resolver.
- The typing measurement, rerun with the script that found the cause.
- Screenshots of a conversation with a time line and a reasoning row, and of the Files panel with a file open on a PC and on a phone, inspected by eye.
