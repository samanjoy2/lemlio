/** The word double-clicked in the PDF, with the words around it on that line. */
export interface ClickedText {
  word: string;
  before: string[];
  after: string[];
}

const WORD = /[\p{L}\p{N}]+/gu;
/** How many words around the clicked one are compared with the source. */
const CONTEXT = 4;
/** SyncTeX is trusted this far; a match further away needs matching neighbours. */
const NEARBY_LINES = 3;

function words(text: string): string[] {
  // NFKC turns the ligatures of a PDF ("ﬁ") back into the letters of the source.
  return (text.normalize("NFKC").match(WORD) ?? []).map((w) => w.toLowerCase());
}

/** The word at `offset` of one line of PDF text. */
export function clickedText(line: string, offset: number): ClickedText {
  for (const match of line.matchAll(WORD)) {
    const end = match.index + match[0].length;
    if (offset >= match.index && offset <= end)
      return {
        word: words(match[0]).join(""),
        before: words(line.slice(0, match.index)).slice(-CONTEXT),
        after: words(line.slice(end)).slice(0, CONTEXT),
      };
  }
  return { word: "", before: [], after: [] };
}

function overlap(expected: string[], actual: string[]): number {
  return expected.filter((word) => actual.includes(word)).length;
}

export interface SourceRange {
  from: number;
  to: number;
  /** Whether the clicked word itself was found, not only its line. */
  matched: boolean;
}

/**
 * Where a clicked word is in the source. SyncTeX knows only the line, which in
 * LaTeX is often a whole paragraph, and is off by a little when the source was
 * edited since the last compile. The words around the click settle both.
 */
export function locateInSource(
  content: string,
  line: number,
  clicked?: ClickedText,
): SourceRange {
  const starts = [0];
  for (
    let i = content.indexOf("\n");
    i !== -1;
    i = content.indexOf("\n", i + 1)
  )
    starts.push(i + 1);
  const target = Math.max(1, Math.min(line, starts.length));

  if (clicked?.word) {
    const source = [...content.matchAll(WORD)];
    let current = 0;
    let best: { score: number; index: number; length: number } | null = null;
    for (let i = 0; i < source.length; i++) {
      const { index, 0: text } = source[i];
      while (current + 1 < starts.length && starts[current + 1] <= index)
        current++;
      const word = text.toLowerCase();
      // A word split over two lines of the PDF ("environ-" "ment") matches in part.
      const partial =
        clicked.word.length >= 4 &&
        (word.startsWith(clicked.word) || word.endsWith(clicked.word));
      if (word !== clicked.word && !partial) continue;
      const near = (from: number, to: number) =>
        source.slice(Math.max(0, from), to).map((m) => m[0].toLowerCase());
      // Commands such as \emph add words of their own, so look a little wider.
      const context =
        overlap(clicked.before, near(i - CONTEXT * 2, i)) +
        overlap(clicked.after, near(i + 1, i + 1 + CONTEXT * 2));
      const distance = Math.abs(current + 1 - target);
      const nearby = Number.isFinite(line) && distance <= NEARBY_LINES;
      if (!nearby && context < 3) continue;
      const score =
        context * 3 +
        (word === clicked.word ? 2 : 0) -
        Math.min(distance, 40) / 4;
      if (!best || score > best.score)
        best = { score, index, length: text.length };
    }
    if (best)
      return {
        from: best.index,
        to: best.index + best.length,
        matched: true,
      };
  }

  const from = starts[target - 1];
  const end = target < starts.length ? starts[target] - 1 : content.length;
  const indent = content.slice(from, end).search(/\S/);
  const start = from + Math.max(0, indent);
  return { from: start, to: start, matched: false };
}

/**
 * Looks for a clicked passage in every file. Used for text that SyncTeX cannot
 * trace, such as references: those come from a generated file, not the `.bib`.
 */
export function findInFiles<T extends { content?: string }>(
  files: T[],
  clicked: ClickedText,
): (T & { range: SourceRange }) | null {
  const passage = clicked.before.length + clicked.after.length;
  if (!clicked.word || passage < 3) return null;
  for (const file of files) {
    if (!file.content) continue;
    // No line is trusted here, so only the surrounding words can decide.
    const range = locateInSource(
      file.content,
      Number.POSITIVE_INFINITY,
      clicked,
    );
    if (range.matched) return { ...file, range };
  }
  return null;
}
