import { expect, it } from "vitest";
import { clickedText, findInFiles, locateInSource } from "@/lib/pdf-source";

const source = [
  "\\section{Introduction}",
  "We study the model. The \\emph{first} model is small, and the second model is an efficient one.",
  "",
  "Results of the environment follow.",
].join("\n");
const at = (range: { from: number; to: number }) =>
  source.slice(range.from, range.to);

it("picks the clicked word among repeats by its neighbours", () => {
  const line = "small, and the second model is an efﬁcient one.";
  const range = locateInSource(
    source,
    2,
    clickedText(line, line.indexOf("model") + 2),
  );
  expect(at(range)).toBe("model");
  expect(source.slice(range.from - 7, range.from)).toBe("second ");
});
it("reads ligatures and words split over two lines", () => {
  const line = "model is an efﬁcient one";
  expect(at(locateInSource(source, 2, clickedText(line, 14)))).toBe(
    "efficient",
  );
  expect(
    at(locateInSource(source, 4, clickedText("Results of the environ-", 18))),
  ).toBe("environment");
});
it("follows the text when the source moved since the last compile", () => {
  const moved = "\n".repeat(30) + source;
  const line = "and the second model is an efficient one";
  const range = locateInSource(moved, 2, clickedText(line, 10));
  expect(moved.slice(range.from, range.to)).toBe("second");
});
it("goes to the start of the line when the word is not in the source", () => {
  const range = locateInSource(source, 4, clickedText("Figure 3", 2));
  expect(range).toEqual({
    from: source.indexOf("Results"),
    to: source.indexOf("Results"),
    matched: false,
  });
  expect(locateInSource("", 9).from).toBe(0);
});
it("finds a reference in the bibliography file", () => {
  const files = [
    { id: "main", content: source },
    {
      id: "refs",
      content:
        "@article{x,\n author = {Xu, Chenhao and Shao, Chenze and Ruan, Chong},\n}",
    },
  ];
  const line = "Chenhao Xu, Chenze Shao, Chong Ruan, Conner";
  const found = findInFiles(files, clickedText(line, line.indexOf("Shao") + 1));
  expect(found?.id).toBe("refs");
  expect(
    findInFiles(files, clickedText("Some words from a figure", 6)),
  ).toBeNull();
});
