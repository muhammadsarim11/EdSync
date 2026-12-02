// Lecture video/resource links are free-form URLs typed by instructors. Only a
// short allow-list of video hosts is ever put in an <iframe>; everything else
// is shown as an ordinary link that opens in a new tab.

// Cloudinary's free plan rejects video files above 100 MB.
export const MAX_RECORDING_BYTES = 100 * 1024 * 1024;

export const isHttpUrl = (
  value: string | undefined | null,
): value is string => {
  if (!value) return false;
  try {
    const { protocol } = new URL(value);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
};

const YOUTUBE_ID = /^[A-Za-z0-9_-]{6,20}$/;

// Returns a URL that can be safely embedded for a known video host, or null
// when the link should just be opened as-is.
export const toEmbedUrl = (value: string | undefined | null): string | null => {
  if (!isHttpUrl(value)) return null;
  const url = new URL(value);
  const host = url.hostname.replace(/^www\.|^m\./, "");

  if (
    host === "youtube.com" ||
    host === "youtu.be" ||
    host === "youtube-nocookie.com"
  ) {
    let id: string | null = null;
    if (host === "youtu.be") id = url.pathname.slice(1);
    else if (url.pathname === "/watch") id = url.searchParams.get("v");
    else {
      const m = url.pathname.match(/^\/(?:embed|shorts|live)\/([^/?#]+)/);
      id = m ? m[1] : null;
    }
    return id && YOUTUBE_ID.test(id)
      ? `https://www.youtube-nocookie.com/embed/${id}`
      : null;
  }

  if (host === "drive.google.com") {
    const m = url.pathname.match(/^\/file\/d\/([A-Za-z0-9_-]+)/);
    const id = m ? m[1] : url.searchParams.get("id");
    return id && /^[A-Za-z0-9_-]+$/.test(id)
      ? `https://drive.google.com/file/d/${id}/preview`
      : null;
  }

  if (host === "vimeo.com") {
    const m = url.pathname.match(/^\/(\d+)/);
    return m ? `https://player.vimeo.com/video/${m[1]}` : null;
  }

  return null;
};

export const formatMegabytes = (bytes: number) =>
  `${Math.round(bytes / (1024 * 1024))} MB`;
