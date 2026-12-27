import { afterEach, expect, it, vi } from "vitest";
import { guardLinks, linkTarget, linkedFile } from "@/lib/link-guard";

let stop = () => {};
afterEach(() => {
  stop();
  document.body.innerHTML = "";
});
const click = (selector: string, type = "click", button = 0) => {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    button,
  });
  document.querySelector(selector)!.dispatchEvent(event);
  return event;
};

it("never lets a clicked website replace the app window", () => {
  const onLink = vi.fn();
  stop = guardLinks(onLink);
  document.body.innerHTML =
    '<a href="https://example.com/paper"><b>paper</b></a>';
  expect(click("b").defaultPrevented).toBe(true);
  expect(click("b", "auxclick", 1).defaultPrevented).toBe(true);
  expect(onLink).toHaveBeenCalledTimes(2);
  expect(onLink).toHaveBeenCalledWith({
    kind: "external",
    href: "https://example.com/paper",
  });
});
it("leaves right-clicks, downloads and links handled elsewhere alone", () => {
  const onLink = vi.fn();
  stop = guardLinks(onLink);
  document.body.innerHTML =
    '<a id="d" download="x.zip" href="blob:x">x</a><a id="h" href="https://a.b">y</a>';
  document
    .querySelector("#h")!
    .addEventListener("click", (e) => e.preventDefault());
  click("#d");
  click("#h");
  click("#h", "auxclick", 2);
  expect(onLink).not.toHaveBeenCalled();
});
it("tells project files from web links", () => {
  expect(linkTarget("sections/my%20intro.tex#L12")).toEqual({
    kind: "file",
    path: "sections/my intro.tex",
  });
  expect(linkTarget("./main.tex")).toEqual({ kind: "file", path: "main.tex" });
  expect(linkTarget("//example.com")).toEqual({
    kind: "external",
    href: "https://example.com",
  });
  expect(linkTarget("#user-content-fn-1")).toEqual({ kind: "none" });
  expect(linkTarget("")).toEqual({ kind: "none" });
});

it("finds project files the assistant links by their full path", () => {
  const files = [
    { relativePath: "main.tex", absolutePath: "C:\\Papers\\A\\main.tex" },
    { relativePath: "sec/b.tex", absolutePath: "/Users/x/A/sec/b.tex" },
  ];
  const open = (href: string) => {
    const target = linkTarget(href);
    return target.kind === "file" && linkedFile(files, target.path);
  };
  expect(open("C:/Papers/A/main.tex:12")).toBe(files[0]);
  expect(open("/c:/papers/a/main.tex#L3")).toBe(files[0]);
  expect(open("/Users/x/A/sec/b.tex")).toBe(files[1]);
  expect(open("sec/b.tex")).toBe(files[1]);
  expect(open("C:/Other/main.tex")).toBeUndefined();
  expect(linkTarget("https://example.com").kind).toBe("external");
});
