import { setMeasure } from "../tokens.ts";

// Shared by the editor and the drag overlay, which have to line up to the pixel.
export const FONT = `ui-monospace, "SF Mono", Menlo, Consolas, monospace`;
export const FONT_SIZE = 16;
export const LINE = 27;
export const PAD_X = 20;
export const PAD_TOP = 16;

const ctx = document.createElement("canvas").getContext("2d")!;
ctx.font = `${FONT_SIZE}px ${FONT}`;
export const CH = ctx.measureText("M".repeat(100)).width / 100;
const m = ctx.measureText("M");
/** From the middle of a line down to its baseline, the way CSS centers text in a line box. */
export const BASELINE = (m.fontBoundingBoxAscent - m.fontBoundingBoxDescent) / 2;

// CJK, emoji and the like come from fallback fonts, whose widths aren't whole cells.
setMeasure((text) => ctx.measureText(text).width / CH);
