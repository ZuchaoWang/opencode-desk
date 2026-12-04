import { Button, Skeleton, Stack, Text, TextInput, Title } from "@mantine/core";
import { IconPlus, IconSearch } from "@tabler/icons-react";
import { useDeferredValue, useState } from "react";
import { Link, Navigate, useParams } from "react-router-dom";
import { useConversationsQuery, useProjectQuery, useProjectsQuery } from "../../api/deskApi";
import { useTranslation } from "../../hooks/use-language";
import styles from "../../styles/project.module.css";
import { chatPath, newChatPath } from "../../utils/path";

// The route names the project; the keyed view below is bound to it. A switch
// between projects remounts the view, so the page behaves like a direct visit:
// the loading state while the new project's requests run, its data or its
// failure after — never the project just left, whose cached answers the query
// hooks would otherwise carry across the address change.
export function ProjectPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const projects = useProjectsQuery();
  const summary = projects.data?.projects.find((project) => project.id === projectId);

  if (projects.isSuccess && !projects.isFetching && summary === undefined) {
    return <Navigate to="/" replace />;
  }
  if (projectId === undefined) {
    return <Navigate to="/" replace />;
  }

  return <ProjectOverview key={projectId} projectId={projectId} />;
}

function ProjectOverview({ projectId }: { projectId: string }) {
  const { t } = useTranslation();
  const projects = useProjectsQuery();
  const projectQuery = useProjectQuery(projectId);
  const [search, setSearch] = useState("");
  const query = useDeferredValue(search.trim());
  const conversations = useConversationsQuery({ projectId, q: query });

  const summary = projects.data?.projects.find((project) => project.id === projectId);
  const count = projectQuery.data?.conversations.length ?? summary?.conversationCount ?? 0;
  const list = conversations.data?.conversations ?? [];
  const loading = conversations.isLoading && conversations.data === undefined;

  return (
    <div className={styles.page}>
      <div className={styles.topline}>
        <div>
          <Text className={styles.crumb} size="xs" c="dimmed">
            {t("Project")}
          </Text>
          <Title order={1} className={styles.name}>
            {summary?.name ?? projectId}
          </Title>
          <Text size="xs" c="dimmed">
            {t("conversationCount", { count })}
          </Text>
        </div>
        <Button
          component={Link}
          to={newChatPath(projectId)}
          leftSection={<IconPlus size={16} />}
          className={styles.newChat}
        >
          {t("New chat")}
        </Button>
      </div>

      <TextInput
        mt="lg"
        value={search}
        onChange={(event) => setSearch(event.currentTarget.value)}
        placeholder={t("Search conversations…")}
        aria-label={t("Search conversations")}
        leftSection={<IconSearch size={16} />}
      />

      <Title order={2} className={styles.heading}>
        {t("Conversations")}
      </Title>

      <Stack gap={0} className={styles.list}>
        {loading ? (
          <>
            <Skeleton height={58} />
            <Skeleton height={58} />
            <Skeleton height={58} />
          </>
        ) : null}
        {!loading && list.length === 0 ? (
          <div className={styles.empty}>
            {query === "" ? t("No conversations yet.") : t("No matching conversations.")}
          </div>
        ) : null}
        {list.map((conversation) => (
          <Link
            key={conversation.id}
            to={chatPath(projectId, conversation.id)}
            className={styles.row}
          >
            <div className={styles.rowBody}>
              <Text className={styles.rowTitle}>
                {conversation.title === "" ? t("New conversation") : conversation.title}
              </Text>
              <Text size="xs" c="dimmed">
                {conversation.state === "running" ? t("Running") : t("Idle")}
              </Text>
            </div>
            <span className={styles.arrow} aria-hidden="true">
              ›
            </span>
          </Link>
        ))}
      </Stack>
    </div>
  );
}
