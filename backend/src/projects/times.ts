import { fstatSync } from "node:fs";
import { type ProjectTimesResponse, projectTimesResponseSchema } from "@desk/contract";
import type { ProjectHandle } from "./service.js";

const NANOSECONDS_PER_MILLISECOND = 1_000_000n;

// The project folder's own times, as the contract carries them. A filesystem
// that records no birth time reports `0n`, which becomes null rather than the
// epoch. Both times are cut to whole milliseconds.
export function projectTimesOf(birthtimeNs: bigint, mtimeNs: bigint): ProjectTimesResponse {
  return {
    createdAt: birthtimeNs === 0n ? null : Number(birthtimeNs / NANOSECONDS_PER_MILLISECOND),
    updatedAt: Number(mtimeNs / NANOSECONDS_PER_MILLISECOND),
  };
}

// One `fstat` of the directory the handle pins, so no name is looked up again:
// the answer describes the project `openProject` opened, whatever happened to
// the names since.
export function readProjectTimes(handle: ProjectHandle): ProjectTimesResponse {
  const info = fstatSync(handle.fd, { bigint: true });
  return projectTimesResponseSchema.parse(projectTimesOf(info.birthtimeNs, info.mtimeNs));
}
