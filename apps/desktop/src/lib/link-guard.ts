/** What a clicked link should do, so that it never replaces Lemlio's own window. */
export type LinkTarget =
  | { kind: "external"; href: string }
  | { kind: "file"; path: string }
  | { kind: "none" };

export function linkTarget(href: string | null): LinkTarget {
  if (!href || href.startsWith("#")) return { kind: "none" };
  // Two letters or more: `C:/paper/main.tex` is a file on this computer.
  if (/^[a-z][a-z0-9+.-]+:/i.test(href)) return { kind: "external", href };
  if (href.startsWith("//")) return { kind: "external", href: `https:${href}` };
  // The assistant links project files, sometimes with a line: `main.tex#L12`.
  let path = href.replace(/[?#].*$/, "").replace(/:\d+(:\d+)?$/, "");
  try {
    path = decodeURIComponent(path);
  } catch {
    // Not encoded: a name with a plain "%" in it.
  }
  return { kind: "file", path: path.replace(/\\/g, "/").replace(/^\.?\//, "") };
}

/** The project file a link means, by its place in the project or its full path. */
export function linkedFile<
  T extends { relativePath: string; absolutePath: string },
>(files: T[], path: string): T | undefined {
  const plain = (value: string) =>
    value.replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase();
  const wanted = plain(path);
  return (
    files.find((f) => f.relativePath.replace(/\\/g, "/") === path) ??
    files.find((f) => plain(f.absolutePath) === wanted)
  );
}

/**
 * Takes over every link the page would otherwise follow itself. Following one
 * would load the website in place of the app, with no way back.
 */
export function guardLinks(onLink: (target: LinkTarget) => void) {
  const handle = (event: MouseEvent) => {
    if (event.type === "auxclick" && event.button !== 1) return;
    const anchor = (event.target as Element | null)?.closest?.("a");
    if (!anchor || event.defaultPrevented) return;
    const href = anchor.getAttribute("href");
    // The app's own downloads keep working.
    if (href === null || anchor.hasAttribute("download")) return;
    event.preventDefault();
    onLink(linkTarget(href));
  };
  document.addEventListener("click", handle);
  document.addEventListener("auxclick", handle);
  return () => {
    document.removeEventListener("click", handle);
    document.removeEventListener("auxclick", handle);
  };
}
