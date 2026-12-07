# Conversation progress and Files layout: design

> **Note of 2026-12-07, later the same day.** The layout rule of this design was replaced at the owner's request: with a file open the file browser and the preview each take half of the panel, a line runs between them, and the preview has no buttons of its own because a file downloads from its row's menu. [The design of that change](2026-12-07-files-half-panel-and-row-download-design.md) and [UI design](../../project/ui_design.md#47-files) hold the rule. The text below is kept as it was written.

Short design for the changes requested on 2026-12-06 after using the deployed Desk: a lost-looking prompt, no visible progress during a turn, hidden reasoning, a Files view that shows few files and hides the open file, PDF page buttons below the fold, and no activity times in the Status panel. It is carried by three plans:

- [Read every page of a conversation](../plans/2026-12-06-message-pages.md)
- [Files view layout](../plans/2026-12-06-files-layout.md)
- [Thinking line, reasoning blocks, activity times](../plans/2026-12-06-conversation-progress.md)

## Intent

A person who sends a prompt must see that the agent is working and how long it has been working, and after a reload the conversation must show everything that was sent and done. The Files view must show enough files to choose from and keep the open file in view.

## Findings the design rests on

- Desk read one page of a conversation's messages. The pinned OpenCode server answers 50 messages by default and 200 at most per request, and the next page is asked for with the server's own `cursor.next`. A conversation of 108 stored messages showed 48. Nothing was lost; the read stopped early.
- In the turn that was reported, the first tool call began 79 seconds after the prompt. Desk shows nothing while the model works before its first visible output.
- The native server stores each block of reasoning as a part `{ type: "reasoning", text, time: { created, completed } }` and sends it with the message at every tool, text, and step boundary Desk already listens to. No new event subscription is needed.
- Claude Code, ChatGPT, and the common agent-interface pattern all show one line with the current activity and a running time while the model works, and a finished thinking block as one muted line with its duration that can be expanded.

## Goals

- A conversation opens whole after a reload, whatever its length.
- While a turn runs and nothing else can be shown, the transcript says `Thinking… 23.0s`.
- Each block of reasoning is shown where it ran, muted, as its first 100 words followed by `…`, with a link to the whole text.
- The Status panel shows the first and the last activity of the conversation.
- The file browser is compact, takes at most half the panel when a file is open, and the PDF page buttons stay visible.

## Non-goals

- Streaming reasoning word by word. A block appears when it ends.
- Tool arguments and tool output. They stay out of the contract.
- A zoom control or a page overview for PDFs.

## Constraints

- Native OpenCode through its HTTP API only; no state of a conversation is kept outside OpenCode.
- Interface text in `frontend/src/i18n/en.ts` and `zh.ts`, the same keys in both.
- The UI specification, the other documents, and the mockup change together with the interface.

## Approaches

Reading a conversation. Three ways were considered: ask for 200 messages once, which only moves the limit; read from the newest end and keep a fixed number, which hides old history; follow the server's cursor to the end. The last is chosen: the history is whole, and the cost is one request per 200 messages. A conversation above 500 full pages fails to open instead of opening incomplete, because an incomplete history is the fault being removed.

Showing progress. The line can be driven by new events from the backend, or derived in the browser from what it already holds: the turn's state, the tool parts, the parts of the last reply, and the time of the last text piece. The derived way is chosen. It needs no new event, and it also holds after a reload, where the page has the stored parts.

Showing reasoning. The backend can forward reasoning as it streams, or pass each stored part with the message. Passing the stored part is chosen: it reuses the `message.updated` path and its mid-turn copy, and the text arrives complete.

## Decisions

- The contract gains a message part `{ type: "reasoning", text, startedAt, completedAt }` and, on a conversation record, `createdAt` and `updatedAt`.
- The thinking line appears after one second of a phase that shows nothing, and its time counts from the start of that phase: the turn's start, the end of the last tool call, the start of the running reasoning, or the last text piece.
- A reasoning block that has not ended is not drawn as a block; the thinking line stands for it.
- The mock OpenCode server pages messages like the pinned server and has a scripted reasoning step, so the tests meet the same conditions as the deployed system.
- Showing reasoning replaces the rule that reasoning is never shown. The owner decided this on 2026-12-06.
