// English interface labels. Every label the interface shows comes from here or
// from `zh.ts`; user content (project names, conversation titles, file names)
// is never translated.
export const en = {
  // navigation and shell
  Projects: "Projects",
  "New project": "New project",
  "New chat": "New chat",
  Settings: "Settings",
  Project: "Project",
  "Project overview": "Project overview",
  Conversations: "Conversations",
  Conversation: "Conversation",
  "New conversation": "New conversation",
  conversationCount: "{count} conversations",
  showMore: "Show more · {count}",
  "Search conversations": "Search conversations",
  "Search conversations…": "Search conversations…",
  "No conversations yet.": "No conversations yet.",
  "No matching conversations.": "No matching conversations.",
  Home: "Home",
  Chat: "Chat",
  Files: "Files",
  Status: "Status",
  Connected: "Connected",
  "Reconnecting…": "Reconnecting…",
  "Starting…": "Starting…",
  "Loading…": "Loading…",
  "OpenCode unavailable": "OpenCode unavailable",
  "Server unavailable": "Server unavailable",
  "Connection state": "Connection state",
  "Conversation views": "Conversation views",
  "Collapse panel": "Collapse panel",
  "Expand panel": "Expand panel",
  "Collapse sidebar": "Collapse sidebar",
  "Expand sidebar": "Expand sidebar",
  "Resize sidebar": "Resize sidebar",
  "Resize panel": "Resize panel",
  "Expand project": "Expand project",
  "Collapse project": "Collapse project",
  "Permanent project": "Permanent project",
  "Local Git": "Local Git",
  Workspace: "Workspace",

  // home
  "Select or create a project to continue.": "Select or create a project to continue.",
  "Choose a project from the sidebar to start working.":
    "Choose a project from the sidebar to start working.",
  "How can I help?": "How can I help?",
  "Start a conversation about your research or investigation.":
    "Start a conversation about your research or investigation.",

  // login
  Username: "Username",
  Password: "Password",
  "Log in": "Log in",
  "Signing in…": "Signing in…",
  "Sign in to continue.": "Sign in to continue.",
  "The username or password is incorrect.": "The username or password is incorrect.",
  "Could not sign in. Try again.": "Could not sign in. Try again.",
  "Too many attempts. Wait a minute and try again.":
    "Too many attempts. Wait a minute and try again.",

  // new project
  "Create a project in your personal workspace.": "Create a project in your personal workspace.",
  "Project name": "Project name",
  "Enter project name…": "Enter project name…",
  "A local Git repository will be initialized automatically.":
    "A local Git repository will be initialized automatically.",
  "Create project": "Create project",
  Cancel: "Cancel",
  "Creating…": "Creating…",
  "Enter a project name.": "Enter a project name.",
  "Use 80 characters or fewer.": "Use 80 characters or fewer.",
  "Enter a simple project name without path separators.":
    "Enter a simple project name without path separators.",
  "A project name cannot start with a dot.": "A project name cannot start with a dot.",
  "Remove control characters from the project name.":
    "Remove control characters from the project name.",
  "That project name is reserved.": "That project name is reserved.",
  "A project with this name already exists.": "A project with this name already exists.",
  "Could not create the project. Try again.": "Could not create the project. Try again.",

  // conversation state and panels
  Running: "Running",
  Idle: "Idle",
  Stopped: "Stopped",
  "Running · {duration}": "Running · {duration}",
  "Failed · {duration}": "Failed · {duration}",
  "Turn interrupted": "Turn interrupted",
  "Turn failed": "Turn failed",
  "Turn failed: {error}": "Turn failed: {error}",
  "Send answer": "Send answer",
  "This field is required.": "This field is required.",
  Yes: "Yes",
  No: "No",
  "The result is uncertain. Check the conversation before sending again.":
    "The result is uncertain. Check the conversation before sending again.",
  "Could not send the message. Try again.": "Could not send the message. Try again.",
  "Could not stop the turn. Try again.": "Could not stop the turn. Try again.",
  "Could not send the answer. Try again.": "Could not send the answer. Try again.",
  "No files in this project yet.": "No files in this project yet.",
  "File preview": "File preview",
  "Primary agent": "Primary agent",
  Subagent: "Subagent",
  "Subagents · {count}": "Subagents · {count}",
  Working: "Working",
  Completed: "Completed",
  Preview: "Preview",
  Upload: "Upload",
  "Copy path": "Copy path",
  Download: "Download",
  "Local version history is saved automatically.": "Local version history is saved automatically.",
  "Back to files": "Back to files",
  "Previous slide": "Previous slide",
  "Next slide": "Next slide",
  "Today, 10:24 AM": "Today, 10:24 AM",
  "12 slides": "12 slides",
  "Checking slide layout": "Checking slide layout",

  // settings
  "Interface preferences": "Interface preferences",
  Language: "Language",
  "Choose the interface language.": "Choose the interface language.",
  "Changes apply immediately.": "Changes apply immediately.",
  Session: "Session",
  "Log out": "Log out",

  // composer labels (used by the conversation view)
  Message: "Message",
  "Send message": "Send message",
  Stop: "Stop",
  "Message OpenCode…": "Message OpenCode…",
  "OpenCode can make mistakes. Review important results.":
    "OpenCode can make mistakes. Review important results.",
  "Message sent": "Message sent",
  "Sent — applied at the next step": "Sent — applied at the next step",
};

export type MessageKey = keyof typeof en;
