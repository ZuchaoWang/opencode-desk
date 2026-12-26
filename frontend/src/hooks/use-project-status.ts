import { useCallback, useEffect, useRef } from "react";
import {
  useProjectAutomationsQuery,
  useProjectGitQuery,
  useProjectTimesQuery,
} from "../api/deskApi";
import { useAppSelector } from "../store";

// `withTimes` is for the project page's Status, the only view that shows the
// folder's times; a conversation's Status does not read them.
export function useProjectStatus(projectId: string, withTimes = false) {
  const git = useProjectGitQuery(projectId, { refetchOnMountOrArgChange: true });
  const times = useProjectTimesQuery(projectId, {
    refetchOnMountOrArgChange: true,
    skip: !withTimes,
  });
  const automations = useProjectAutomationsQuery(projectId, { refetchOnMountOrArgChange: true });
  const filesVersion = useAppSelector((state) => state.conversation.filesVersions[projectId] ?? 0);
  const turnEnds = useAppSelector((state) => state.conversation.turnEnds);
  const lastTurn = useRef(turnEnds);
  const lastFiles = useRef(filesVersion);
  const { refetch: refreshGit } = git;
  const { refetch: refreshTimes } = times;
  const { refetch: refreshAutomations } = automations;
  const refresh = useCallback(() => {
    void refreshGit();
    if (withTimes) void refreshTimes();
    void refreshAutomations();
  }, [refreshGit, refreshTimes, refreshAutomations, withTimes]);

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

  return { git, automations, times };
}
