// The shared blob cache for project images in Markdown. A reference-counted
// entry reuses one in-flight or resolved fetch among the references currently
// shown and is dropped as soon as its last reference is released, so a later
// mount after a file replacement fetches fresh bytes. A token change clears
// every entry: a blob fetched under one session's token is never served under
// another. Keys are built by the caller (project, path and the file's revision).

interface CacheEntry {
  refs: number;
  promise: Promise<Blob>;
}

export interface ImageBlobHandle {
  promise: Promise<Blob>;
  release: () => void;
}

export class ProjectImageCache {
  private entries = new Map<string, CacheEntry>();
  private token: string | null | undefined;

  get size(): number {
    return this.entries.size;
  }

  acquire(key: string, token: string | null, load: () => Promise<Blob>): ImageBlobHandle {
    if (this.token !== token) {
      this.entries.clear();
      this.token = token;
    }
    let entry = this.entries.get(key);
    if (entry === undefined) {
      const loading = load();
      const created: CacheEntry = { refs: 0, promise: loading };
      created.promise = loading.catch((error: unknown) => {
        // A failure is not kept: a later reference can try again.
        if (this.entries.get(key) === created) this.entries.delete(key);
        throw error;
      });
      this.entries.set(key, created);
      entry = created;
    }
    const joined = entry;
    joined.refs += 1;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      // Only the entry this handle joined is affected: a token change or a
      // failure may already have removed it, or a newer entry may hold the key.
      if (this.entries.get(key) === joined) {
        joined.refs -= 1;
        if (joined.refs === 0) this.entries.delete(key);
      }
    };
    return { promise: joined.promise, release };
  }
}

export const projectImageCache = new ProjectImageCache();
