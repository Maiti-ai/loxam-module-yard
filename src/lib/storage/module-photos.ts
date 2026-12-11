import {MODULE_PHOTOS_BUCKET} from "@/lib/env";

export {MODULE_PHOTOS_BUCKET};

export const MODULE_PHOTO_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
] as const;

export function modulePhotoObjectPath(
  moduleId: string,
  fileName: string,
  uniqueToken?: string,
) {
  const safeName = fileName.replace(/[^a-zA-Z0-9._-]+/g, "_");
  // Token must stay unique across rapid multi-select uploads (same millisecond).
  const token =
    uniqueToken ??
    `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `${moduleId}/${token}-${safeName}`;
}
