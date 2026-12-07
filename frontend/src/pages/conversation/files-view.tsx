// The Files browser: the project name with the Upload and New folder actions,
// the tree, and the open preview below it on desktop. On mobile a preview
// replaces the browser between the header and the bottom navigation (the shell
// handles the swap; the CSS here hides the browser around the preview).
//
// The view is two regions: the browser (the project's name with its actions,
// the state lines and the tree) and, with a file open, the preview. In the
// split layout each takes half of the view; see the style module.

import type { FileEntry } from "@desk/contract";
import { Button, Modal, TextInput } from "@mantine/core";
import { type FormEvent, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ApiError } from "../../api/client";
import {
  deskApi,
  uploadFiles,
  useCreateDirectoryMutation,
  useProjectsQuery,
} from "../../api/deskApi";
import { errorLabel, FileTree, problemLabel } from "../../components_reusable/file-tree";
import { useFileDownload } from "../../hooks/use-file-download";
import { useFiles } from "../../hooks/use-files";
import { useTranslation } from "../../hooks/use-language";
import { useAppDispatch, useAppSelector } from "../../store";
import { sessionExpired } from "../../store/session";
import { newChatPreviewChanged } from "../../store/ui-slice";
import files from "../../styles/files.module.css";
import { type EntryNameProblem, validateEntryName } from "../../utils/file-name";
import { uploadTouchesOpenPath } from "../../utils/open-path";
import { filesPath, previewPath as previewHref } from "../../utils/path";
import { PreviewView } from "./preview-view";

export interface FilesViewProps {
  projectId: string;
  // `null` in New Chat: the preview opens in local state, not in the URL.
  chatId: string | null;
  // The project-relative path of the open preview, when one is open.
  openPath: string | null;
  onBack: () => void;
}

export function FilesView({ projectId, chatId, openPath, onBack }: FilesViewProps) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const token = useAppSelector((state) => state.auth.token);
  const projects = useProjectsQuery();
  useFiles(projectId);
  const { state: downloadState, download } = useFileDownload(projectId);

  const projectName =
    projects.data?.projects.find((project) => project.id === projectId)?.name ?? projectId;

  const inputRef = useRef<HTMLInputElement | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  // Bumped when an upload wrote the path that is open: the preview refetches
  // through it, the way `filesVersion` refetches on a `files.changed` event.
  const [uploadVersion, setUploadVersion] = useState(0);
  // The path that counts is the one open when the upload finishes, not the
  // one open when it began: the decision reads this ref, which the render
  // keeps at the current path.
  const openPathRef = useRef(openPath);
  openPathRef.current = openPath;

  const openFile = (entry: FileEntry) => {
    if (chatId !== null) navigate(previewHref(projectId, chatId, entry.path));
    else dispatch(newChatPreviewChanged({ projectId, path: entry.path }));
  };

  // Keeps the preview in step with the listing after a delete or a rename in
  // the tree: the path closes (or follows the rename) in the URL, or in the
  // New Chat state when no session exists.
  const changePreviewPath = (next: string | null) => {
    if (chatId !== null) {
      navigate(next === null ? filesPath(projectId, chatId) : previewHref(projectId, chatId, next));
    } else if (next === null) {
      dispatch(newChatPreviewChanged(null));
    } else {
      dispatch(newChatPreviewChanged({ projectId, path: next }));
    }
  };

  const uploadPicked = async (picked: FileList | null) => {
    if (picked === null || picked.length === 0) return;
    setUploading(true);
    setUploadError(null);
    try {
      const { entries } = await uploadFiles(projectId, "", Array.from(picked), token);
      // No `files.changed` event comes back for the browser's own writes: the
      // listing refetches through the tag here.
      dispatch(deskApi.util.invalidateTags([{ type: "File", id: projectId }]));
      // When the upload wrote the path that is open now, bump the preview's
      // version so it refetches; any other upload leaves the preview alone.
      if (uploadTouchesOpenPath(entries, openPathRef.current)) {
        setUploadVersion((version) => version + 1);
      }
    } catch (error) {
      if (error instanceof ApiError && token !== null && error.status === 401) {
        dispatch(sessionExpired());
      }
      setUploadError(
        error instanceof ApiError && error.message !== ""
          ? error.message
          : t("Could not upload. Try again."),
      );
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className={files.files} data-preview-open={openPath !== null || undefined}>
      <div className={files.treeSection}>
        <div className={files.folderTitle}>
          <p className={files.projectName}>{projectName}</p>
          <div className={files.folderActions}>
            <button
              type="button"
              className={files.treeButton}
              disabled={uploading}
              onClick={() => inputRef.current?.click()}
            >
              {uploading ? t("Uploading…") : t("Upload")}
            </button>
            <NewFolderButton projectId={projectId} />
          </div>
        </div>
        <input
          ref={inputRef}
          type="file"
          multiple
          hidden
          onChange={(event) => {
            void uploadPicked(event.target.files);
            event.target.value = "";
          }}
        />
        {uploadError !== null || downloadState.status !== "idle" ? (
          <div className={files.stateLine}>
            {uploadError !== null ? <p className={files.treeError}>{uploadError}</p> : null}
            {downloadState.status === "running" ? (
              <p className={files.treeEmpty} role="status">
                {t("Downloading…")}
              </p>
            ) : downloadState.status === "failed" ? (
              <p className={files.treeError} role="alert">
                {downloadState.message}
              </p>
            ) : null}
          </div>
        ) : null}
        <FileTree
          projectId={projectId}
          selectedPath={openPath}
          onOpen={openFile}
          onDownload={(entry) => void download(entry)}
          onPreviewPathChanged={changePreviewPath}
        />
        {/* Without a file the note closes the browser region; with one it
            closes the preview region instead (PreviewView). */}
        {openPath === null ? (
          <p className={files.note}>{t("Local version history is saved automatically.")}</p>
        ) : null}
      </div>
      {openPath !== null ? (
        <>
          <div className={files.splitLine} aria-hidden="true" />
          <PreviewView
            projectId={projectId}
            path={openPath}
            uploadVersion={uploadVersion}
            onBack={onBack}
          />
        </>
      ) : null}
    </div>
  );
}

function NewFolderButton({ projectId }: { projectId: string }) {
  const { t } = useTranslation();
  const [createDirectory, mutation] = useCreateDirectoryMutation();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [problem, setProblem] = useState<EntryNameProblem | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);

  // The dialog hands the keyboard back to its trigger once it is gone, as the
  // rename and delete dialogs do. The modal is still mounted in this handler,
  // so the focus moves in the next frame.
  const close = () => {
    setOpen(false);
    setName("");
    setProblem(null);
    requestAnimationFrame(() => trigger.current?.focus());
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const validated = validateEntryName(name);
    if (validated !== null) {
      setProblem(validated);
      return;
    }
    setProblem(null);
    try {
      await createDirectory({ projectId, path: "", name: name.trim() }).unwrap();
      close();
    } catch {
      // The error stays in the dialog through `mutation.error`.
    }
  };

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={files.treeButton}
        onClick={() => setOpen(true)}
      >
        {t("New folder")}
      </button>
      {open ? (
        <Modal opened onClose={close} title={t("New folder")} size="sm" centered>
          <form className={files.dialogForm} onSubmit={(event) => void submit(event)}>
            <TextInput
              label={t("Folder name")}
              value={name}
              maxLength={255}
              // Mantine's focus trap looks for this attribute on open.
              data-autofocus
              onChange={(event) => setName(event.currentTarget.value)}
            />
            {problem !== null ? (
              <p className={files.dialogError}>{problemLabel(problem, t)}</p>
            ) : null}
            {problem === null && mutation.isError ? (
              <p className={files.dialogError}>
                {errorLabel(mutation.error, t("Could not create the folder. Try again."))}
              </p>
            ) : null}
            <div className={files.dialogActions}>
              <Button variant="subtle" onClick={close}>
                {t("Cancel")}
              </Button>
              <Button type="submit" disabled={mutation.isLoading}>
                {t("Create")}
              </Button>
            </div>
          </form>
        </Modal>
      ) : null}
    </>
  );
}
