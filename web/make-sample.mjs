// Draws the photo the page opens with. Its true sizes are known: see the numbers below.
//   node web/make-sample.mjs out.png, then: sips -s format jpeg -s formatOptions 80 out.png --out web/sample.jpg
import { render, lookAt } from '../test/scene.mjs';
import { SHAPES } from '../test/shapes.mjs';
import { flatten } from '../src/outline.js';
import { savePng } from '../test/png-write.mjs';

const size = { width: 1800, height: 1350 }, focal = Math.hypot(size.width, size.height) * 26 / 43.27;
const put = (shapes, x, y, a) => shapes.map(s => flatten(s, 0.02).map(([u, v]) => [x + u * Math.cos(a) - v * Math.sin(a), y + u * Math.sin(a) + v * Math.cos(a)]));
export const camera = lookAt({ at: [78, 22], far: 238, tilt: 38, turn: -4, focal, size });
export const parcel = { x: 116, y: -66, angle: 0.42, w: 82, d: 56, up: 42 };
const { x, y, angle, w, d, up } = parcel;
const corner = [[0, 0], [w, 0], [w, d], [0, d]].map(([a, b]) => [x + a * Math.cos(angle) - b * Math.sin(angle), y + a * Math.sin(angle) + b * Math.cos(angle)]);
if (process.argv[2]) savePng(process.argv[2], render({
  camera, surface: 'wood', seed: 12, over: 3, grain: 1.6, blur: 0.55, jpeg: 0, uneven: 0.35, light: [0.55, 0.3],
  sheets: [{ x: 0, y: 0, angle: -0.16, w: 85.6, h: 53.98, round: 3.18, colour: [38, 84, 150], print: 'card' }],
  things: [
    { rings: [corner], up, colour: [196, 160, 116], side: [150, 116, 78] },
    { rings: put(SHAPES.key.shapes, 52, 88, 0.3), up: 2, colour: [196, 198, 202], side: [110, 112, 118] },
    { rings: put(SHAPES.washer.shapes, 148, 84, 0), up: 2, colour: [58, 60, 66], side: [34, 35, 40] },
  ],
}));
