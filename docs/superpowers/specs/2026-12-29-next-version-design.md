# Next version: message times, a compact reasoning row, typing that does not slow down, subfolder upload, a full-panel preview, a wider panel, images and Mermaid in Markdown: design

Design for the seven changes the owner recorded on 2026-12-29 (`docs/project/status.md` §3, the entries of that date) and then asked to be built. Each was recorded with the cause or the facts it rests on; this document fixes the choices the records left open.

## Intent

- Every message shows when it was sent.
- A block of the model's reasoning shows only that the model thought and for how long.
- Typing in the composer takes the same time in a long conversation as in a short one.
- A file can be uploaded into a subfolder.
- On a PC an open file takes the whole Files panel, with a button back to the list.
- The right panel can be made wider.
- Markdown shows images, including images in the project, and Mermaid diagrams.

## Decisions

### Message times

- Each message in the transcript shows its time above it: a muted line above a user bubble and above a pending bubble, and, for an agent reply, the time beside the **OpenCode** label at the top of the reply.
- The time is the message's `createdAt`, which is OpenCode's `time.created`: when a user message was sent, when a reply started. It is shown with `formatDateTime` in the browser's time zone, the format the Status view uses.
- A message whose `createdAt` is 0 (a reply the stream created before its snapshot) shows no time, and a turn notice shows none.

### Reasoning as one row

- A finished block of reasoning is one row in the tool row's shape: the tool row's completed mark, the name **Thinking**, and the duration. Its text is not shown and there is no link to it.
- A block that is still running draws nothing, as it does today; the thinking line at the end of the transcript stands for it.
- The backend keeps sending the reasoning text and the contract is unchanged; the interface does not show it.
- `frontend/src/utils/words.ts` and its test go when nothing else uses them, and so do the **Show all** and **Show less** strings.

### Typing independent of the conversation's length

- `MessageItem` and `Transcript` are wrapped in `React.memo`, so a draft change re-renders neither. Their props are already referentially stable across a draft change: the store's `byId` entry, its `messages`, `pending`, and `forms` arrays, and the reply callback are the same objects.
- Each message item gets `content-visibility: auto` with `contain-intrinsic-size`, so the browser lays out and paints only the window near the viewport. No paging control and no scroll arithmetic: every message stays in the document, in order, with its own address.
- The measurement that found the cause is rerun after the change: one keystroke must take about as long with 1,200 messages as on an empty page.
- Known limit: opening a long conversation still renders every message once, which the windowing does not change.

### Upload to a subfolder

- A folder row's Actions menu gains **Upload here** as its first item. It opens the same file picker as the Upload button, and the chosen files go to that folder. The Upload button at the top keeps uploading to the project root.
- The backend takes the folder in `?path=` already; no backend change.
- New folder stays at the project root.

### The open file takes the whole panel

- With a file open, in every layout, the Files panel shows the file alone: the browser region and the line between the regions are hidden, the preview fills the panel and scrolls inside itself, and the preview's header shows **Back to files**.
- Without a file open nothing changes on a PC: the tree fills the panel. In a window under 768 px wide or under 560 px high nothing changes at all.
- The open file keeps its own address, and **Back to files** returns to the list's address.

### A wider right panel

- `PANEL_MAX_WIDTH` goes from 560 to 1200.
- The panel never takes more of the window than leaves the conversation 360 px: its width is the smaller of the stored width and the window width minus the sidebar's width minus 360 px. The panel slot applies that with CSS, and the drag handle applies the same bound in JavaScript, so the stored width never exceeds it. A collapsed sidebar counts as 0.
- The default (320) and the minimum (240) do not change.

### Images and Mermaid in Markdown

- `Markdown` takes an optional project context: the project and the folder, project-relative, that relative image paths are resolved against. A file preview passes the Markdown file's folder; the transcript passes the project root. Without a context a relative image shows its alternative text.
- A relative image source is resolved inside the project (`.` and `..` segments are applied, and a path that leaves the project shows the alternative text), fetched through `files/raw` with the bearer token, and shown from an object URL that is released when the image goes away. `http` and `https` images are shown as they are today. Every other scheme stays blocked by the sanitizer.
- An image that cannot be fetched shows its alternative text, or its file name when it has none.
- A fenced code block with the language `mermaid` is rendered as a diagram in the browser with the `mermaid` package, loaded on demand so that it stays out of the main bundle, at its strict security level. A block that fails to render shows its code, as today.
- One renderer serves agent replies and `.md` previews, so both get this.

## Non-goals

- A new folder inside a subfolder, a virtualized file tree, a changed default panel width, a contract change, and showing the reasoning text again.

## Constraints

- Interface text lives in `frontend/src/i18n/en.ts` and `zh.ts`, the same keys in both. The only new key is **Upload here**.
- The page's Content Security Policy is unchanged: it already allows `blob:` images and inline styles.
- The UI specification, the other documents, and the mockup change with the interface.
- Nothing is deployed by this work, and nothing is pushed or merged to `main`.

## Left to the builder

- The exact spacing and colour of the time line, within the transcript's existing styles.
- The estimate `contain-intrinsic-size` starts from.
- How the mockup shows the time, the reasoning row, the full-panel preview, and the folder menu's new item.

## Verification

- `bash scripts/check.sh` and `bash scripts/e2e.sh` on the combined branch.
- The typing measurement, rerun with the script that found the cause.
- Screenshots of a conversation with a time line and a reasoning row, and of the Files panel with a file open on a PC and on a phone, inspected by eye.
