// The Files browser: the project name with the Upload and New folder actions,
// the tree, and the open preview. On a PC with a file open the preview takes
// the whole panel and the tree steps aside until Back to files; on mobile
// the preview replaces the browser between the header and the bottom
// navigation (the shell handles the swap; the CSS here hides the browser
// around the preview). The lines that report an upload or a download stay
// above the preview on a PC while a file is open.

import type { FileEntry } from "@desk/contract";
import { Button, Loader, Modal, TextInput } from "@mantine/core";
import {
  Component,
  type FormEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";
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
import files from "../../styles/files.module.css";
import { type EntryNameProblem, validateEntryName } from "../../utils/file-name";
import { uploadTouchesOpenPath } from "../../utils/open-path";
import { PreviewView } from "./preview-view";

export interface FilesViewProps {
  projectId: string;
  // The project-relative path of the open preview, when one is open.
  openPath: string | null;
  onOpen: (path: string) => void;
  onPathChanged: (next: string | null) => void;
}

export function FilesView({ projectId, openPath, onOpen, onPathChanged }: FilesViewProps) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const token = useAppSelector((state) => state.auth.token);
  const projects = useProjectsQuery();
  useFiles(projectId);
  const { state: downloadState, downloading, download } = useFileDownload(projectId);

  const projectName =
    projects.data?.projects.find((project) => project.id === projectId)?.name ?? projectId;

  const inputRef = useRef<HTMLInputElement | null>(null);
  // The folder the file picker uploads into: "" for the root, set right
  // before the picker opens and cleared when it answers or is cancelled.
  const uploadTargetRef = useRef("");
  const titleRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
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

  // A cancelled picker leaves no files, so the target folder is cleared
  // without an upload; the input's `cancel` event is native only.
  useEffect(() => {
    const input = inputRef.current;
    if (input === null) return;
    const clearTarget = () => {
      uploadTargetRef.current = "";
    };
    input.addEventListener("cancel", clearTarget);
    return () => input.removeEventListener("cancel", clearTarget);
  }, []);

  // What the lines under the project's name say, as one value: it changes
  // whenever their text does, and with it the height they take. The tree
  // keeps its place then (see `SteadyTree`).
  const line = `${uploadError ?? ""}\n${
    downloadState.status === "failed" ? downloadState.message : downloadState.status
  }`;

  const openFile = (entry: FileEntry) => {
    onOpen(entry.path);
  };

  // Keeps the preview in step with the listing after a delete or a rename in
  // the tree: the path closes (or follows the rename) in the route or state
  // the caller owns.
  const changePreviewPath = (next: string | null) => {
    onPathChanged(next);
  };

  const openUploadPicker = (path: string) => {
    uploadTargetRef.current = path;
    inputRef.current?.click();
  };

  const uploadPicked = async (picked: FileList | null, targetPath: string) => {
    if (picked === null || picked.length === 0) return;
    setUploading(true);
    setUploadError(null);
    try {
      const { entries } = await uploadFiles(projectId, targetPath, Array.from(picked), token);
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
        <SteadyTree line={line} titleRef={titleRef} listRef={listRef}>
          <div className={files.folderTitle} ref={titleRef}>
            <p className={files.projectName}>{projectName}</p>
            <div className={files.folderActions}>
              <button
                type="button"
                className={files.treeButton}
                disabled={uploading}
                onClick={() => openUploadPicker("")}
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
              const target = uploadTargetRef.current;
              uploadTargetRef.current = "";
              void uploadPicked(event.target.files, target);
              event.target.value = "";
            }}
          />
          {uploadError !== null || downloadState.status !== "idle" ? (
            <div className={files.stateLine}>
              {uploadError !== null ? <p className={files.treeError}>{uploadError}</p> : null}
              {downloadState.status === "running" ? (
                <p className={files.treeEmpty} role="status">
                  <Loader size={14} aria-hidden="true" />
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
            downloading={downloading}
            onPreviewPathChanged={changePreviewPath}
            listRef={listRef}
            uploading={uploading}
            onUploadHere={openUploadPicker}
          />
        </SteadyTree>
      </div>
      {openPath !== null ? (
        <PreviewView
          projectId={projectId}
          path={openPath}
          uploadVersion={uploadVersion}
          onBack={() => onPathChanged(null)}
        />
      ) : null}
    </div>
  );
}

// The box that scrolls the element: the tree's own box in the desktop layout,
// the panel's body in the layouts where the whole view scrolls.
function scrollingBoxOf(element: HTMLElement): HTMLElement | null {
  for (let node: HTMLElement | null = element; node !== null; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if (overflowY === "auto" || overflowY === "scroll") return node;
  }
  return null;
}

// Where the tree begins on the screen, counted from the visible top of the
// box that scrolls it, and whether the project's name was in view.
interface TreePlace {
  top: number;
  nameInView: boolean;
}

interface SteadyTreeProps {
  line: string;
  titleRef: RefObject<HTMLDivElement | null>;
  listRef: RefObject<HTMLDivElement | null>;
  children: ReactNode;
}

// Holds the tree where it was on the screen when the lines under the
// project's name change their height: in the two layouts where the panel
// scrolls the whole view (a phone, a window under 560 px high) they take
// their height from that scroll. A browser's own scroll anchoring does not
// always give it back — Chromium skips one adjustment where the box it
// anchored on, a folder's chevron, has a change of its own since it was last
// laid out, and Safari has no scroll anchoring at all. React reads the
// screen before it changes the DOM and hands the reading back after, which
// no hook does, so this is a class.
class SteadyTree extends Component<SteadyTreeProps, Record<string, never>> {
  override getSnapshotBeforeUpdate(previous: SteadyTreeProps): TreePlace | null {
    return previous.line === this.props.line ? null : this.place();
  }

  override componentDidUpdate(
    _previous: SteadyTreeProps,
    _state: Readonly<Record<string, never>>,
    before: TreePlace | null,
  ): void {
    if (before === null) return;
    // The shift is what is left after anything the browser adjusted itself:
    // where it already kept the tree, the reading is where it was.
    const after = this.place();
    // Where the name was in view the lines push the tree down under it, as a
    // browser that adjusts does: the name stays and the rows move with it.
    if (after === null || after.top === before.top || before.nameInView) return;
    const list = this.props.listRef.current;
    const box = list === null ? null : scrollingBoxOf(list);
    if (box !== null) box.scrollTop += after.top - before.top;
  }

  // The reading, against the box that scrolls the tree. Null when the view
  // is not laid out — a preview has the panel, and the name has no box — or
  // when no box scrolls the tree.
  private place(): TreePlace | null {
    const list = this.props.listRef.current;
    const title = this.props.titleRef.current;
    if (list === null || title === null) return null;
    const box = scrollingBoxOf(list);
    if (box === null) return null;
    const titleBox = title.getBoundingClientRect();
    if (titleBox.height === 0) return null;
    const edge = box.getBoundingClientRect().top + box.clientTop;
    return {
      top: list.getBoundingClientRect().top - edge,
      nameInView: titleBox.bottom > edge,
    };
  }

  override render(): ReactNode {
    return this.props.children;
  }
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
