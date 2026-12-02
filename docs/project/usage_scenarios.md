# Usage scenarios

Situations the product must handle. Each states the user's situation and goal, what they do, and what must be observable. Scenarios that need different behavior are listed separately so each can be tested.

## 1. A first task in a new project

- **Situation:** A researcher has five PDFs and a rough question. They have never used OpenCode.
- **Goal:** Get a written summary without learning a tool.
- **Action:** Log in, create a project, open *New chat* from its project page, upload the PDFs from the workspace panel, and type "Summarize these papers and compare their methods." Tools are not configured by them; nothing is installed.
- **Result:** The answer streams into the conversation. Tool rows show only name, status, and duration. Input files appear in the workspace panel, and the agent writes an output document into the project directory.

## 2. A quick question with no project

- **Situation:** A user wants a one-off answer and does not care where it is stored.
- **Goal:** Ask and read the reply immediately.
- **Action:** Open *Default* in the sidebar, press *New chat* on its project page, and type. The session is created by that first message.
- **Result:** The conversation appears under *Default*, which cannot be renamed or deleted. No project dialog interrupts them.

## 3. A message while the agent is working

- **Situation:** The agent is halfway through a task and the user sees it working from the wrong section of a paper.
- **Goal:** Get the correction in without managing the run.
- **Action:** Type the correction and press Send. Nothing else.
- **Result:** The message is accepted immediately and appears as pending until the agent picks it up, then joins the transcript as an ordinary message. The agent takes it at its next opportunity and adjusts the work. Nothing about the running turn has to be understood or stopped, and the interface offers no delivery choice.

## 4. Seeing a pending message

- **Situation:** The user sent an instruction while the agent was busy and wants to know whether it was received.
- **Goal:** Confirm the message is waiting without interrupting the work.
- **Action:** Open the status view.
- **Result:** The message is listed as pending. It cannot be withdrawn or reordered; the runtime delivers it at its next opportunity, after which it joins the transcript.

## 5. Answering an agent question

- **Situation:** The agent needs a choice it cannot make: which market segment to analyze, how long the report should be.
- **Goal:** Supply the answer so work continues.
- **Action:** Fill in the form rendered in the conversation and submit it.
- **Result:** The agent resumes with the answer. The form becomes a settled record. No question is auto-dismissed, and no default answer is injected.

## 6. Asking to work outside the project

- **Situation:** The user asks the agent to edit a file in another folder on the server.
- **Goal:** Understand why the agent stops.
- **Action:** Read the refusal, then move or copy the file into the project and send the request again.
- **Result:** Operations outside the workspace that the tool policy checks are denied without a permission prompt, and nothing outside the project changes. Once the file is inside the workspace the agent proceeds, and all of its work stays in the project directory.

## 7. Leaving in the middle of a long task

- **Situation:** A report generation takes twenty minutes. The user closes the laptop and travels.
- **Goal:** Have the work continue, then collect the result.
- **Action:** Close the browser without stopping anything, and return an hour later on a phone.
- **Result:** The conversation reopened from the project shows the turn finished, with the tool history, duration, and the output file. Connection status may show as reconnecting; execution status is independent of it. Nothing is lost that OpenCode persisted, and a pending question is still there waiting.

## 8. Watching progress from a phone

- **Situation:** The user is away from the desk and wants to know whether the agent is stuck or waiting on them.
- **Goal:** Check status in a few seconds.
- **Action:** Open the conversation, then the status view.
- **Result:** They see whether the agent is running and for how long, which subagents are active, which scheduled tasks exist, which messages the agent has not taken yet, whether a retry is running, and whether a question is pending. Reading the message list is not required.

## 9. Inspecting and downloading a deliverable

- **Situation:** The agent produced `reports/methods-comparison.docx` and a slide deck.
- **Goal:** Check the content and get the file out.
- **Action:** Open the file from the workspace panel and preview it.
- **Result:** The document renders read-only, paginated for PDF and slides, columns for spreadsheets. The download button always returns the original file, whether or not a preview exists.

## 10. Replacing an input and rerunning

- **Situation:** The user has a corrected version of the source data.
- **Goal:** Keep the same project and conversation.
- **Action:** Replace the file through the file browser and ask the agent to redo the analysis.
- **Result:** The replacement is accepted, the agent sees the new content, and the previous state is preserved in the project's local history without the user having to know Git exists.

## 11. Resuming an old conversation

- **Situation:** A conversation from last week holds decisions and a half-finished outline.
- **Goal:** Continue where it stopped.
- **Action:** Find it by project or by search, open it, and send a message.
- **Result:** History renders as before, including tool rows and settled questions. The new turn continues the same conversation, not a copy.

## 12. Mistaken instruction, immediate recovery

- **Situation:** The user sent a message with the wrong file name; the agent is already reading it.
- **Goal:** Stop the work and recover.
- **Action:** Press Stop, then correct the message and send again.
- **Result:** Execution is interrupted and the interface reports it. Any automatic retry appears in Status; if the turn fails, the user sends the corrected message. Files already changed by the turn remain and are preserved in local history.

## 13. Administrator provisions a user

- **Situation:** A new colleague needs access with their own LLM key.
- **Goal:** Add an account without exposing anyone else's data or credentials.
- **Action:** The administrator adds the account on the server, runs the provisioning step to create the Linux account, home, workspace, and server port, installs that user's OpenCode configuration and credential store as that account, starts or restarts that user's server, and gives the user their login.
- **Result:** The user sees only their own projects, conversations, and files, and no key is ever shown in the interface, including their own. The backend never reads the key; that user's OpenCode server loads it from the private directories in the user's home. Users are separated by Linux accounts: one user's agent runs as that user and cannot read another user's home or workspace. Inside an account the permission policy is not an operating-system sandbox, so the deployment trusts its users; see [architecture §6](../implementation/architecture.md).

## 14. Administrator upgrades the deployment

- **Situation:** A newer OpenCode Desk release fixes a bug.
- **Goal:** Upgrade without losing work.
- **Action:** Pull the new source and run `docker compose up -d --build`.
- **Result:** Configuration, accounts, credentials, conversations, project files, and local Git history are unchanged. Only the container is replaced.

## 15. Changing the interface language

- **Situation:** A user works more comfortably in Chinese than in English.
- **Goal:** Read the interface in Chinese without changing anything about the work.
- **Action:** Settings, then Language, then 简体中文.
- **Result:** Labels, buttons, and messages switch immediately and stay that way after a reload on that browser. Existing conversations, project names, and file names remain exactly as written; nothing on disk changes.
