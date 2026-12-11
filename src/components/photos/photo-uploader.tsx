"use client";

import {useEffect, useRef, useState} from "react";
import {useTranslations} from "next-intl";
import {useRouter} from "@/i18n/navigation";
import {savePhotoMetadataAction} from "@/features/module-photos/actions";
import {createClient} from "@/lib/supabase/client";
import {MODULE_PHOTOS_BUCKET, modulePhotoObjectPath} from "@/lib/storage/module-photos";
import {
  collectAcceptedModulePhotos,
  mapWithConcurrency,
  MODULE_PHOTO_UPLOAD_CONCURRENCY,
  summarizeBatchPhotoUpload,
  type AcceptedModulePhoto,
} from "@/lib/storage/module-photo-batch";
import {TouchButton} from "@/components/ui/touch-button";
import {
  STORAGE_UPLOAD_TIMEOUT_MS,
  bytesToMb,
  createLocalPhotoPreviewUrl,
  materializePhotoFile,
  PhotoUploadTimeoutError,
  revokeLocalPhotoPreviewUrl,
  summarizeStorageError,
  summarizeThrownException,
  withTimeout,
  type ClientStorageStatus,
  type ClientUploadStage,
  type PhotoUploadFailureCode,
} from "@/lib/storage/prepare-module-photo";

type PhotoSource = "camera" | "gallery";

type PendingPhoto = AcceptedModulePhoto & {
  previewUrl: string;
  source: PhotoSource;
};

function logPhotoUpload(event: string, details: Record<string, unknown>) {
  console.info("[photo-upload]", event, details);
}

function logPhotoUploadFailure(code: PhotoUploadFailureCode, details: Record<string, unknown>) {
  console.error("[photo-upload]", code, details);
}

async function uploadOnePendingPhoto(input: {
  moduleId: string;
  photo: PendingPhoto;
  caption: string | null;
}): Promise<{ok: true} | {ok: false; code: PhotoUploadFailureCode}> {
  const {moduleId, photo, caption} = input;
  const {file, mimeType, originalFileName, originalMimeType, originalByteSize, source} = photo;
  let clientStage: ClientUploadStage = "FILE_MATERIALIZE";
  let storageStatus: ClientStorageStatus = "NOT_STARTED";

  try {
    const uploadFile = await materializePhotoFile(file, mimeType);
    logPhotoUpload("MATERIALIZE_OK", {
      source,
      moduleId,
      originalFileName,
      originalMimeType,
      originalByteSize,
      originalSizeMb: bytesToMb(originalByteSize),
      materializedFileName: uploadFile.name,
      normalizedMimeType: mimeType,
      materializedByteSize: uploadFile.size,
      materializedSizeMb: bytesToMb(uploadFile.size),
    });

    const path = modulePhotoObjectPath(moduleId, uploadFile.name);
    logPhotoUpload("STORAGE_UPLOAD_START", {
      source,
      moduleId,
      storagePath: path,
      normalizedMimeType: mimeType,
      materializedByteSize: uploadFile.size,
    });

    clientStage = "STORAGE_UPLOAD";
    const supabase = createClient();
    const upload = await withTimeout(
      supabase.storage.from(MODULE_PHOTOS_BUCKET).upload(path, uploadFile, {
        contentType: mimeType,
        upsert: false,
      }),
      STORAGE_UPLOAD_TIMEOUT_MS,
    );

    if (upload.error) {
      storageStatus = "FAILED";
      const storageError = summarizeStorageError(upload.error);
      logPhotoUploadFailure("STORAGE_UPLOAD_FAILED", {
        source,
        moduleId,
        originalFileName,
        originalMimeType,
        normalizedMimeType: mimeType,
        originalByteSize,
        materializedByteSize: uploadFile.size,
        storagePath: path,
        storageError,
        storage: storageStatus,
        stage: clientStage,
      });
      return {ok: false, code: "STORAGE_UPLOAD_FAILED"};
    }

    storageStatus = "SUCCESS";
    logPhotoUpload("STORAGE_UPLOAD_OK", {
      source,
      moduleId,
      storagePath: path,
      materializedByteSize: uploadFile.size,
      storage: storageStatus,
    });

    clientStage = "METADATA_ACTION";
    const saved = await savePhotoMetadataAction({
      moduleId,
      storagePath: path,
      fileName: uploadFile.name,
      mimeType,
      byteSize: uploadFile.size,
      caption,
    });

    if (!saved.ok) {
      logPhotoUploadFailure("METADATA_SAVE_FAILED", {
        source,
        moduleId,
        storagePath: path,
        fileName: uploadFile.name,
        mimeType,
        byteSize: uploadFile.size,
        actionCode: saved.code,
        storage: storageStatus,
        stage: clientStage,
        serverStage: saved.serverStage ?? saved.stage ?? "NONE",
        thrownName: saved.thrownName ?? "NONE",
        dbCode: saved.dbCode ?? null,
        dbMessage: saved.dbMessage ?? null,
        insertReached: saved.insertReached ?? false,
        insertSucceeded: saved.insertSucceeded ?? false,
      });
      return {ok: false, code: "METADATA_SAVE_FAILED"};
    }

    logPhotoUpload("METADATA_SAVE_OK", {
      source,
      moduleId,
      storagePath: path,
      storage: storageStatus,
    });
    return {ok: true};
  } catch (caught) {
    const thrown = summarizeThrownException(caught);
    const code: PhotoUploadFailureCode =
      caught instanceof PhotoUploadTimeoutError
        ? "STORAGE_UPLOAD_TIMEOUT"
        : clientStage === "FILE_MATERIALIZE"
          ? "MATERIALIZE_FAILED"
          : clientStage === "STORAGE_UPLOAD"
            ? "STORAGE_UPLOAD_FAILED"
            : "METADATA_SAVE_FAILED";
    logPhotoUploadFailure(code, {
      source,
      moduleId,
      originalFileName,
      originalMimeType,
      normalizedMimeType: mimeType,
      originalByteSize,
      storage: storageStatus,
      stage: clientStage,
      thrownName: thrown.thrownName,
      thrownMessage: thrown.thrownMessage,
    });
    return {ok: false, code};
  }
}

export function PhotoUploader({moduleId}: {moduleId: string}) {
  const t = useTranslations();
  const router = useRouter();
  const [caption, setCaption] = useState("");
  const [pending, setPending] = useState(false);
  const [pendingPhotos, setPendingPhotos] = useState<PendingPhoto[]>([]);
  const [progress, setProgress] = useState<{done: number; total: number} | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [diagnosticCode, setDiagnosticCode] = useState<PhotoUploadFailureCode | null>(null);
  const pendingRef = useRef(false);
  const previewUrlsRef = useRef<string[]>([]);
  const cameraInputRef = useRef<HTMLInputElement>(null);

  function replacePreviewUrls(nextUrls: string[]) {
    for (const url of previewUrlsRef.current) {
      revokeLocalPhotoPreviewUrl(url);
    }
    previewUrlsRef.current = nextUrls;
  }

  useEffect(() => {
    return () => {
      for (const url of previewUrlsRef.current) {
        revokeLocalPhotoPreviewUrl(url);
      }
      previewUrlsRef.current = [];
    };
  }, []);

  function clearPendingSelection() {
    replacePreviewUrls([]);
    setPendingPhotos([]);
  }

  function onFiles(fileList: FileList | null, source: PhotoSource) {
    if (!fileList?.length || pendingRef.current) {
      return;
    }

    const selected =
      source === "camera" ? [fileList[0]].filter((file): file is File => Boolean(file)) : Array.from(fileList);

    logPhotoUpload("FILES_SELECTED", {
      source,
      moduleId,
      selectedCount: selected.length,
    });

    const {accepted, rejected} = collectAcceptedModulePhotos(selected);
    if (accepted.length === 0) {
      const reason = rejected[0]?.reason ?? "UNSUPPORTED_TYPE";
      logPhotoUploadFailure(reason === "FILE_TOO_LARGE" ? "UNSUPPORTED_TYPE" : "UNSUPPORTED_TYPE", {
        source,
        moduleId,
        rejected: rejected.map((item) => item.originalFileName),
        reason,
      });
      setDiagnosticCode("UNSUPPORTED_TYPE");
      setError(
        reason === "FILE_TOO_LARGE" ? t("photos.fileTooLarge") : t("errors.UPLOAD_FAILED"),
      );
      setStatusMessage(null);
      return;
    }

    const nextPending: PendingPhoto[] = accepted.map((item) => ({
      ...item,
      previewUrl: createLocalPhotoPreviewUrl(item.file),
      source,
    }));
    replacePreviewUrls(nextPending.map((item) => item.previewUrl));
    setError(null);
    setDiagnosticCode(null);
    setStatusMessage(
      rejected.length > 0
        ? t("photos.someSkipped", {skipped: rejected.length, selected: selected.length})
        : null,
    );
    setPendingPhotos(nextPending);
    logPhotoUpload("PREVIEW_READY", {
      source,
      moduleId,
      acceptedCount: nextPending.length,
      rejectedCount: rejected.length,
    });
  }

  function onRetake() {
    if (pendingRef.current) {
      return;
    }

    const reopenCamera = pendingPhotos.length === 1 && pendingPhotos[0]?.source === "camera";
    clearPendingSelection();
    setStatusMessage(null);
    logPhotoUpload("PREVIEW_DISCARDED", {moduleId, reopenCamera});
    if (reopenCamera) {
      cameraInputRef.current?.click();
    }
  }

  async function onSave() {
    const selected = pendingPhotos;
    if (selected.length === 0 || pendingRef.current) {
      return;
    }

    pendingRef.current = true;
    setPending(true);
    setError(null);
    setDiagnosticCode(null);
    setStatusMessage(null);
    setProgress({done: 0, total: selected.length});

    const captionValue = caption.trim() || null;
    let completed = 0;

    const results = await mapWithConcurrency(
      selected,
      MODULE_PHOTO_UPLOAD_CONCURRENCY,
      async (photo) => {
        const result = await uploadOnePendingPhoto({
          moduleId,
          photo,
          caption: captionValue,
        });
        completed += 1;
        setProgress({done: completed, total: selected.length});
        return result;
      },
    );

    const summary = summarizeBatchPhotoUpload(results);
    clearPendingSelection();
    setCaption("");
    setProgress(null);

    if (summary.succeeded > 0) {
      router.refresh();
    }

    if (summary.failed === 0) {
      setStatusMessage(
        summary.total === 1
          ? t("photos.addedOne")
          : t("photos.addedMany", {count: summary.succeeded}),
      );
    } else if (summary.succeeded === 0) {
      setDiagnosticCode("STORAGE_UPLOAD_FAILED");
      setError(t("errors.UPLOAD_FAILED"));
      setStatusMessage(null);
    } else {
      setStatusMessage(
        t("photos.addedPartial", {ok: summary.succeeded, total: summary.total}),
      );
      setError(t("photos.someFailed", {failed: summary.failed}));
    }

    pendingRef.current = false;
    setPending(false);
  }

  const multi = pendingPhotos.length > 1;
  const primaryPreview = pendingPhotos[0] ?? null;

  return (
    <form className="space-y-3" onSubmit={(event) => event.preventDefault()}>
      <label className="block">
        <span className="text-xs font-bold uppercase text-loxam-muted">{t("photos.caption")}</span>
        <input
          value={caption}
          onChange={(event) => setCaption(event.target.value)}
          disabled={pending}
          className="mt-2 min-h-14 w-full border-2 border-loxam-line px-3 text-base"
        />
      </label>
      <input
        id="module-photo-camera"
        ref={cameraInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        capture="environment"
        disabled={pending}
        className="sr-only"
        onChange={(event) => {
          onFiles(event.target.files, "camera");
          event.target.value = "";
        }}
      />
      <input
        id="module-photo-gallery"
        type="file"
        accept="image/jpeg,image/png,image/webp"
        multiple
        disabled={pending}
        className="sr-only"
        onChange={(event) => {
          onFiles(event.target.files, "gallery");
          event.target.value = "";
        }}
      />
      {pendingPhotos.length > 0 ? (
        <div className="space-y-3">
          {multi ? (
            <>
              <p className="text-sm font-black uppercase tracking-wide text-loxam-muted">
                {t("photos.selectedCount", {count: pendingPhotos.length})}
              </p>
              <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                {pendingPhotos.map((photo) => (
                  <div
                    key={photo.previewUrl}
                    className="overflow-hidden border-2 border-loxam-black bg-loxam-paper"
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={photo.previewUrl}
                      alt=""
                      className="aspect-square h-auto w-full object-cover"
                    />
                  </div>
                ))}
              </div>
            </>
          ) : primaryPreview ? (
            <div className="overflow-hidden border-2 border-loxam-black bg-loxam-paper">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={primaryPreview.previewUrl}
                alt=""
                className="mx-auto block h-auto max-h-[min(60vh,28rem)] w-full max-w-full object-contain"
              />
            </div>
          ) : null}
          <TouchButton
            variant="secondary"
            className="min-h-20 text-xl"
            disabled={pending}
            onClick={onRetake}
          >
            {t("photos.retake")}
          </TouchButton>
          <TouchButton className="min-h-20 text-xl" disabled={pending} onClick={() => void onSave()}>
            {pending
              ? progress
                ? t("photos.uploadingProgress", {
                    done: progress.done,
                    total: progress.total,
                  })
                : t("photos.uploading")
              : multi
                ? t("photos.saveMany", {count: pendingPhotos.length})
                : t("photos.save")}
          </TouchButton>
        </div>
      ) : (
        <>
          <label
            htmlFor="module-photo-camera"
            className={`flex min-h-20 items-center justify-center bg-loxam-red text-xl font-black uppercase text-white ${
              pending ? "pointer-events-none opacity-60" : "cursor-pointer"
            }`}
          >
            {t("photos.capture")}
          </label>
          <label
            htmlFor="module-photo-gallery"
            className={`flex min-h-16 items-center justify-center border-2 border-loxam-black bg-white text-sm font-black uppercase ${
              pending ? "pointer-events-none opacity-60" : "cursor-pointer"
            }`}
          >
            {t("photos.gallery")}
          </label>
        </>
      )}
      {statusMessage ? (
        <p className="text-sm font-bold text-loxam-black">{statusMessage}</p>
      ) : null}
      {error ? (
        <div>
          <p className="text-sm font-bold text-loxam-occupied">{error}</p>
          {diagnosticCode ? (
            <p className="mt-1 text-xs font-bold uppercase tracking-wide text-loxam-muted">
              Code: {diagnosticCode}
            </p>
          ) : null}
        </div>
      ) : null}
    </form>
  );
}
