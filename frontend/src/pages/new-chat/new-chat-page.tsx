import { Navigate, useParams } from "react-router-dom";
import { useProjectsQuery } from "../../api/deskApi";
import { ChatView } from "../conversation/chat-view";

// New Chat is an empty conversation bound to the project. No session exists
// until the first Send; leaving without sending creates nothing.
export function NewChatPage() {
  const { projectId } = useParams<{ projectId?: string }>();
  const projects = useProjectsQuery();

  if (projectId === undefined) return <Navigate to="/" replace />;

  const known =
    projects.data === undefined
      ? undefined
      : projects.data.projects.find((project) => project.id === projectId);
  if (projects.isSuccess && known === undefined) return <Navigate to="/" replace />;

  // The view is bound to the project the address names: keyed so a switch
  // between projects' New Chat pages mounts it anew, as a direct visit does.
  return <ChatView key={projectId} projectId={projectId} chatId={null} />;
}
