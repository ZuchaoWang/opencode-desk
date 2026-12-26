# Usage scenarios

Situations the product must handle. Each states the user's situation and goal, what they do, and what must be observable. Scenarios that need different behavior are listed separately so each can be tested.

## 1. A first task in a new project

- **Situation:** A researcher has five PDFs and a rough question. They have never used OpenCode.
- **Goal:** Get a written summary without learning a tool.
- **Action:** Log in, create a project, choose **New Chat** from Project Overview, upload the PDFs in Files, and send “Summarize these papers and compare their methods.”
- **Result:** The answer streams into the conversation. Tool rows show only name, status, and duration. While the model works before its first visible step, the end of the transcript says Thinking with a running time, and each block of its reasoning then stays in the transcript as plain text, cut to its first hundred words. Input files appear in the Files panel, and the agent writes an output document into the project directory.

If the connection drops during the first Send, Desk checks OpenCode. If OpenCode accepted the message, Desk opens the conversation and shows the message. If Desk confirms the message was not accepted and can tell whether a session was created, the user can send the draft again. Otherwise Desk keeps the draft and reports that the outcome is unknown. The uploaded files stay in the project in every case.

## 2. A quick question in the default project

- **Situation:** A user wants a one-off answer and does not care where it is stored.
- **Goal:** Ask and read the reply immediately.
- **Action:** Open `default` in the sidebar, choose **New Chat**, and send the question.
- **Result:** The first message creates a conversation under `default` without creating another project.

## 3. A message while the agent is working

- **Situation:** The agent is halfway through a task and the user sees it working from the wrong section of a paper.
- **Goal:** Get the correction in without managing the run.
- **Action:** Type the correction and press Send. Nothing else.
- **Result:** Once accepted, the message is delivered at the agent's next opportunity and then joins the transcript. The user can send the correction without stopping the turn or choosing how to deliver it.

## 4. Seeing when a message reaches the agent

- **Situation:** The user sent an instruction while the agent was busy and wants to know whether it was received.
- **Goal:** See when the agent takes the message without interrupting the work.
- **Action:** Look at the conversation transcript.
- **Result:** The runtime delivers the message at its next opportunity, and it then joins the transcript.

## 5. Answering an agent question

- **Situation:** The agent needs a choice it cannot make: which market segment to analyze, how long the report should be.
- **Goal:** Supply the answer so work continues.
- **Action:** Fill in the form rendered in the conversation and submit it.
- **Result:** The agent resumes with the answer. The form becomes a settled record. No question is auto-dismissed, and no default answer is injected.

## 6. Asking to work outside the project

- **Situation:** The user asks the agent to edit a file in another folder on the server.
- **Goal:** Understand why the agent stops.
- **Action:** After the attempted edit fails, upload a copy into the project through Files and send the request again.
- **Result:** The checked tool operation outside the project directory fails without a permission prompt. Its tool row shows the failure. The follow-up can work on the copy inside the project.

## 7. Leaving in the middle of a long task

- **Situation:** A report generation takes twenty minutes. The user closes the laptop and travels.
- **Goal:** Have the work continue, then collect the result.
- **Action:** Close the browser without stopping anything, and return an hour later on a phone.
- **Result:** When the conversation reloads, it shows the whole history, however long the conversation is, and whatever state OpenCode reports: work in progress, a pending question, or a completed turn and its output file. A reconnecting browser does not imply the turn stopped.

## 8. Watching progress from a phone

- **Situation:** The user is away from the desk and wants to know whether the agent is stuck or waiting on them.
- **Goal:** Check status in a few seconds.
- **Action:** Open the conversation, then the status view.
- **Result:** They see whether the agent is running and for how long, and which subagents are active. In the transcript, a turn that has shown nothing yet says Thinking with a running time, so a working agent and a dead page do not look alike. The status view also says when the conversation started and when it was last active, what the project's Git repository looks like (branch, remote, uncommitted changes, latest commit), and which automations the project has and when they run next. Reading the message list is not required.

## 9. Inspecting and downloading a deliverable

- **Situation:** The agent produced `reports/methods-comparison.docx` and a slide deck.
- **Goal:** Check the content and get the file out.
- **Action:** Open the file from the Files panel and preview it, or pick Download from its row's menu.
- **Result:** The Word document and presentation open as read-only PDF previews. A plain-text file — including a dotfile, an extensionless file, or an unknown extension with valid UTF-8 bytes — renders as text, and a CSV or TSV starts as a table with a **View as text** toggle. A video or audio file the agent produced plays in the browser's own player; a format the browser cannot decode says so instead. Known binary formats show "No preview available". Download, picked from the file's row, returns the original file, whatever its kind, even if conversion fails, and needs no preview. Until a file is chosen, the file browser has the panel to itself: from 768 px wide and 560 px high it fills the panel; in a narrower or shorter window a short list keeps the height of its rows, and a long one scrolls the whole view in the panel. In a window at least 768 px wide and 560 px high the panel is then cut in half: the browser above and the preview below, with a line between them, each scrolling inside itself; in a narrower or shorter window, a phone in any orientation or a laptop window cut short, it takes the browser's place and **Back** returns to the browser. In both layouts a PDF's page buttons stay in view while its pages scroll.

## 10. Replacing an input and rerunning

- **Situation:** The user has a corrected version of the source data.
- **Goal:** Keep the same project and conversation.
- **Action:** Replace the file through the file browser and ask the agent to redo the analysis.
- **Result:** The replacement is accepted, the agent sees the new content, and the previous state is preserved in the project's local history without the user having to know Git exists.

## 11. Resuming an old conversation

- **Situation:** A conversation from last week holds decisions and a half-finished outline.
- **Goal:** Continue where it stopped.
- **Action:** Open its project, find the conversation in the list or search its title, and send a message.
- **Result:** History renders as before, including tool rows and settled questions. The new turn continues the same conversation, not a copy.

## 12. Mistaken instruction, immediate recovery

- **Situation:** The user sent a message with the wrong file name; the agent is already reading it.
- **Goal:** Stop the work and recover.
- **Action:** Press Stop. Once OpenCode confirms the interruption, correct the message and send it again.
- **Result:** The interface reports the confirmed interruption. Status shows the agent and any subagents that OpenCode still reports. Stop leaves files as they are and triggers a Git snapshot if there are uncommitted changes.

## 13. Administrator provisions a user

- **Situation:** A new colleague needs access with their own LLM key.
- **Goal:** Add an account without exposing anyone else's data or credentials.
- **Action:** The administrator adds the account and its home mount, follows the [provisioning steps](../implementation/deploy.md#3-configuration-and-administration), and gives the user their login. Recreating the container restarts all running servers.
- **Result:** The new user sees only their own projects, conversations, and files. Their OpenCode server loads the provider key; the browser never receives it.

## 14. Administrator upgrades the deployment

- **Situation:** A newer OpenCode Desk release fixes a bug.
- **Goal:** Upgrade without losing work.
- **Action:** Follow [Backup, restore, upgrade](../implementation/deploy.md#5-backup-restore-upgrade) to back up the mounted data, update the source, and rebuild.
- **Result:** Existing accounts, conversations, project files, and local Git history are available after the rebuild. Users sign in again.

## 15. Changing the interface language

- **Situation:** A user works more comfortably in Chinese than in English.
- **Goal:** Read the interface in Chinese without changing anything about the work.
- **Action:** Settings, then Language, then 简体中文.
- **Result:** Labels, buttons, and messages switch immediately and stay that way after a reload on that browser. Existing conversations, project names, and file names remain exactly as written; nothing on disk changes.

## 16. Checking a project without opening a conversation

- **Situation:** A user returns to a project after a week and wants to know what is in it and whether anything is still running on its own.
- **Goal:** See the project's files, when it was created and last changed, its Git state, and its automations, without opening a conversation.
- **Action:** Open the project page and use its Files and Status panel: beside the page on a wide screen, through the bottom navigation on a phone.
- **Result:** Files lists the project's files with the same preview, upload, download, rename, and delete as inside a conversation, and a file opened from the page has an address of its own. Status shows when the project folder was created and when it last changed, what the project's Git repository looks like (branch, remote, uncommitted changes, latest commit), and which automations the project has and when they run next. It shows no agent: which agent runs, and for how long, belongs to a conversation's Status.
