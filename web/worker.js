// The slow jobs, off the main thread. One photo at a time.
let photo;
onmessage = ({ data: { id, job, args } }) => {
  let result = null, error = '';
  try { result = jobs[job](...args); } catch (e) { error = String(e?.message || e); }
  postMessage({ id, result, error }, result?.data ? [result.data.buffer] : []);
};
const jobs = {
  photo(image) { photo = image; return true; },
  find(focal35) { return findReference(photo, { focal35 }); },
  trace(p, size, turn, box, options) { return trace(photo, turned(view(p, size), turn), box, options); },
  alike(p, size, turn, one, taken, corners) { return alike(photo, turned(view(p, size), turn), one, taken, corners); },
  /** The surface as if seen from straight above, `density` pixels to the millimetre. */
  flat(p, size, turn, [x0, y0, x1, y1], density) {
    const v = turned(view(p, size), turn), w = Math.round((x1 - x0) * density), h = Math.round((y1 - y0) * density), data = new Uint8ClampedArray(4 * w * h);
    for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i += 4) {
      const q = v.toPhoto(x0 + (x + 0.5) / density, y0 + (y + 0.5) / density);
      if (!q || q[0] < 0 || q[1] < 0 || q[0] > photo.width - 1 || q[1] > photo.height - 1) continue; // outside the photo stays clear
      for (let c = 0; c < 3; c++) data[i + c] = colourAt(photo, q[0], q[1], c);
      data[i + 3] = 255;
    }
    return { data, width: w, height: h };
  },
};
