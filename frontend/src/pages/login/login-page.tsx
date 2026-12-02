import { Alert, Button, PasswordInput, TextInput } from "@mantine/core";
import { type FormEvent, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../../hooks/use-auth";
import { useTranslation } from "../../hooks/use-language";
import type { AuthError } from "../../store/auth-slice";
import styles from "../../styles/login.module.css";

type LoginError = "invalid" | "rateLimited" | "generic" | null;

function isAuthError(value: unknown): value is AuthError {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { status?: unknown }).status === "number"
  );
}

export function LoginPage() {
  const { t } = useTranslation();
  const { login } = useAuth();
  const navigate = useNavigate();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<LoginError>(null);
  const [submitting, setSubmitting] = useState(false);

  const message =
    error === "invalid"
      ? t("The username or password is incorrect.")
      : error === "rateLimited"
        ? t("Too many attempts. Wait a minute and try again.")
        : error === "generic"
          ? t("Could not sign in. Try again.")
          : null;

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await login(username, password);
      navigate("/", { replace: true });
    } catch (cause) {
      if (isAuthError(cause) && cause.status === 401) setError("invalid");
      else if (isAuthError(cause) && cause.status === 429) setError("rateLimited");
      else setError("generic");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className={styles.page}>
      <form className={styles.card} onSubmit={(event) => void onSubmit(event)}>
        <div className={styles.brand}>
          <img src="icon.svg" alt="" width={40} height={40} />
          <h1 className={styles.title}>OpenCode Desk</h1>
        </div>
        <p className={styles.subtitle}>{t("Sign in to continue.")}</p>

        <TextInput
          label={t("Username")}
          value={username}
          onChange={(event) => setUsername(event.currentTarget.value)}
          autoComplete="username"
          autoCapitalize="off"
          spellCheck={false}
          required
          mb="sm"
        />
        <PasswordInput
          label={t("Password")}
          value={password}
          onChange={(event) => setPassword(event.currentTarget.value)}
          autoComplete="current-password"
          required
          mb="md"
        />

        {message === null ? null : (
          <Alert color="red" role="alert" mb="md">
            {message}
          </Alert>
        )}

        <Button
          type="submit"
          fullWidth
          loading={submitting}
          disabled={username === "" || password === ""}
        >
          {submitting ? t("Signing in…") : t("Log in")}
        </Button>
      </form>
    </main>
  );
}
