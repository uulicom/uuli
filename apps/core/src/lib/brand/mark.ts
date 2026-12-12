// The Uuli mark's geometry, from the brand kit. One drawing for every size: scale it, never redraw it.

/** The mark's box. It is never stretched: the width sets the height. */
export const MARK_WIDTH = 145.93;
export const MARK_HEIGHT = 82;

/** The whole mark as one filled shape. */
export const MARK_PATH =
  'M138.46 63A4 4 0 0 1 131 61V29A29 29 0 0 0 99.47 0.11L19.17 7.13A21 21 0 0 0 0 28.05V67A15 15 0 0 0 15 82A15 15 0 0 0 30 67V52A4 4 0 0 1 34 48A4 4 0 0 1 38 52V67A15 15 0 0 0 53 82A15 15 0 0 0 68 67V44A4 4 0 0 0 64 40A4 4 0 0 0 60 44V67A7 7 0 0 1 53 74A7 7 0 0 1 46 67V52A12 12 0 0 0 34 40A12 12 0 0 0 22 52V67A7 7 0 0 1 15 74A7 7 0 0 1 8 67V28.05A13 13 0 0 1 19.87 15.1L100.17 8.08A21 21 0 0 1 123 29V61A12 12 0 0 0 145.39 67A4 4 0 0 0 143.93 61.53A4 4 0 0 0 138.46 63ZM76 18V67A15 15 0 0 0 91 82A15 15 0 0 0 106 67V44A4 4 0 0 0 102 40A4 4 0 0 0 98 44V67A7 7 0 0 1 91 74A7 7 0 0 1 84 67V18A4 4 0 0 0 80 14A4 4 0 0 0 76 18ZM97 29A5 5 0 0 0 102 34A5 5 0 0 0 107 29A5 5 0 0 0 102 24A5 5 0 0 0 97 29Z';

/**
 * The same mark as the lines a pen would draw, for the draw-in: the trunk, head, back and both
 * U's in one stroke, then the l and the i, then the eye. Its box starts at 16, -11.
 */
export const DRAW_BOX = `16 -11 ${MARK_WIDTH} ${MARK_HEIGHT}`;
export const DRAW_BODY =
  'M157.928 54A8 8 0 0 1 144.072 54A8 8 0 0 1 143 50L143 18A25 25 0 0 0 115.821 -6.905L35.518 0.121A17 17 0 0 0 20 17.056L20 56A11 11 0 0 0 36.5 65.526A11 11 0 0 0 42 56L42 41A8 8 0 0 1 54 34.072A8 8 0 0 1 58 41L58 56A11 11 0 0 0 74.5 65.526A11 11 0 0 0 80 56L80 33';
export const DRAW_LI = 'M96 7L96 56A11 11 0 0 0 112.5 65.526A11 11 0 0 0 118 56L118 33';
