/** The assistants accept this many pictures in one message. */
export const MAX_CHAT_IMAGES = 4;
/** Larger pictures are scaled down by the models anyway. */
const MAX_SIDE = 1600;
const MAX_PNG = 3 * 1024 * 1024;

export const IMAGE_EXTENSIONS = [
  "png",
  "jpg",
  "jpeg",
  "webp",
  "gif",
  "bmp",
  "svg",
];

export function isImageName(name: string): boolean {
  return IMAGE_EXTENSIONS.includes(name.split(".").pop()?.toLowerCase() ?? "");
}

/** Any picture the app can draw, as the PNG or JPEG the assistants accept. */
export async function toChatImage(picture: Blob): Promise<string> {
  const url = URL.createObjectURL(picture);
  try {
    const image = new Image();
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error("This picture cannot be read."));
      image.src = url;
    });
    // An SVG without a size of its own reports 0.
    const width = image.naturalWidth || 800;
    const height = image.naturalHeight || 600;
    const scale = Math.min(1, MAX_SIDE / Math.max(width, height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("This picture cannot be read.");
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const png = canvas.toDataURL("image/png");
    if (png.length <= MAX_PNG) return png;
    // JPEG has no transparency: without this, clear areas turn black.
    context.globalCompositeOperation = "destination-over";
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.9);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function chatImageFromFile(
  bytes: Uint8Array,
  name: string,
): Promise<string> {
  // Only SVG needs its type; the others are recognised by their content.
  const type = /\.svg$/i.test(name) ? "image/svg+xml" : "";
  return toChatImage(new Blob([new Uint8Array(bytes)], { type }));
}

/** `@attachments/paper.pdf` is shown to people as `paper.pdf`. */
export function shownLabel(label: string): string {
  return label.replace(/^@attachments\//, "");
}
