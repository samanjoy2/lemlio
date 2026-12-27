/** A small flickering flame, drawn for Lemlio in the Lottie format. */
type Point = [number, number];
const shape = (v: Point[], i: Point[], o: Point[]) => ({ c: true, v, i, o });
const flame = (lean: number, tip: number) =>
  shape(
    [
      [lean, tip],
      [17, 14],
      [0, 34],
      [-17, 14],
    ],
    [
      [-3, 10],
      [2, -11],
      [11, 0],
      [0, 10],
    ],
    [
      [4, 13],
      [0, 11],
      [-11, 0],
      [-1, -13],
    ],
  );
const ease = { i: { x: 0.6, y: 1 }, o: { x: 0.4, y: 0 } };
const layer = (
  ind: number,
  color: number[],
  scale: number,
  y: number,
  frames: [number, number][],
) => ({
  ddd: 0,
  ind,
  ty: 4,
  sr: 1,
  ks: {
    o: { a: 0, k: 100 },
    r: { a: 0, k: 0 },
    p: { a: 0, k: [40, y, 0] },
    a: { a: 0, k: [0, 34, 0] },
    s: { a: 0, k: [scale, scale, 100] },
  },
  ao: 0,
  shapes: [
    {
      ty: "gr",
      it: [
        {
          ty: "sh",
          ks: {
            a: 1,
            k: frames.map(([lean, tip], index) => ({
              t: (index * 60) / (frames.length - 1),
              s: [flame(lean, tip)],
              ...ease,
            })),
          },
        },
        { ty: "fl", c: { a: 0, k: color }, o: { a: 0, k: 100 }, r: 1 },
        {
          ty: "tr",
          p: { a: 0, k: [0, 0] },
          a: { a: 0, k: [0, 0] },
          s: { a: 0, k: [100, 100] },
          r: { a: 0, k: 0 },
          o: { a: 0, k: 100 },
        },
      ],
    },
  ],
  ip: 0,
  op: 60,
  st: 0,
  bm: 0,
});
export const streakFlame = {
  v: "5.9.0",
  fr: 30,
  ip: 0,
  op: 60,
  w: 80,
  h: 80,
  nm: "streak",
  ddd: 0,
  assets: [],
  layers: [
    layer(1, [1, 0.86, 0.45, 1], 52, 72, [
      [1, -20],
      [-4, -30],
      [4, -16],
      [1, -20],
    ]),
    layer(2, [1, 0.58, 0.12, 1], 100, 74, [
      [-2, -34],
      [5, -40],
      [-5, -30],
      [-2, -34],
    ]),
  ],
};
