import { useCallback, useEffect, useRef } from "react";
import { useProjectAutomationsQuery, useProjectGitQuery } from "../api/deskApi";
import { useAppSelector } from "../store";

export function useProjectStatus(projectId: string) {
  const git = useProjectGitQuery(projectId, { refetchOnMountOrArgChange: true });
  const automations = useProjectAutomationsQuery(projectId, { refetchOnMountOrArgChange: true });
  const filesVersion = useAppSelector((state) => state.conversation.filesVersions[projectId] ?? 0);
  const turnEnds = useAppSelector((state) => state.conversation.turnEnds);
  const lastTurn = useRef(turnEnds);
  const lastFiles = useRef(filesVersion);
  const { refetch: refreshGit } = git;
  const { refetch: refreshAutomations } = automations;
  const refresh = useCallback(() => {
    void refreshGit();
    void refreshAutomations();
  }, [refreshGit, refreshAutomations]);

  useEffect(() => {
    if (lastTurn.current === turnEnds) return;
    lastTurn.current = turnEnds;
    refresh();
  }, [turnEnds, refresh]);

  useEffect(() => {
    if (lastFiles.current === filesVersion) return;
    const timer = setTimeout(() => {
      lastFiles.current = filesVersion;
      refresh();
    }, 1000);
    return () => clearTimeout(timer);
  }, [filesVersion, refresh]);

  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") refresh();
    }, 30_000);
    return () => clearInterval(timer);
  }, [refresh]);

  return { git, automations };
}
