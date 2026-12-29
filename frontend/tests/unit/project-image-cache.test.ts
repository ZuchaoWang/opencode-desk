import { describe, expect, it } from "vitest";
import { ProjectImageCache } from "../../src/components_reusable/project-image-cache";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("ProjectImageCache", () => {
  it("fetches once among references and keeps the entry until the last release", async () => {
    const cache = new ProjectImageCache();
    const blob = new Blob(["image"]);
    let loads = 0;
    const load = () => {
      loads += 1;
      return Promise.resolve(blob);
    };
    const first = cache.acquire("project\u0000picture.png\u00000", "token-a", load);
    const second = cache.acquire("project\u0000picture.png\u00000", "token-a", load);
    expect(loads).toBe(1);
    expect(cache.size).toBe(1);
    expect(second.promise).toBe(first.promise);
    await expect(first.promise).resolves.toBe(blob);

    first.release();
    expect(cache.size).toBe(1);
    // Releasing the same handle twice does not drop another reference.
    first.release();
    expect(cache.size).toBe(1);
    second.release();
    expect(cache.size).toBe(0);
  });

  it("fetches again after the last reference is released", async () => {
    const cache = new ProjectImageCache();
    let loads = 0;
    const first = cache.acquire("project\u0000picture.png\u00000", "token-a", () => {
      loads += 1;
      return Promise.resolve(new Blob(["old"]));
    });
    first.release();
    expect(cache.size).toBe(0);

    const second = cache.acquire("project\u0000picture.png\u00000", "token-a", () => {
      loads += 1;
      return Promise.resolve(new Blob(["new"]));
    });
    expect(loads).toBe(2);
    expect(second.promise).not.toBe(first.promise);
    expect(cache.size).toBe(1);
    second.release();
    expect(cache.size).toBe(0);
  });

  it("never serves a blob fetched under another token", async () => {
    const cache = new ProjectImageCache();
    const oldBlob = new Blob(["old"]);
    const newBlob = new Blob(["new"]);
    let loads = 0;
    const oldHandle = cache.acquire("project\u0000picture.png\u00000", "token-a", () => {
      loads += 1;
      return Promise.resolve(oldBlob);
    });
    const newHandle = cache.acquire("project\u0000picture.png\u00000", "token-b", () => {
      loads += 1;
      return Promise.resolve(newBlob);
    });
    expect(loads).toBe(2);
    expect(newHandle.promise).not.toBe(oldHandle.promise);
    expect(cache.size).toBe(1);
    // Releasing the old handle must not drop the new token's entry.
    oldHandle.release();
    expect(cache.size).toBe(1);
    await expect(newHandle.promise).resolves.toBe(newBlob);
    newHandle.release();
    expect(cache.size).toBe(0);
  });

  it("fetches separately for keys that differ by revision", async () => {
    const cache = new ProjectImageCache();
    let loads = 0;
    const load = () => {
      loads += 1;
      return Promise.resolve(new Blob([`image ${loads}`]));
    };
    const first = cache.acquire("project\u0000picture.png\u00000", "token-a", load);
    const second = cache.acquire("project\u0000picture.png\u00001", "token-a", load);
    expect(loads).toBe(2);
    expect(cache.size).toBe(2);
    expect(second.promise).not.toBe(first.promise);
    first.release();
    expect(cache.size).toBe(1);
    second.release();
    expect(cache.size).toBe(0);
  });

  it("does not cache a failed fetch", async () => {
    const cache = new ProjectImageCache();
    const failed = cache.acquire("project\u0000missing.png\u00000", "token-a", () =>
      Promise.reject(new Error("not found")),
    );
    await expect(failed.promise).rejects.toThrow("not found");
    expect(cache.size).toBe(0);
    failed.release();
    expect(cache.size).toBe(0);
  });

  it("shares a pending fetch only until it settles", async () => {
    const cache = new ProjectImageCache();
    const pending = deferred<Blob>();
    let loads = 0;
    const first = cache.acquire("project\u0000picture.png\u00000", "token-a", () => {
      loads += 1;
      return pending.promise;
    });
    const second = cache.acquire("project\u0000picture.png\u00000", "token-a", () => {
      loads += 2;
      return Promise.resolve(new Blob(["unused"]));
    });
    expect(loads).toBe(1);
    expect(second.promise).toBe(first.promise);
    pending.resolve(new Blob(["done"]));
    await expect(second.promise).resolves.toBeInstanceOf(Blob);
    first.release();
    second.release();
    expect(cache.size).toBe(0);
  });
});
