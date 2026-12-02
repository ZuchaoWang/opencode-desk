import { Button, Select, Stack, Text, Title } from "@mantine/core";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../../hooks/use-auth";
import { useTranslation } from "../../hooks/use-language";
import { isLanguage } from "../../i18n";
import { useAppDispatch, useAppSelector } from "../../store";
import { languageChanged } from "../../store/ui-slice";
import styles from "../../styles/settings.module.css";

const languageOptions = [
  { value: "en", label: "English" },
  { value: "zh", label: "简体中文" },
];

export function SettingsPage() {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const { logout } = useAuth();
  const language = useAppSelector((state) => state.ui.language);

  const onLanguage = (value: string | null) => {
    if (isLanguage(value)) dispatch(languageChanged(value));
  };

  const onLogout = () => {
    logout();
    navigate("/login", { replace: true });
  };

  return (
    <div className={styles.page}>
      <Stack gap="xs">
        <Title order={1} className={styles.title}>
          {t("Settings")}
        </Title>
        <Text size="sm" c="dimmed">
          {t("Interface preferences")}
        </Text>
      </Stack>

      <div className={styles.row}>
        <div>
          <Text fw={600}>{t("Language")}</Text>
          <Text size="xs" c="dimmed">
            {t("Choose the interface language.")}
          </Text>
        </div>
        <Select
          value={language}
          onChange={onLanguage}
          data={languageOptions}
          aria-label={t("Language")}
          allowDeselect={false}
          className={styles.select}
        />
      </div>
      <Text size="xs" c="dimmed" mt="xs">
        {t("Changes apply immediately.")}
      </Text>

      <div className={styles.row}>
        <Text fw={600}>{t("Session")}</Text>
        <Button variant="default" onClick={onLogout}>
          {t("Log out")}
        </Button>
      </div>
    </div>
  );
}
