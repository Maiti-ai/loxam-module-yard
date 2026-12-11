import assert from "node:assert/strict";
import {describe, it} from "node:test";
import {
  collectAcceptedModulePhotos,
  mapWithConcurrency,
  MODULE_PHOTO_MAX_BYTES,
  summarizeBatchPhotoUpload,
} from "./module-photo-batch";
import {modulePhotoObjectPath} from "./module-photos";

function file(name: string, type: string, size = 4) {
  return new File([new Uint8Array(size)], name, {type});
}

describe("module photo multi-upload helpers", () => {
  it("accepts a single valid photo (regression)", () => {
    const result = collectAcceptedModulePhotos([file("a.jpg", "image/jpeg")]);
    assert.equal(result.accepted.length, 1);
    assert.equal(result.rejected.length, 0);
    assert.equal(result.accepted[0]?.mimeType, "image/jpeg");
  });

  it("accepts multiple valid photos from one selection", () => {
    const result = collectAcceptedModulePhotos([
      file("a.jpg", "image/jpeg"),
      file("b.png", "image/png"),
      file("c.webp", "image/webp"),
    ]);
    assert.equal(result.accepted.length, 3);
    assert.equal(result.rejected.length, 0);
  });

  it("keeps valid photos when one invalid file is mixed in", () => {
    const result = collectAcceptedModulePhotos([
      file("ok.jpg", "image/jpeg"),
      file("bad.pdf", "application/pdf"),
      file("ok2.png", "image/png"),
    ]);
    assert.equal(result.accepted.length, 2);
    assert.equal(result.rejected.length, 1);
    assert.equal(result.rejected[0]?.reason, "UNSUPPORTED_TYPE");
  });

  it("rejects oversized files without blocking smaller valid ones", () => {
    const result = collectAcceptedModulePhotos(
      [
        file("big.jpg", "image/jpeg", MODULE_PHOTO_MAX_BYTES + 1),
        file("ok.jpg", "image/jpeg", 100),
      ],
      {maxBytes: MODULE_PHOTO_MAX_BYTES},
    );
    assert.equal(result.accepted.length, 1);
    assert.equal(result.accepted[0]?.originalFileName, "ok.jpg");
    assert.equal(result.rejected.length, 1);
    assert.equal(result.rejected[0]?.reason, "FILE_TOO_LARGE");
  });

  it("summarizes partial batch failures without wiping successes", () => {
    assert.deepEqual(
      summarizeBatchPhotoUpload([{ok: true}, {ok: true}, {ok: false}]),
      {total: 3, succeeded: 2, failed: 1},
    );
    assert.deepEqual(summarizeBatchPhotoUpload([{ok: true}]), {
      total: 1,
      succeeded: 1,
      failed: 0,
    });
  });

  it("runs mapWithConcurrency with limited parallelism and stable order", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const started: number[] = [];

    const results = await mapWithConcurrency([1, 2, 3, 4, 5], 2, async (value, index) => {
      started.push(index);
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      return value * 10;
    });

    assert.deepEqual(results, [10, 20, 30, 40, 50]);
    assert.ok(maxInFlight <= 2);
    assert.deepEqual(started.slice(0, 2).sort(), [0, 1]);
  });

  it("generates unique storage paths for rapid multi uploads", () => {
    const paths = new Set(
      Array.from({length: 20}, (_, i) =>
        modulePhotoObjectPath("mod-1", `photo-${i}.jpg`, undefined),
      ),
    );
    assert.equal(paths.size, 20);
  });
});
