import { Stack, Text, Title } from "@mantine/core";
import { Navigate, useParams } from "react-router-dom";
import { useConversationQuery, useProjectsQuery } from "../../api/deskApi";
import { useTranslation } from "../../hooks/use-language";
import styles from "../../styles/conversation.module.css";

// Minimal conversation shell for Task 6. The header carries the title from the
// conversation record; the transcript, composer, and status content arrive in
// Task 7, and the Files panel in Task 8.
export function ConversationPage({ mode }: { mode: "chat" | "new" }) {
  const { t } = useTranslation();
  const { projectId, chatId } = useParams<{ projectId: string; chatId?: string }>();
  const projects = useProjectsQuery();
  const conversation = useConversationQuery(
    { projectId: projectId ?? "", chatId: chatId ?? "" },
    { skip: mode === "new" || projectId === undefined || chatId === undefined },
  );

  if (projectId === undefined) return <Navigate to="/" replace />;
  const known =
    projects.data === undefined
      ? undefined
      : projects.data.projects.find((project) => project.id === projectId);
  if (projects.isSuccess && known === undefined) return <Navigate to="/" replace />;

  const showWelcome =
    mode === "new" || (conversation.data !== undefined && conversation.data.messages.length === 0);

  return (
    <div className={styles.body}>
      {showWelcome ? (
        <Stack align="center" gap="xs" className={styles.welcome}>
          <Title order={2} className={styles.title}>
            {t("How can I help?")}
          </Title>
          <Text c="dimmed" size="sm">
            {t("Start a conversation about your research or investigation.")}
          </Text>
        </Stack>
      ) : null}
    </div>
  );
}
