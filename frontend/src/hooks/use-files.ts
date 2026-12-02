// Wires the live events to the file browser. The slice counts `files.changed`
// events per project and turn ends; this hook turns a new count into an RTK
// Query invalidation, which refetches every mounted directory listing of the
// project. The open preview watches the same count itself.

import { useEffect, useRef } from "react";
import { deskApi } from "../api/deskApi";
import { useAppDispatch, useAppSelector } from "../store";

export function useFiles(projectId: string): void {
  const dispatch = useAppDispatch();
  const filesVersion = useAppSelector((state) => state.conversation.filesVersions[projectId] ?? 0);
  const turnEnds = useAppSelector((state) => state.conversation.turnEnds);
  // The values the last run saw. A run that sees no change does nothing, so
  // React's double-mounted development effects do not invalidate fresh data.
  const lastSeen = useRef({ project: projectId, filesVersion, turnEnds });

  // biome-ignore lint/correctness/useExhaustiveDependencies: filesVersion and turnEnds are the refetch triggers for files.changed and turn ends, not values the effect reads
  useEffect(() => {
    const previous = lastSeen.current;
    lastSeen.current = { project: projectId, filesVersion, turnEnds };
    if (
      previous.project === projectId &&
      previous.filesVersion === filesVersion &&
      previous.turnEnds === turnEnds
    ) {
      return;
    }
    dispatch(deskApi.util.invalidateTags([{ type: "File", id: projectId }]));
  }, [dispatch, projectId, filesVersion, turnEnds]);
}
