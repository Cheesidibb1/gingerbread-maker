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
| 3 | Thickness compensation, assembly order with 3D step-through, printable instructions, 1:1 templates (PDF/SVG) incl. curved pieces and their baking forms, baking-sheet plan, dough & icing estimates | ✅ done |
| 4 | Cookie cutters: 3D-printable STL cutters for each piece and for windows/doors, with blade thickness, height, handle and print-bed options, 3D preview, ZIP download | ✅ done |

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
  OSM `roof:shape` values `dome`, `onion`, `cone` and `round` (barrel) are now
  built as real curves, and the Simple house can be a round tower.
- **Buildability checks:** the piece doesn't fit the baking sheet, a piece is
  narrow or tiny (becomes an icing or candy detail), a steep roof needs
  propping, an overhang needs support, a tall thin wall needs a brace, a curve
  is too tight. The app also shows a difficulty rating, dough area and the
  number of baking sheets.
- **Views:** model, colored pieces, and exploded. Click a piece in 3D or in the
  list to highlight all copies of it.

## Phase 3 features

- **Thickness compensation.** Gingerbread has a thickness, so pieces can't all
  be cut to the model's outside faces. At every joint the app decides which
  piece overlaps and which tucks behind:
  - the base carries the walls, and roofs rest on the walls;
  - between two walls the bigger one runs full length. Identical walls go round
    in a *pinwheel* (each covers its right-hand neighbor), so a square house
    still has four identical walls;
  - shallow joints such as roof ridges, hips and many-sided towers are cut back a
    little on both sides (`t·tan(angle/2)`), leaving a small V-groove for icing;
  - inside corners (an L-shaped house) are filled by extending one wall;
  - smooth seams (panels of one curved surface, dome gores) are left alone.

  The tucked piece is shortened by `t / sin(angle)` along that edge. Curved
  forms are one dough thickness smaller than the finished surface. This can be
  switched off.
- **Assembly plan.** Base, then walls going round from neighbor to neighbor,
  then overhangs, a drying pause, roofs from the lowest up, and decorating.
  A piece is only placed once something below supports it, so upper floors wait
  for the roof they stand on. Every piece gets a label (A, B1, B2…) that matches
  its template. The **Assembly** view steps through the build in 3D, with the
  newly added pieces highlighted.
- **Instructions** (view in the app or print / save as PDF): finished size,
  shopping list with a scaled construction-gingerbread and royal-icing recipe
  (metric and US cups), tools and baking forms, a piece table, a baking-sheet
  plan, baking time and temperature, and numbered assembly steps, each with a
  3D picture.
- **Templates (PDF)** at true size on A4 or US Letter, with a scale bar to
  check the print. They show cut lines, the finished face (dashed) where the
  thickness adjustment trims, edge lengths, a TOP arrow and how many to cut.
  Pieces bigger than the paper are split over pages that overlap by a grey
  strip.
  - Curved pieces are printed flat, with a note on what to bake them over.
  - Cone roofs come with a printable card-cone pattern.
  - Round walls come with a size circle (or a quarter-circle gauge for a cake
    tin), and a card tube for sizes nothing in the kitchen matches.
  - Domes come with a bowl gauge.
- **Templates (SVG)**: all templates at 1:1 on one sheet, for cutting machines
  or large-format printing.

The PDF writer is built in (vector paths and standard Helvetica, no
dependencies).

## Phase 4 features

- **A cookie cutter for every template.** Each shape gets one 3D-printable
  cutter (with the number of pieces to cut with it), built from the same
  thickness-adjusted outline as the paper template:
  - the inside face of the blade *is* the cut line, so pieces come out the
    template size. The blade, rim and bars all sit on the waste side;
  - outside corners of the blade are rounded, inside corners stay sharp, and
    gaps narrower than the rim are bridged over;
  - openings inside a piece (a courtyard) get their own inner blade, held in
    place by a bar across the top.
- **Window & door cutters** scaled like the house from typical real sizes
  (window 1.0 × 1.25 m, arched window, round window, door 1.0 × 2.1 m). They
  are never made smaller than 1 cm, so they stay printable.
- **Options:** blade thickness (default 1.2 mm, three perimeters on a 0.4 mm
  nozzle), height (default dough thickness + 8 mm), handle (*Rim*, *Rim + bars*
  across bigger cutters, or *Blade only*) and your printer's bed size.
- **Print-ready STL files:** in millimeters, rim down, blade up, no supports
  needed, and mirrored so the cutter matches the template once it's turned
  over. Each cutter is turned (diagonally if needed) to fit the bed. Cutters
  that don't fit are flagged, so you can use the paper template for those.
  Each cutter shows its size and about how much filament it uses.
- **Cutters view** shows them in 3D the way you hold them. Click one to find it
  in the list.
- **Download** one STL at a time, or all of them as a ZIP with a README
  (cut list, print settings, how to use them, food-safety notes). The STL and
  ZIP writers are built in.

## Project layout

```
src/
  analysis/       detail levels, simplification, mesh segmentation, curve detection, unfolding, pieces, joints
  plan/           assembly order & steps, estimates, packing, template pages, SVG/PDF writer
  cutters/        outline offsetting, cookie-cutter meshes, bed fitting, STL & ZIP writers
  geo/            Nominatim + Overpass clients, OSM → building specs, projection
  model/          polygon math, roof/wall mesh builder, file import, scaling
  viewer/         three.js viewer (scene units = gingerbread centimeters)
  ui/             piece list / summary rendering, instructions document, cutter list & README
  main.ts         UI wiring
tests/            vitest unit tests + an Overpass fixture
```

## Data & attribution

Building data © OpenStreetMap contributors, available under the
[ODbL](https://www.openstreetmap.org/copyright). Geocoding uses
[Nominatim](https://nominatim.org/). The app follows its usage policy: one
search per button press and no autocomplete.
