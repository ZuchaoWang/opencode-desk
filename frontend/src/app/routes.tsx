import { Center, Loader } from "@mantine/core";
import type { ReactNode } from "react";
import { Navigate, Route, Routes } from "react-router-dom";
import { useTranslation } from "../hooks/use-language";
import { ConversationPage } from "../pages/conversation/conversation-page";
import { HomePage } from "../pages/home/home-page";
import { LoginPage } from "../pages/login/login-page";
import { NewChatPage } from "../pages/new-chat/new-chat-page";
import { NewProjectPage } from "../pages/new-project/new-project-page";
import { ProjectPage } from "../pages/project/project-page";
import { SettingsPage } from "../pages/settings/settings-page";
import { useAppSelector } from "../store";
import { AppLayout } from "./App";

function FullPageLoader() {
  const { t } = useTranslation();
  return (
    <Center h="100dvh">
      <Loader aria-label={t("Loading…")} />
    </Center>
  );
}

// Protected pages wait for the stored session to be validated, then send a
// signed-out browser to Login. Signing in always opens Home; the destination
// it asked for is not resumed.
function RequireAuth({ children }: { children: ReactNode }) {
  const status = useAppSelector((state) => state.auth.status);
  if (status === "idle" || status === "authenticating") return <FullPageLoader />;
  if (status !== "authenticated") return <Navigate to="/login" replace />;
  return children;
}

function LoginRoute() {
  const status = useAppSelector((state) => state.auth.status);
  if (status === "idle" || status === "authenticating") return <FullPageLoader />;
  if (status === "authenticated") return <Navigate to="/" replace />;
  return <LoginPage />;
}

export function AppRoutes() {
  return (
    <Routes>
      <Route path="/login" element={<LoginRoute />} />
      <Route
        element={
          <RequireAuth>
            <AppLayout />
          </RequireAuth>
        }
      >
        <Route path="/" element={<HomePage />} />
        <Route path="/new-project" element={<NewProjectPage />} />
        <Route path="/projects/:projectId" element={<ProjectPage />} />
        <Route path="/projects/:projectId/files" element={<ProjectPage />} />
        <Route path="/projects/:projectId/status" element={<ProjectPage />} />
        <Route path="/projects/:projectId/files/*" element={<ProjectPage />} />
        <Route path="/projects/:projectId/new-chat" element={<NewChatPage />} />
        <Route path="/projects/:projectId/chats/:chatId" element={<ConversationPage />} />
        <Route path="/projects/:projectId/chats/:chatId/files" element={<ConversationPage />} />
        <Route path="/projects/:projectId/chats/:chatId/status" element={<ConversationPage />} />
        <Route path="/projects/:projectId/chats/:chatId/files/*" element={<ConversationPage />} />
        <Route path="/settings" element={<SettingsPage />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
