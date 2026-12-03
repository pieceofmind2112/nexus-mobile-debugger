/** Saves text as a local file (a Blob URL; nothing leaves this computer). */
export function downloadText(filename: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.rel = "noopener";
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** A file name segment from an id: only characters that are safe everywhere. */
export const fileSafe = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 80);
