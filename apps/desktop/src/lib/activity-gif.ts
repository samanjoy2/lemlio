import { amount, type Author, type Cell, levels, WEEKS } from "@/lib/activity";

const CELL = 12;
const STEP = 15;
const LEFT = 24;
const TOP = 58;
const WIDTH = LEFT * 2 + WEEKS * STEP - 3;
const HEIGHT = TOP + 7 * STEP + 22;

/** The year filling up week by week, as an animated picture to share. Project
    names are left out on purpose. */
export async function activityGif(
  cells: Cell[],
  author: Author,
  title: string,
  colors: { background: string; text: string; muted: string; ramp: string[] },
) {
  const { GIFEncoder, quantize, applyPalette } = await import("gifenc");
  const canvas = document.createElement("canvas");
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("This picture could not be drawn");
  const level = levels(cells.map((cell) => amount(cell, author)));
  const draw = (weeks: number) => {
    context.fillStyle = colors.background;
    context.fillRect(0, 0, WIDTH, HEIGHT);
    context.fillStyle = colors.text;
    context.font = "600 17px 'Inter Variable', system-ui, sans-serif";
    context.fillText(title, LEFT, 34);
    context.fillStyle = colors.muted;
    context.font = "500 12px 'Inter Variable', system-ui, sans-serif";
    context.textAlign = "right";
    context.fillText("Lemlio", WIDTH - LEFT, 34);
    context.textAlign = "left";
    cells.forEach((cell, index) => {
      if (cell.future) return;
      const week = Math.floor(index / 7);
      context.fillStyle =
        colors.ramp[week < weeks ? level(amount(cell, author)) : 0];
      context.beginPath();
      const x = LEFT + week * STEP;
      const y = TOP + (index % 7) * STEP;
      // Older versions of macOS cannot draw rounded boxes.
      if (context.roundRect) context.roundRect(x, y, CELL, CELL, 3);
      else context.rect(x, y, CELL, CELL);
      context.fill();
    });
    return context.getImageData(0, 0, WIDTH, HEIGHT).data;
  };
  const palette = quantize(draw(WEEKS), 64);
  const gif = GIFEncoder();
  for (let weeks = 0; weeks <= WEEKS + 1; weeks += 2)
    gif.writeFrame(applyPalette(draw(weeks), palette), WIDTH, HEIGHT, {
      palette,
      delay: weeks > WEEKS ? 2600 : 50,
      repeat: 0,
    });
  gif.finish();
  return gif.bytes();
}
