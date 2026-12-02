import { Stack, Text, ThemeIcon, Title } from "@mantine/core";
import { IconFolder } from "@tabler/icons-react";
import { useTranslation } from "../../hooks/use-language";
import styles from "../../styles/home.module.css";

export function HomePage() {
  const { t } = useTranslation();

  return (
    <div className={styles.page}>
      <Stack align="center" gap="xs" className={styles.welcome}>
        <ThemeIcon size={52} radius="lg" variant="light" className={styles.icon}>
          <IconFolder size={24} aria-hidden="true" />
        </ThemeIcon>
        <Title order={2} className={styles.title}>
          {t("Select or create a project to continue.")}
        </Title>
        <Text c="dimmed" size="sm">
          {t("Choose a project from the sidebar to start working.")}
        </Text>
      </Stack>
    </div>
  );
}
