# Status: Git repository and automations; video and audio previews: design

Short design for the changes the owner asked for on 2026-12-20, after asking what the file preview supports and what the Status view could show. The owner approved the scope in conversation the same day: all Git information for the project root, automations shown read-only (no prompt or command inspection, no controls), and native video and audio playback in the preview. The Status order is Activity, Git repository, Primary agent, Subagents, Automations.

## Intent

- The Status view says whether the project root has a Git repository with a remote, and what its state is.
- The Status view lists the project's automations with their schedule and run history, without letting the user change them.
- The file preview plays common video and audio formats in the browser.

## Findings the design rests on

- The preview fetches a file's bytes with the bearer token and shows them from a blob URL. The page's Content Security Policy has `img-src 'self' data: blob:` and no `media-src`, so a blob URL for a video or an audio element is refused until the policy names it.
- A plain `<video src>` cannot carry the bearer token, so media is fetched whole, like images and PDFs are today. Seeking, volume and fullscreen work on the blob; streaming over HTTP ranges would need a new way to authenticate a media request and is not part of this change.
- The Git snapshot runs every command in a private repository with a fixed configuration, confined by Landlock to the project as read-only. The project's own configuration, hooks, refs and logs are never read by a snapshot command. The Git summary keeps that boundary: Desk reads what it can through descriptors it opened itself, and Git is asked only for objects and work-tree state.
- OpenCode 2.4.3 lists automations on `GET /api/experimental/automation?directory=…` with name, status, trigger, time zone, action kind, next due time, last run time and outcome, run count, expiry, creating session and timestamps. The endpoint is experimental and sends no events, so the view refreshes by asking again.
- Checked on 2026-12-20 on a throwaway server of the deployed image: the endpoint answers `200 { data: [] }` for a directory it does not know, a record's times are epoch milliseconds, and `expires`, `lastRunAt` and `lastOutcome` are absent while unset. Three records created there passed the backend's schema.
- The deployed image runs Git 2.39.5. On 2026-12-20 twelve fixture repositories (unborn, detached, a conflict, intent-to-add, two remote addresses, a custom fetch mapping, a hostile configuration, packed refs) read the same on the host's Git 2.53 and on the image's Git 2.39.5, and no planted hook, filter or fsmonitor ran.
- The end-to-end browser is Playwright's headless shell (Chromium 159), which decodes H.264 in MP4 and MP3. Playback is verified there with a real MP4 (H.264), a real MP3, WebM (VP9) and WAV. AAC was not decoded in a test, and the other formats share the same code path.

## Goals

- Status shows, for the project root: every remote repository (name and link), the current branch, the upstream branch, ahead and behind counts, uncommitted changes, and the latest commit with its time.
- Status shows each automation's name, status, trigger, time zone, action kind, next run, last run and outcome, run count, expiry, creating conversation, and creation and update times.
- The preview plays video and audio the browser can decode, with the browser's own controls, and says so when it cannot.
- No new durable state: Git facts come from Git and automation facts from OpenCode at the time of the request.

## Non-goals

- Fetching from, pushing to, or otherwise managing a remote; the summary is read-only and never contacts the network.
- Creating, pausing, resuming or deleting automations, or showing what an automation sends or runs.
- Streaming media with HTTP range requests, transcoding, or thumbnails.
- Video or audio formats no current browser decodes (AVI, MPEG-1, WMA and the like).

## Constraints

- The interface shows tool name, status and duration only, and never raw arguments or output. An automation's prompt, code, command and last output stay in the backend for the same reason.
- A remote URL may carry a credential. Nothing of it reaches the browser: no userinfo, query string or fragment.
- The Status view belongs to a conversation on desktop and mobile, but Git and automations belong to the project, so they also show on New Chat, where there is no conversation yet.
- Interface text lives in `frontend/src/i18n/en.ts` and `zh.ts`, the same keys in both.

## Approaches

Git summary. Running `git status`, `git log` and `git config` against the project's own repository would be the shortest code, and was rejected: it lets a project-controlled configuration govern Git commands, which the snapshot design deliberately prevents. The chosen approach keeps the private repository: Desk reads `HEAD`, the upstream's remote-tracking ref, the configuration, the index, `info/exclude` and `shallow` through descriptors, and Git runs confined, in a private repository with the fixed configuration, for the work-tree status, the commit object and the ahead/behind count.

Remote URL. Showing the URL as configured is unsafe, because it can embed a token. The address is parsed and rebuilt: `https://user:token@github.com/nemo/research.git?x=1` becomes the text `github.com/nemo/research` and the link <https://github.com/nemo/research>. When a remote has several addresses, the first is shown, because Git fetches from the first. Every remote is listed, the one the branch tracks first, then the others by name, so a branch without an upstream still shows the remotes of a fork. An address of a scheme outside http, https, ssh, git and file is shown by remote name only. An `ssh`, `git` or `file` address and a local path are shown as text without a link, with any account name in an `ssh` address dropped.

Automations. Reading OpenCode's list on each request and shaping it into the contract, with the project's root conversations resolved for the link to the creating conversation. A server without the experimental endpoint answers an empty list and `supported: false`.

Refresh. The Status view asks when it opens, when a turn of the open conversation ends, when a file of the project changes, and every 30 seconds while it is visible. OpenCode sends no automation events to push instead.

Media. The same fetch and blob URL as images, then a `<video controls>` or `<audio controls>` element. A media preview is not re-fetched when another file of the project changes, so playback is not interrupted by the agent's writes.

## Decisions

- Two routes, both read-only: `GET /api/projects/:projectId/git` and `GET /api/projects/:projectId/automations`. Their payloads are in the contract package, like every other payload.
- The Git summary has three states: `none` (the project root holds no `.git` directory), `unavailable` (a repository is there and Git could not read it), and `ready`. A timeout, an oversized answer and malformed output are `unavailable`, never zero changes. The latest commit is part of that: when `HEAD` names a commit whose details cannot be read, the whole summary is `unavailable`, and `commit` is null only before the first commit. A read that finds `HEAD` or the index changed while it ran takes the whole read again once, and answers `unavailable` when the repository is still moving. One read has one deadline of 15 seconds, not one per command.
- Ahead and behind compare the branch with its remote-tracking branch as last fetched; Desk never fetches. The remote-tracking branch is the one the remote's fetch mapping names for the branch (`remote.<name>.fetch`), which is not always `refs/remotes/<remote>/<branch>`. The counts are null when there is no such mapping, when Desk cannot resolve it, or when the two cannot be compared; the view shows that as not fetched yet. A shallow repository keeps its boundary in the private repository, so the counts are the ones `git status` reports.
- The work-tree status runs in a private repository whose `HEAD` is the commit Desk read, so the commit shown, the counts and the changes belong to one commit. An untracked file counts as new, and so does a file marked intent-to-add; a path changed both in the index and in the work tree counts once; a submodule's own changes are not counted. Before the first commit the status runs too: every path is new and the latest commit is absent.
- Only the project root's repository is read. A `.git` file (a linked worktree or submodule pointer) and a repository below the root are not followed.
- The automations list is sorted for reading: active first by next run, then paused, then done.
- Only an active automation has a next run. OpenCode keeps a paused automation's stored due time, which is not a run that will happen, so the view says there is no next run while it is paused.
- An automation's times are shown in its own time zone, and the expanded row names that zone, also when it is the browser's.
- The preview gains two kinds, `video` (`.mp4`, `.m4v`, `.webm`, `.ogv`, `.mov`, `.mkv`) and `audio` (`.mp3`, `.wav`, `.ogg`, `.oga`, `.opus`, `.m4a`, `.aac`, `.flac`, `.weba`). A file the browser cannot decode shows "This browser cannot play this file" and is downloaded from its row like any other file.
- The mockup, the UI design, the API page, the architecture's security boundary and integration scope, the glossary and a dated decision in Status change with the interface.

## Left to the builder

- The exact wording and placement of the Status rows and of the automation's expanded details, in English and Chinese.
- The sizes of the player in the preview's three layouts.
- How the mockup shows a player without a real media file.
