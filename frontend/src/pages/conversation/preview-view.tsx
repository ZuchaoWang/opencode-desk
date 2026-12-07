// The preview region of the Files view: the small heading, the preview box,
// and the note under it. On mobile the box replaces the browser (the shell
// swaps the panel for the conversation body); on desktop the region is the
// lower half of the view once a file is open.
import { FilePreview } from "../../components_reusable/file-preview";
import { useTranslation } from "../../hooks/use-language";
import files from "../../styles/files.module.css";

export interface PreviewViewProps {
  projectId: string;
  path: string;
  // Bumped when an upload by this browser wrote `path`: the preview refetches.
  uploadVersion: number;
  onBack: () => void;
}

export function PreviewView({ projectId, path, uploadVersion, onBack }: PreviewViewProps) {
  const { t } = useTranslation();
  const name = path.split("/").pop() ?? path;
  return (
    <section className={files.previewSection} aria-label={t("File preview")}>
      <p className={files.previewLabel}>{t("File preview")}</p>
      <FilePreview
        projectId={projectId}
        path={path}
        name={name}
        uploadVersion={uploadVersion}
        onBack={onBack}
      />
      <p className={files.note}>{t("Local version history is saved automatically.")}</p>
    </section>
  );
}
