import { Navigate, useParams } from "react-router-dom";
import { useProjectsQuery } from "../../api/deskApi";
import { ChatView } from "./chat-view";

// An unknown or inaccessible conversation id goes home. The conversation query
// in `ChatView` does the same for a 404 from the API.
export function ConversationPage() {
  const { projectId, chatId } = useParams<{ projectId: string; chatId?: string }>();
  const projects = useProjectsQuery();

  if (projectId === undefined || chatId === undefined) return <Navigate to="/" replace />;

  const known =
    projects.data === undefined
      ? undefined
      : projects.data.projects.find((project) => project.id === projectId);
  if (projects.isSuccess && known === undefined) return <Navigate to="/" replace />;

  // The view is bound to the conversation the address names: keyed so a
  // switch between conversations mounts it anew and behaves like a direct
  // visit, instead of carrying over the conversation just left.
  return <ChatView key={`${projectId}/${chatId}`} projectId={projectId} chatId={chatId} />;
}
