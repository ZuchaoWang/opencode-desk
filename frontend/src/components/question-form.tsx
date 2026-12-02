import type { DeskForm, FormField } from "@desk/contract";
import {
  Button,
  Checkbox,
  MultiSelect,
  NumberInput,
  Select,
  Stack,
  TextInput,
} from "@mantine/core";
import { type FormEvent, useState } from "react";
import type { FormAnswer } from "../hooks/use-conversation";
import { useTranslation } from "../hooks/use-language";
import styles from "../styles/conversation.module.css";

type Value = string | number | boolean | string[];

function initialValue(field: FormField): Value {
  if (field.type === "boolean") return field.default === true;
  if (field.type === "multiselect") {
    return Array.isArray(field.default) ? field.default : [];
  }
  if (field.type === "number" || field.type === "integer") {
    return typeof field.default === "number" ? field.default : "";
  }
  return typeof field.default === "string" ? field.default : "";
}

function isMissing(field: FormField, value: Value | undefined): boolean {
  if (!field.required) return false;
  switch (field.type) {
    case "boolean":
      return value !== true;
    case "multiselect":
      return !Array.isArray(value) || value.length === 0;
    case "number":
    case "integer":
      return value === "" || value === undefined || !Number.isFinite(Number(value));
    default:
      return typeof value !== "string" || value.trim() === "";
  }
}

function buildAnswer(fields: readonly FormField[], values: Record<string, Value>): FormAnswer {
  const answer: FormAnswer = {};
  for (const field of fields) {
    const value = values[field.key];
    if (value === undefined) continue;
    if (field.type === "number" || field.type === "integer") {
      if (value !== "" && Number.isFinite(Number(value))) answer[field.key] = Number(value);
    } else if (field.type === "boolean") {
      answer[field.key] = value === true;
    } else if (field.type === "multiselect") {
      if (Array.isArray(value) && value.length > 0) answer[field.key] = value;
    } else if (typeof value === "string" && value !== "") {
      answer[field.key] = value;
    }
  }
  return answer;
}

// The settled record shows the option labels the user saw, not the raw values
// that were sent.
function answerLabel(field: FormField, value: string): string {
  return field.options?.find((option) => option.value === value)?.label ?? value;
}

function answerText(field: FormField, value: Value, yes: string, no: string): string {
  if (typeof value === "boolean") return value ? yes : no;
  if (Array.isArray(value)) return value.map((entry) => answerLabel(field, entry)).join(", ");
  if (typeof value === "string") return answerLabel(field, value);
  return String(value);
}

export interface QuestionFormProps {
  form: DeskForm;
  onReply: (formId: string, answer: FormAnswer) => Promise<{ ok: boolean; message: string }>;
}

// A native question form from the agent. Submitting sends the answer; the form
// then shows what was answered until the server removes it from the turn.
export function QuestionForm({ form, onReply }: QuestionFormProps) {
  const { t } = useTranslation();
  const [values, setValues] = useState<Record<string, Value>>(() => {
    const initial: Record<string, Value> = {};
    for (const field of form.fields) initial[field.key] = initialValue(field);
    return initial;
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [settled, setSettled] = useState<FormAnswer | null>(null);

  const update = (key: string, value: Value) => {
    setValues((previous) => ({ ...previous, [key]: value }));
    setErrors((previous) => {
      if (!(key in previous)) return previous;
      const next = { ...previous };
      delete next[key];
      return next;
    });
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;

    const nextErrors: Record<string, string> = {};
    for (const field of form.fields) {
      if (isMissing(field, values[field.key])) {
        nextErrors[field.key] = t("This field is required.");
      }
    }
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    const answer = buildAnswer(form.fields, values);
    setSubmitting(true);
    const result = await onReply(form.id, answer);
    setSubmitting(false);
    if (result.ok) {
      setFailure(null);
      setSettled(answer);
    } else {
      setFailure(result.message);
    }
  };

  if (settled !== null) {
    return (
      <div className={styles.form} data-settled="true">
        {form.title === "" ? null : <h3 className={styles.formTitle}>{form.title}</h3>}
        <dl className={styles.answerList}>
          {form.fields.map((field) => {
            const value = settled[field.key];
            if (value === undefined) return null;
            return (
              <div key={field.key} className={styles.answerRow}>
                <dt>{field.title ?? field.key}</dt>
                <dd>{answerText(field, value, t("Yes"), t("No"))}</dd>
              </div>
            );
          })}
        </dl>
      </div>
    );
  }

  return (
    <form className={styles.form} onSubmit={(event) => void handleSubmit(event)} noValidate>
      {form.title === "" ? null : <h3 className={styles.formTitle}>{form.title}</h3>}
      <Stack gap="sm">
        {form.fields.map((field) => {
          const label = field.title ?? field.key;
          const value = values[field.key];
          const error = errors[field.key];
          const options = (field.options ?? []).map((option) => ({
            value: option.value,
            label: option.label,
          }));

          if (field.type === "boolean") {
            return (
              <Checkbox
                key={field.key}
                label={label}
                description={field.description ?? undefined}
                checked={value === true}
                onChange={(event) => update(field.key, event.currentTarget.checked)}
                error={error}
              />
            );
          }

          if (field.type === "multiselect") {
            return (
              <MultiSelect
                key={field.key}
                label={label}
                description={field.description ?? undefined}
                placeholder={field.placeholder ?? undefined}
                withAsterisk={field.required}
                data={options}
                value={Array.isArray(value) ? value : []}
                onChange={(next) => update(field.key, next)}
                error={error}
              />
            );
          }

          if (field.type === "number" || field.type === "integer") {
            return (
              <NumberInput
                key={field.key}
                label={label}
                description={field.description ?? undefined}
                placeholder={field.placeholder ?? undefined}
                withAsterisk={field.required}
                value={typeof value === "number" || typeof value === "string" ? value : ""}
                onChange={(next) => update(field.key, next)}
                allowDecimal={field.type === "number"}
                {...(field.minimum === null ? {} : { min: field.minimum })}
                {...(field.maximum === null ? {} : { max: field.maximum })}
                error={error}
              />
            );
          }

          if (options.length > 0) {
            return (
              <Select
                key={field.key}
                label={label}
                description={field.description ?? undefined}
                placeholder={field.placeholder ?? undefined}
                withAsterisk={field.required}
                data={options}
                value={typeof value === "string" && value !== "" ? value : null}
                onChange={(next) => update(field.key, next ?? "")}
                error={error}
                clearable
              />
            );
          }

          return (
            <TextInput
              key={field.key}
              label={label}
              description={field.description ?? undefined}
              placeholder={field.placeholder ?? undefined}
              withAsterisk={field.required}
              value={typeof value === "string" ? value : ""}
              onChange={(event) => update(field.key, event.currentTarget.value)}
              error={error}
            />
          );
        })}
      </Stack>
      {failure === null ? null : (
        <p className={styles.formFailure} role="alert">
          {failure}
        </p>
      )}
      <Button
        type="submit"
        loading={submitting}
        disabled={submitting}
        className={styles.formSubmit}
      >
        {t("Send answer")}
      </Button>
    </form>
  );
}
