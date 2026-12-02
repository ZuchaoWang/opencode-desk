import { PROJECT_NAME_MAX_LENGTH } from "@desk/contract";
import { Alert, Button, Group, Stack, Text, TextInput, Title } from "@mantine/core";
import { type FormEvent, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { deskApi, useCreateProjectMutation } from "../../api/deskApi";
import { useTranslation } from "../../hooks/use-language";
import type { MessageKey } from "../../i18n";
import { useAppDispatch } from "../../store";
import styles from "../../styles/new-project.module.css";
import { projectPath } from "../../utils/path";

type ProjectNameProblem =
  | "empty"
  | "too_long"
  | "separator"
  | "leading_dot"
  | "control_char"
  | "reserved"
  | "exists";

const problemMessages: Record<ProjectNameProblem, MessageKey> = {
  empty: "Enter a project name.",
  too_long: "Use 80 characters or fewer.",
  separator: "Enter a simple project name without path separators.",
  leading_dot: "A project name cannot start with a dot.",
  control_char: "Remove control characters from the project name.",
  reserved: "That project name is reserved.",
  exists: "A project with this name already exists.",
};

// Mirrors the backend's structural rules so the button and message update
// before a request. The backend remains the authority and repeats the check.
function validateName(name: string): ProjectNameProblem | null {
  if (name.trim() === "") return "empty";
  if (name === "." || name === "..") return "reserved";
  if (name.length > PROJECT_NAME_MAX_LENGTH) return "too_long";
  if (name.includes("/") || name.includes("\\")) return "separator";
  if (name.startsWith(".")) return "leading_dot";
  for (const character of name) {
    const code = character.codePointAt(0) ?? 0;
    if (code <= 0x1f || code === 0x7f) return "control_char";
  }
  return null;
}

function problemFromServer(error: unknown): ProjectNameProblem | null {
  if (typeof error !== "object" || error === null) return null;
  const candidate = error as { code?: unknown; message?: unknown };
  if (candidate.code === "conflict") return "exists";
  if (candidate.code !== "invalid_request" || typeof candidate.message !== "string") return null;
  const match = /\(([a-z_]+)\)$/.exec(candidate.message);
  const code = match?.[1];
  if (code !== undefined && code in problemMessages) return code as ProjectNameProblem;
  return null;
}

export function NewProjectPage() {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const [createProject, createState] = useCreateProjectMutation();
  const [name, setName] = useState("");
  const [serverError, setServerError] = useState<ProjectNameProblem | "generic" | null>(null);

  const problem = validateName(name);
  const shownProblem = problem === "empty" && name === "" ? null : problem;
  const message =
    shownProblem !== null
      ? t(problemMessages[shownProblem])
      : serverError === "generic"
        ? t("Could not create the project. Try again.")
        : serverError === null
          ? null
          : t(problemMessages[serverError]);

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (problem !== null || createState.isLoading) return;
    setServerError(null);
    try {
      const created = await createProject({ name }).unwrap();
      // The project overview checks the project list to decide whether the id
      // exists. Add the new project to the cached list before navigating so a
      // refetch cannot race the page into a redirect home.
      dispatch(
        deskApi.util.updateQueryData("projects", undefined, (draft) => {
          if (!draft.projects.some((project) => project.id === created.project.id)) {
            draft.projects.push(created.project);
          }
        }),
      );
      navigate(projectPath(created.project.id));
    } catch (error) {
      setServerError(problemFromServer(error) ?? "generic");
    }
  };

  return (
    <div className={styles.page}>
      <form className={styles.card} onSubmit={(event) => void onSubmit(event)}>
        <Stack gap="xs">
          <Title order={1} className={styles.title}>
            {t("New project")}
          </Title>
          <Text c="dimmed" size="sm">
            {t("Create a project in your personal workspace.")}
          </Text>

          <TextInput
            label={t("Project name")}
            placeholder={t("Enter project name…")}
            maxLength={PROJECT_NAME_MAX_LENGTH}
            value={name}
            onChange={(event) => {
              setName(event.currentTarget.value);
              setServerError(null);
            }}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            className={styles.input}
          />

          <div className={styles.error} aria-live="polite">
            {message === null ? null : (
              <Alert color="red" role="alert" py="xs">
                {message}
              </Alert>
            )}
          </div>

          <Text c="dimmed" size="xs">
            {t("A local Git repository will be initialized automatically.")}
          </Text>

          <Group justify="flex-end" mt="md" className={styles.footer}>
            <Button variant="default" component={Link} to="/">
              {t("Cancel")}
            </Button>
            <Button
              type="submit"
              loading={createState.isLoading}
              disabled={problem !== null || name.trim() === ""}
            >
              {createState.isLoading ? t("Creating…") : t("Create project")}
            </Button>
          </Group>
        </Stack>
      </form>
    </div>
  );
}
