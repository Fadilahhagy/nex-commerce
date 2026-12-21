const ALLOWED_IMAGE_MIME_TO_EXT: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

/**
 * Sanitize an internal redirect path (e.g. `?next=`) to prevent Open Redirect attacks.
 */
export function sanitizeRedirectPath(
  nextPath: string | null | undefined,
  fallback = "/"
): string {
  if (!nextPath || typeof nextPath !== "string") return fallback;
  const trimmed = nextPath.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.startsWith("/\\")) {
    return fallback;
  }
  return trimmed;
}

/**
 * Validate an image upload against strict MIME type, extension, and size limits (excluding SVG).
 */
export function validateImageUpload(
  file: File,
  maxBytes: number
): { ok: true; ext: string } | { ok: false; error: string } {
  const mappedExt = ALLOWED_IMAGE_MIME_TO_EXT[file.type];
  if (!mappedExt) {
    return {
      ok: false,
      error: "Format file tidak didukung. Gunakan JPG, PNG, atau WebP.",
    };
  }

  if (file.size <= 0 || file.size > maxBytes) {
    const maxMb = Math.round((maxBytes / (1024 * 1024)) * 10) / 10;
    return {
      ok: false,
      error: `Ukuran gambar harus kurang dari ${maxMb}MB.`,
    };
  }

  return { ok: true, ext: mappedExt };
}
