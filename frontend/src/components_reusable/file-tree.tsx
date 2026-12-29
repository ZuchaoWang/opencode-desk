// The project file tree: directory rows expand and collapse, file rows open
// the preview, and every row has a menu with rename and delete (folders add
// Upload here, files add copy relative path and download). Listings come from
// the backend, which already omits hidden entries; every path in this
// component comes from a listed entry, so there is no way to type an
// arbitrary path.
import type { FileEntry } from "@desk/contract";
import { Button, Loader, Menu, Modal, Stack, TextInput } from "@mantine/core";
import { IconChevronRight, IconDots, IconFile, IconFolder } from "@tabler/icons-react";
import { type FormEvent, type RefObject, useRef, useState } from "react";
import { useDeleteEntryMutation, useFilesQuery, useRenameEntryMutation } from "../api/deskApi";
import { useCopy } from "../hooks/use-copy";
import { useTranslation } from "../hooks/use-language";
import type { MessageKey } from "../i18n";
import styles from "../styles/files.module.css";
import { formatBytes } from "../utils/bytes";
import { type EntryNameProblem, validateEntryName } from "../utils/file-name";
import { sortEntries } from "../utils/file-sort";
import { openPathAfterRemove, openPathAfterRename } from "../utils/open-path";

type Dialog = { mode: "rename"; entry: FileEntry } | { mode: "delete"; entry: FileEntry };

interface TreeProps {
  projectId: string;
  // The path whose preview is open, for the row highlight.
  selectedPath: string | null;
  onOpen: (entry: FileEntry) => void;
  // Downloads a file through its row's menu, without opening its preview.
  onDownload: (entry: FileEntry) => void;
  // The paths whose download is running now; their row shows the wait.
  downloading: ReadonlySet<string>;
  // After a delete or a rename through the tree: the open preview path closes
  // when its entry is gone, or follows the rename to the new path.
  onPreviewPathChanged: (path: string | null) => void;
  // Opens the file picker to upload into the folder whose row asked.
  onUploadHere: (path: string) => void;
  // True while an upload from this view runs; Upload here waits for it.
  uploading: boolean;
  // The box that holds the list; the Files view keeps the tree's place in it
  // when the lines above change height.
  listRef?: RefObject<HTMLDivElement | null>;
}

// The label for a locally rejected name. The server's own sentences answer the
// conflicts that only it can see (403 hidden, 409 existing).
export function problemLabel(problem: EntryNameProblem, t: (key: MessageKey) => string): string {
  switch (problem) {
    case "empty":
      return t("Enter a name.");
    case "separator":
      return t("The name cannot contain a slash.");
    case "reserved":
      return t("That name is reserved.");
    case "too_long":
      return t("The name is too long.");
    case "control":
      return t("Remove control characters from the name.");
  }
}

// The error text for a failed listing or mutation: the server's sentence when
// it has one, a translated fallback when it does not (network failure). A
// rejected token is handled by the API layer. The query and mutation error
// union carries either the Desk shape or RTK's serialized form.
export function errorLabel(error: unknown, fallback: string): string {
  if (error === undefined || error === null || typeof error !== "object") return fallback;
  const message = (error as { message?: unknown }).message;
  return typeof message === "string" && message !== "" ? message : fallback;
}

// The row's menu trigger, kept by path so a closed dialog can hand the
// keyboard back to the row it came from.
type Triggers = Map<string, HTMLButtonElement>;

function DirNode({
  projectId,
  path,
  depth,
  selectedPath,
  onOpen,
  onDownload,
  downloading,
  onUploadHere,
  uploading,
  onDialog,
  triggers,
  copy,
  isRoot,
}: Omit<TreeProps, "onPreviewPathChanged" | "listRef"> & {
  path: string;
  depth: number;
  onDialog: (dialog: Dialog) => void;
  triggers: Triggers;
  copy: (text: string) => void;
  isRoot: boolean;
}) {
  const { t } = useTranslation();
  const query = useFilesQuery({ projectId, path });
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  if (query.isError) {
    return (
      <p className={styles.treeError}>
        {errorLabel(query.error, t("Could not load the files. Try again."))}
      </p>
    );
  }
  if (query.isLoading) {
    return <p className={styles.treeEmpty}>{t("Loading…")}</p>;
  }

  const entries = sortEntries(query.data?.entries ?? []);
  if (entries.length === 0) {
    return (
      <p className={styles.treeEmpty}>
        {isRoot ? t("No files in this project yet.") : t("This folder is empty.")}
      </p>
    );
  }

  return (
    <div>
      {entries.map((entry) => {
        const open = expanded[entry.path] === true;
        const selected = entry.kind === "file" && entry.path === selectedPath;
        const busy = entry.kind === "file" && downloading.has(entry.path);
        return (
          <div key={entry.path}>
            <div className={styles.row} data-selected={selected || undefined}>
              <button
                type="button"
                className={styles.rowMain}
                style={{ paddingInlineStart: 8 + depth * 16 }}
                aria-expanded={entry.kind === "dir" ? open : undefined}
                onClick={() => {
                  if (entry.kind === "dir") {
                    setExpanded((current) => ({ ...current, [entry.path]: !open }));
                  } else {
                    onOpen(entry);
                  }
                }}
              >
                {entry.kind === "dir" ? (
                  <>
                    <IconChevronRight
                      size={13}
                      className={styles.rowChevron}
                      data-open={open || undefined}
                      aria-hidden="true"
                    />
                    <IconFolder size={14} className={styles.rowIcon} aria-hidden="true" />
                  </>
                ) : (
                  <IconFile size={14} className={styles.rowIcon} aria-hidden="true" />
                )}
                <span className={styles.rowName}>{entry.name}</span>
                {entry.kind === "file" && entry.size !== null ? (
                  <span className={styles.rowSize}>{formatBytes(entry.size)}</span>
                ) : null}
              </button>
              <Menu withinPortal position="bottom-end">
                <Menu.Target>
                  <button
                    type="button"
                    className={styles.rowMenuButton}
                    aria-label={t("Actions")}
                    aria-busy={busy || undefined}
                    ref={(button) => {
                      if (button === null) triggers.delete(entry.path);
                      else triggers.set(entry.path, button);
                    }}
                  >
                    {busy ? (
                      <Loader size={14} aria-hidden="true" />
                    ) : (
                      <IconDots size={15} aria-hidden="true" />
                    )}
                  </button>
                </Menu.Target>
                <Menu.Dropdown>
                  {entry.kind === "dir" ? (
                    <Menu.Item disabled={uploading} onClick={() => onUploadHere(entry.path)}>
                      {t("Upload here")}
                    </Menu.Item>
                  ) : null}
                  <Menu.Item onClick={() => onDialog({ mode: "rename", entry })}>
                    {t("Rename")}
                  </Menu.Item>
                  {entry.kind === "file" ? (
                    <>
                      <Menu.Item onClick={() => copy(entry.path)}>
                        {t("Copy relative path")}
                      </Menu.Item>
                      <Menu.Item onClick={() => onDownload(entry)}>{t("Download")}</Menu.Item>
                    </>
                  ) : null}
                  <Menu.Item color="red" onClick={() => onDialog({ mode: "delete", entry })}>
                    {t("Delete")}
                  </Menu.Item>
                </Menu.Dropdown>
              </Menu>
            </div>
            {entry.kind === "dir" && open ? (
              <DirNode
                projectId={projectId}
                path={entry.path}
                depth={depth + 1}
                selectedPath={selectedPath}
                onOpen={onOpen}
                onDownload={onDownload}
                downloading={downloading}
                onUploadHere={onUploadHere}
                uploading={uploading}
                onDialog={onDialog}
                triggers={triggers}
                copy={copy}
                isRoot={false}
              />
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

export function FileTree({
  projectId,
  selectedPath,
  onOpen,
  onDownload,
  downloading,
  onPreviewPathChanged,
  onUploadHere,
  uploading,
  listRef,
}: TreeProps) {
  const { t } = useTranslation();
  const { copied, copy } = useCopy();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const triggers = useRef<Triggers>(new Map());

  // The dialog hands the keyboard back to the row's menu trigger once it is
  // gone; after a successful rename or delete the row itself is gone, and the
  // focus simply stays where the browser puts it.
  const closeDialog = () => {
    const path = dialog?.entry.path;
    setDialog(null);
    if (path !== undefined) {
      requestAnimationFrame(() => triggers.current.get(path)?.focus());
    }
  };

  return (
    <div className={styles.treeScroll} ref={listRef}>
      <DirNode
        projectId={projectId}
        path=""
        depth={0}
        selectedPath={selectedPath}
        onOpen={onOpen}
        onDownload={onDownload}
        downloading={downloading}
        onUploadHere={onUploadHere}
        uploading={uploading}
        onDialog={setDialog}
        triggers={triggers.current}
        copy={copy}
        isRoot
      />
      {copied ? <p className={styles.treeEmpty}>{t("Copied.")}</p> : null}
      {dialog === null ? null : dialog.mode === "rename" ? (
        <RenameDialog
          projectId={projectId}
          dialog={dialog}
          openPath={selectedPath}
          onPreviewPathChanged={onPreviewPathChanged}
          onClose={closeDialog}
        />
      ) : (
        <DeleteDialog
          projectId={projectId}
          dialog={dialog}
          openPath={selectedPath}
          onPreviewPathChanged={onPreviewPathChanged}
          onClose={closeDialog}
        />
      )}
    </div>
  );
}

function RenameDialog({
  projectId,
  dialog,
  openPath,
  onPreviewPathChanged,
  onClose,
}: {
  projectId: string;
  dialog: { mode: "rename"; entry: FileEntry };
  openPath: string | null;
  onPreviewPathChanged: (path: string | null) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [renameEntry, mutation] = useRenameEntryMutation();
  const [name, setName] = useState(dialog.entry.name);
  const [problem, setProblem] = useState<EntryNameProblem | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const validated = validateEntryName(name);
    if (validated !== null) {
      setProblem(validated);
      return;
    }
    setProblem(null);
    try {
      await renameEntry({ projectId, path: dialog.entry.path, name: name.trim() }).unwrap();
      // The open preview follows the rename (a preview under a renamed
      // directory keeps its place); the listing refetches through the tag.
      onPreviewPathChanged(openPathAfterRename(openPath, dialog.entry.path, name.trim()));
      onClose();
    } catch {
      // The error stays in the dialog through `mutation.error`.
    }
  };

  return (
    <Modal opened onClose={onClose} title={t("Rename")} size="sm" centered>
      <form className={styles.dialogForm} onSubmit={(event) => void submit(event)}>
        <TextInput
          label={t("New name")}
          value={name}
          maxLength={255}
          // Mantine's focus trap looks for this attribute on open; a plain
          // autoFocus attribute is ignored and focus lands on the close button.
          data-autofocus
          onChange={(event) => setName(event.currentTarget.value)}
        />
        {problem !== null ? <p className={styles.dialogError}>{problemLabel(problem, t)}</p> : null}
        {problem === null && mutation.isError ? (
          <p className={styles.dialogError}>
            {errorLabel(mutation.error, t("Could not rename. Try again."))}
          </p>
        ) : null}
        <div className={styles.dialogActions}>
          <Button variant="subtle" onClick={onClose}>
            {t("Cancel")}
          </Button>
          <Button type="submit" disabled={mutation.isLoading}>
            {t("Rename")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function DeleteDialog({
  projectId,
  dialog,
  openPath,
  onPreviewPathChanged,
  onClose,
}: {
  projectId: string;
  dialog: { mode: "delete"; entry: FileEntry };
  openPath: string | null;
  onPreviewPathChanged: (path: string | null) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [deleteEntry, mutation] = useDeleteEntryMutation();

  const confirm = async () => {
    try {
      await deleteEntry({ projectId, path: dialog.entry.path }).unwrap();
      // The open preview closes when its file or a parent directory is gone;
      // the listing refetches through the tag.
      onPreviewPathChanged(openPathAfterRemove(openPath, dialog.entry.path));
      onClose();
    } catch {
      // The error stays in the dialog through `mutation.error`.
    }
  };

  return (
    <Modal opened onClose={onClose} title={t("Delete")} size="sm" centered>
      <Stack gap="xs">
        <p style={{ margin: 0 }}>{t("Delete {name}?", { name: dialog.entry.name })}</p>
        {mutation.isError ? (
          <p className={styles.dialogError}>
            {errorLabel(mutation.error, t("Could not delete. Try again."))}
          </p>
        ) : null}
        <div className={styles.dialogActions}>
          {/* Focus starts on the safe action: a stray Enter cannot delete. */}
          <Button variant="subtle" onClick={onClose} data-autofocus>
            {t("Cancel")}
          </Button>
          <Button color="red" disabled={mutation.isLoading} onClick={() => void confirm()}>
            {t("Delete")}
          </Button>
        </div>
      </Stack>
    </Modal>
  );
}
