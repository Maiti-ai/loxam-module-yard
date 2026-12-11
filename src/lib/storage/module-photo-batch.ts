import {normalizePhotoMimeType, type ModulePhotoMimeType} from "@/lib/storage/prepare-module-photo";

/** Matches Supabase bucket file_size_limit for module-photos (20 MiB). */
export const MODULE_PHOTO_MAX_BYTES = 20 * 1024 * 1024;

/** Cap parallel Storage + metadata uploads to avoid flooding the browser/network. */
export const MODULE_PHOTO_UPLOAD_CONCURRENCY = 3;

export type AcceptedModulePhoto = {
  file: File;
  mimeType: ModulePhotoMimeType;
  originalFileName: string;
  originalMimeType: string;
  originalByteSize: number;
};

export type RejectedModulePhoto = {
  originalFileName: string;
  reason: "UNSUPPORTED_TYPE" | "FILE_TOO_LARGE";
};

export type CollectedModulePhotos = {
  accepted: AcceptedModulePhoto[];
  rejected: RejectedModulePhoto[];
};

export function collectAcceptedModulePhotos(
  files: ArrayLike<File> | Iterable<File>,
  options?: {maxBytes?: number},
): CollectedModulePhotos {
  const maxBytes = options?.maxBytes ?? MODULE_PHOTO_MAX_BYTES;
  const list = Array.from(files as ArrayLike<File>);
  const accepted: AcceptedModulePhoto[] = [];
  const rejected: RejectedModulePhoto[] = [];

  for (const file of list) {
    const originalFileName = file.name || "photo";
    const originalMimeType = file.type || "";
    const originalByteSize = file.size;
    const mimeType = normalizePhotoMimeType(file.type, file.name);

    if (!mimeType) {
      rejected.push({originalFileName, reason: "UNSUPPORTED_TYPE"});
      continue;
    }
    if (originalByteSize > maxBytes) {
      rejected.push({originalFileName, reason: "FILE_TOO_LARGE"});
      continue;
    }

    accepted.push({
      file,
      mimeType,
      originalFileName,
      originalMimeType,
      originalByteSize,
    });
  }

  return {accepted, rejected};
}

export type BatchUploadItemResult<T> =
  | {ok: true; value: T}
  | {ok: false; error: unknown};

export type BatchUploadSummary = {
  total: number;
  succeeded: number;
  failed: number;
};

export function summarizeBatchPhotoUpload(results: ReadonlyArray<{ok: boolean}>): BatchUploadSummary {
  const succeeded = results.filter((item) => item.ok).length;
  return {
    total: results.length,
    succeeded,
    failed: results.length - succeeded,
  };
}

/**
 * Run async work over items with a fixed concurrency pool.
 * Order of results matches the input order.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) {
    return [];
  }

  const limit = Math.max(1, Math.min(concurrency, items.length));
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function runWorker() {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await worker(items[index] as T, index);
    }
  }

  await Promise.all(Array.from({length: limit}, () => runWorker()));
  return results;
}
