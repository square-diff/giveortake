// Known shapes to trace, in mm. A path point is [x, y, bulge]; `best` is the fewest pieces possible.
const q = Math.tan(Math.PI / 8); // a quarter turn
export const SHAPES = {
  washer: { best: 2, shapes: [{ circle: [0, 0, 24] }, { circle: [0, 0, 9] }] },
  plate: { best: 10, shapes: [{ path: [[-35, -20, 0], [35, -20, q], [40, -15, 0], [40, 15, q], [35, 20, 0], [-35, 20, q], [-40, 15, 0], [-40, -15, q]] }, { circle: [-25, 0, 4] }, { circle: [25, 0, 4] }] },
  bracket: { best: 7, shapes: [{ path: [[-30, -30, 0], [-10, -30, 0], [-10, 10, 0], [30, 10, 0], [30, 30, 0], [-30, 30, 0]] }, { circle: [-20, 20, 3.5] }] },
  spanner: { best: 8, shapes: [{ path: [[-60, -5, 0], [28, -6, 0.6], [52, -12, 0], [40, -4, 0], [40, 6, 0], [52, 12, 0.6], [28, 6, 0], [-60, 5, 1]] }] },
  key: { best: 9, shapes: [{ path: [[-8, -4, 0], [40, -4, 0], [45, 0, 0], [40, 4, 0], [34, 4, 0], [30, 1, 0], [24, 4, 0], [-8, 4, 6.34]] }, { circle: [-24, 0, 3] }] },
};
