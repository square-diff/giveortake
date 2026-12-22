# Give or take

Measure anything in a photo.

**[Try it](https://square-diff.github.io/giveortake/)**. It opens with a sample photo.

Put a bank card or a sheet of paper beside the thing, take one photo, and open it here. The page finds the card, works out where the camera was, and turns the photo into something you can measure. Every size comes with a ± that says how far to trust it.

![A drawn test photo of a card, a parcel, a washer and a key, each with its size and ± written on it](docs/screenshot.jpg)

It is one web page. Nothing is installed, no AI model is used, and the photo never leaves your device: the page is not allowed to contact anything. Save `docs/index.html` and it works offline.

## Use it

1. Lay a bank card, a sheet of A4 or Letter, or anything flat with four square corners and a known size on the same surface as the thing. On a wall, tape it up.
2. Take a photo with the normal lens, with all four corners in it. Do not crop it.
3. Open the page, press **Use a photo**, and check that the yellow frame is on your card.
4. Pick a tool. Points snap to corners and edges. Hold Alt to place one freely.

| Tool | What you get |
| --- | --- |
| Length, Area, Circle, Angle | Sizes on the surface, or on a raised top if you say how high it is |
| Height | How tall something stands, from its foot and its top |
| Box | Length, width, height and volume from four points |
| Trace | The outline of a thing, with its holes, from a box dragged round it |
| Flat copy | Part of the surface seen from straight above, saved at true scale |

**Find others like it** traces everything else in the photo that looks like the one you traced, then counts and sizes them.

If you already know one length in the photo, type it in and the other sizes get sharper. If it is too far from what the card says, the page tells you and leaves it out.

### Take it further

- **SVG** and **DXF** for laser cutters, CNC and drawing programs, made of real lines and arcs, not hundreds of points
- **STL** for 3-D printing, as thick as you say
- **Full-size print**, a PDF at true size, spread over several sheets when it needs to be
- **Room to leave** all round, the same distance everywhere, for drawer inserts, cases and cut-outs
- **Save table** for a spreadsheet, with every size and its ±
- **Save picture**, a normal PNG that opens here again with everything still editable

## What the ± means

The real size should be inside it about 95 times in 100. It counts how sharply the card was seen, where you placed the ends, what the lens may be doing, and how much cards and paper vary in size.

It cannot know that a sheet is curled, or that a thing stands above the surface when you did not say so. For a traced thing, say how thick it is: until then the ± only allows for about 3 mm.

## How well it works

**All of these numbers come from drawn photos**, made by [test/scene.mjs](test/scene.mjs) with perspective, lens bend, blur, noise, shadows and JPEG damage, because only then is the true size known exactly. Real photos have not been tested yet. Measure something you know before you rely on it.

| | Typical error | True size inside the ± |
| --- | --- | --- |
| Lengths | 0.3% | 98% |
| Areas | 0.6% | 98% |
| Heights, camera leaning 20° or more | 0.5% | 99% |
| Traced things up to 4 mm thick, thickness given | see below | 97% |
| Traced things 3 to 15 mm thick, thickness given | see below | 98% |

- **Finding the card or paper:** the first guess was right in 222 of 228 photos. Next to pictures, switches and other rectangles on a wall it was right in only 8 of 12, so look at the yellow frame. **Not that one** tries the next.
- **Tracing thin things:** 42 of 45 came out within 1 mm in length and width.
- **Tracing things 3 to 15 mm thick from a slant:** 68 of 90 within 1 mm. The visible side and the shadow are left out when they can be told apart from the top. Shoot from straight above and this goes away.
- **Finding others:** 474 of 493 found, with 2 wrong ones. Round things that touch are told apart (110 of 118), other shapes that touch are not.

Run `npm run bench` for the full tables. It takes several minutes.

## Know before you use it

- Things must be on the same flat surface as the card, or a known height above it.
- A very wide lens, a cropped photo or a curled sheet makes sizes worse. The page widens the ± for the first two when it can tell.
- A5, A4 and A3 have the same proportions. A sheet is taken for A4 until you say otherwise.
- Small holes in thick things are often missed when seen from a slant. **Take a bit out** fixes them by hand.
- A saved picture contains the whole original photo. Do not share one if the photo is private.
- The tests run in Chrome. The main steps were also tried once in Safari's engine on a Mac. Firefox and real phones have not been tried.
- Do not use it where a wrong size could hurt someone.

## Work on it

There are no dependencies. You need Node 22 or newer, and Chrome for the page tests.

```sh
npm test         # engine tests, then the page driven in a hidden Chrome
npm run build    # src + web -> docs/index.html
```

| File | What it does |
| --- | --- |
| `src/camera.js` | Works out the camera from four corners, with its doubts |
| `src/detect.js` | Finds the card or paper, and snaps points to edges |
| `src/trace.js`, `src/cut.js` | Outline a thing: colour models, a minimum cut, then the edge itself |
| `src/alike.js` | Finds other things like the first |
| `src/measure.js` | Sizes, and how the doubts carry over to each |
| `src/outline.js` | Lines and arcs, room all round, SVG, DXF, STL and PDF |
| `src/file.js` | Reads the lens from a photo; stores the work inside a PNG |
| `web/` | The page |

To put it on the web, serve the `docs` folder from anywhere, such as GitHub Pages.

MIT licence.
