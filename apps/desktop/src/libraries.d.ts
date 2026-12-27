// These two libraries ship without types; only what Lemlio uses is described.
declare module "ola" {
  export default function Ola<T extends Record<string, number>>(
    values: T,
    time?: number,
  ): T;
}
declare module "gifenc" {
  type Palette = number[][];
  export function GIFEncoder(): {
    writeFrame(
      index: Uint8Array,
      width: number,
      height: number,
      options?: { palette?: Palette; delay?: number; repeat?: number },
    ): void;
    finish(): void;
    bytes(): Uint8Array;
  };
  export function quantize(rgba: Uint8ClampedArray, colors: number): Palette;
  export function applyPalette(
    rgba: Uint8ClampedArray,
    palette: Palette,
  ): Uint8Array;
}
