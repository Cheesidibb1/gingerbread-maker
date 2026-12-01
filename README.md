# Gingerbread Maker

A web app that turns a real building (from its address) or any 3D model into a
gingerbread house plan: scaled pieces, step-by-step instructions, measurements,
and optional 3D-printable cookie cutters.

Everything runs in the browser. Building data comes from free
[OpenStreetMap](https://www.openstreetmap.org/copyright) services. You don't need
an account or API key.

## Running it

```bash
npm install
```

```bash
npm run dev
```

Then open the URL Vite prints (usually http://localhost:5173). `npm run build`
produces a static site in `dist/` that can be hosted anywhere (GitHub Pages,
Netlify, a USB stick…). `npm test` runs the unit tests.

## Roadmap

The app is built in phases.

| Phase | Scope | Status |
| --- | --- | --- |
| 1 | Address → OSM 3D building, 3D file import (GLB/glTF/OBJ/STL), simple house template, editing heights & roofs, scaling in cm/in, 3D preview, scaled STL export | ✅ done |
| 2 | Detail level, gingerbread piece analysis (flat and **curved** pieces), buildability checks, piece list and exploded view | ✅ done |
| 3 | Instructions & measurements (incl. flat templates for curved pieces and their baking forms): assembly order, piece list with dimensions, printable 1:1 templates (PDF/SVG), dough & icing estimates | planned |
| 4 | Cookie cutters: 3D-printable STL cutters for each piece (or for windows/doors), with wall thickness & handle options | planned |

## Phase 1 features

- **Address search** with OpenStreetMap Nominatim (or type `lat, lon`). The
  app downloads building footprints, heights, levels, roof shapes and
  `building:part`s around the point from the Overpass API (with fallback
  mirrors) and builds a closed 3D model.
- **Pick buildings**: the building at the address is selected. Click grey
  neighbors in the 3D view, or tick them in the list, to add them (handy for
  row houses or a church with an attached hall).
- **Fix guesses**: OSM data often lacks heights and roof shapes. Guessed
  values are labeled, and you can change the height, roof shape (flat, gabled,
  hipped, pyramidal, skillion) and roof rise for each volume.
- **3D file import**: GLB, glTF (single file), OBJ, STL. Choose units and up
  axis, and the app warns you if the real size looks wrong.
- **Simple house**: a rectangular house with a width, depth, wall height,
  roof shape and pitch. It works offline.
- **Scaling**: set the longest side, the total height, or a 1:N ratio, in cm or
  inches. You see the real and gingerbread dimensions side by side, a 1 cm / 1 in
  grid, dimension labels, and warnings about oven size and wall height.
- **Export** the scaled model as STL (mm, Z-up).

## Phase 2 features

- **Detail level** (Simple → Very detailed). Detail is measured in millimeters
  of *gingerbread*, so it depends on the size you choose. Footprints and parts
  smaller than the detail size are smoothed away (chimneys, tiny jogs). Curves
  get fewer or more facets. Imported meshes are simplified by vertex clustering.
- **Piece analysis** works on any mesh. It groups faces into flat regions and
  finds smooth curved surfaces by their normals, then flattens every piece
  into an outline in cm or inches as seen from outside. Walls stand upright and
  roof panels point up the slope. Pieces get names (*North wall*,
  *Roof, south slope*), and identical pieces are grouped (×2, ×8).
- **Curved parts.** Each curved surface can be:
  - **Baked over a form.** A *cylinder* (round wall, barrel roof) or *cone*
    unrolls exactly into a flat template. You bake it over a can, a rolling pin
    or a paper cone of the radius shown. A *dome* is cut into identical
    globe-style gores and baked over an oven-safe bowl. The app shows how much
    each gore has to stretch.
  - **Split into flat facets** instead, for each surface or for all of them.

  Long curved walls are cut into identical panels that fit your baking sheet.
  OSM oof:shape values dome, onion, cone and ound (barrel) are now
  built as real curves, and the Simple house can be a round tower.
- **Buildability checks:** the piece doesn't fit the baking sheet, a piece is
  narrow or tiny (becomes an icing or candy detail), a steep roof needs
  propping, an overhang needs support, a tall thin wall needs a brace, a curve
  is too tight. The app also shows a difficulty rating, dough area and the
  number of baking sheets.
- **Views:** model, colored pieces, and exploded. Click a piece in 3D or in the
  list to highlight all copies of it.

## Project layout

```
src/
  analysis/       detail levels, simplification, mesh segmentation, curve detection, unfolding, pieces
  geo/            Nominatim + Overpass clients, OSM → building specs, projection
  model/          polygon math, roof/wall mesh builder, file import, scaling
  viewer/         three.js viewer (scene units = gingerbread centimeters)
  ui/             piece list / summary rendering
  main.ts         UI wiring
tests/            vitest unit tests + an Overpass fixture
```

## Data & attribution

Building data © OpenStreetMap contributors, available under the
[ODbL](https://www.openstreetmap.org/copyright). Geocoding uses
[Nominatim](https://nominatim.org/). The app follows its usage policy: one
search per button press and no autocomplete.
