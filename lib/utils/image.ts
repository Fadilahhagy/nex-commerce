export function cleanImageUrl(url: string | null | undefined): string | null {
  if (!url) return null;

  const trimmedUrl = url.trim();
  if (!trimmedUrl) return null;

  // Izinkan path relatif internal (dimulai dengan '/' tetapi bukan '//')
  if (trimmedUrl.startsWith("/") && !trimmedUrl.startsWith("//")) {
    return trimmedUrl;
  }

  // Konversi tautan halaman Unsplash menjadi URL gambar langsung
  if (trimmedUrl.includes("unsplash.com/photos/")) {
    const photoId = trimmedUrl.split("-").pop()?.split("?")[0];
    if (photoId && /^[a-zA-Z0-9_-]+$/.test(photoId)) {
      return `https://images.unsplash.com/photo-${photoId}?w=800&auto=format&fit=crop`;
    }
  }

  try {
    const parsed = new URL(trimmedUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}
