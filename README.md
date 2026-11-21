# 3dcraft — Vue 3 + Vite + TypeScript

Modularized rewrite of `GLB_Scene_Blockout_patched.html` (three.js r128) as a
Vue 3 app: `<script setup lang="ts">` composition API, a reactive store as the
bridge between the imperative three.js engine and the UI components.

## Run

```bash
npm install
npm run packmats # pack ./assets/mats + ./assets/masks into public/materials.3dmat (runs automatically before dev/build)
npm run dev      # dev server
npm run build    # vue-tsc type-check + production build
npm run preview  # serve dist/
```

## Architecture

```
src/
├── main.ts                 Vue app bootstrap
├── App.vue                 layout + engine init + file picker
├── state.ts                reactive store (UI state written by the engine)
├── styles/style.css        stylesheet
├── components/             one component per UI block
│   ├── MenuBar.vue         File/Edit/Create/View menus + status line
│   ├── HintOverlay.vue     drop-hint splash
│   ├── StatusBar.vue       triangle stats (dock)
│   ├── GlobalPanel.vue     LEFT: scene-wide settings (wire/grid/lights/snap/ambient/env/exposure/bg)
│   ├── OutlinerPanel.vue   RIGHT top: every object & light, filter, hide, H/Del keys
│   ├── PropsPanel.vue      RIGHT bottom: properties of the SELECTED item (transform,
│   │                       material sliders, light, block-mesh object/faces/paint sections)
│   ├── TransformBox.vue    position/rotation/scale/size fields, units (inside PropsPanel)
│   ├── CoordsGizmo.vue     visual-only axes widget + cursor/selection coordinate readout
│   ├── CameraPanel.vue     lens mm / DOF blur (camera mode)
│   ├── SFrame.vue          dashed 16:9 screenshot frame
│   ├── ShotButton.vue      1920×1080 grab
│   ├── ThumbPicker.vue     thumbnail grids for the block-mesh paint materials/masks
│   └── BrushCursor.vue     paint-brush outline overlay
└── three/                  imperative three.js layer (no Vue inside)
    ├── SceneEngine.ts      renderer, scene, gizmos, picking, lights, camera mode, loop,
    │                       outliner sync, hidden state, material sliders, coords tracking
    ├── loaders.ts          GLB (meshopt) + image-plane importers
    ├── materials.ts        PBR→Lambert/Unlit conversion, mipmap toggling, tri counts
    ├── history.ts          undo/redo stack (100 steps)
    ├── boneEditor.ts       bone posing tool: handles, camera-axis rotation drag, bind pose
    ├── projectIO.ts        project .zip save/load, .glb export, downloads
    └── engine.ts           engine singleton (initEngine / getEngine)
```

The engine never touches the DOM outside the canvas; all UI coupling goes
through `state.ts` (`store`) and method calls (`getEngine()`). Transform fields
update the DOM inputs imperatively in `TransformBox.vue` (skipping the focused
one) to preserve the original never-clobber-while-typing behaviour.

## 1.1.0 changes — component modes, loop cut, big material libraries

- **Edit modes** (block mesh): Object / Vertex / Edge / Face, Maya keys: **F8** object↔component, **F9** vertex, **F10** edge, **F11** face. In component modes LMB selects (Shift add/remove, drag sweeps), W/E/R move/rotate/scale the selection around its bounding-box centre. The selection is converted when you change type.
- **Selection overlay**: every highlighted face is a single quad from its 4 corners (outline + soft fill), no tessellated wireframe. Component modes show the quad cage; orange = selected, yellow = under cursor.
- **Loop cut** (button or **L**): hover an edge to preview the cut (cyan), click to apply. Inserts a layer through the whole block layer across that edge; the shape is preserved exactly. Brush paint on the side faces of the split layer is dropped.
- **Materials**: filter box + virtual-scrolled list (thousands of materials stay fast). Materials are decoded and uploaded **on demand** (only the ones used by the brush or painted on a mesh, max 48 resident), so a pack with 1000 materials no longer needs GBs of memory at load.
- **Masks**: 32 px thumbnails, no scrolling.
- Block toolkit: collapsible sections, wider panel.
- Merged from the parallel changes: per-edge adaptive tessellation with view-dependent LOD (crack-free, triangle budget), bump lighting from height maps and smooth-angle shading (new Bump / Smooth angle sliders), 4-material weighted paint tiles (old saves are converted on load), seam-safe paint displacement.

## 1.0.7 changes — hidden lights keep lighting, emission, shading selector back, block toolkit left, collapsible global settings

- **Hiding a light no longer disables it.** The eye icon / **H** now hides only
  the light's gizmo (the sphere + cone in the viewport) — the light itself keeps
  illuminating and casting shadows, matching what "hide" means for a view
  overlay. Hidden lights are not pickable in the viewport (bring them back via
  the outliner or View ▸ Show all), stay hidden in duplicates, and the state
  survives project save/load and undo/redo.
- **Emission for PBR meshes.** Models and image planes get an **Emission**
  color picker and an **Emission intensity** slider (0–5) in their Material
  section. Dragging intensity above zero on a black emission seeds it with
  white so the glow is visible immediately. Emission is saved in project .zips.
- **PBR slider values are now saved in project .zips.** Roughness, metalness
  and emission of every model / image are serialized with the project and
  restored on load (block-mesh roughness already was).
- **Per-light Cast shadows.** Lights get a **Cast shadows** checkbox in their
  properties — sun and spot lights default on, point lights opt-in (their
  shadows render six cube faces). The global Shadows toggle still gates
  everything; the flag is per light, is copied on duplicate and is saved in
  project .zips.
- **Project save/load audit.** Every property the UI exposes now round-trips
  through project .zips: lights (type, transform, color, intensity, range,
  cone angle, penumbra, cast shadows, hidden), models / images (transform,
  shading mode, roughness / metalness / emission, cast shadows, mipmaps,
  hidden, bone pose), block meshes (topology, tessellation / UV tile /
  displacement / roughness, paint, hidden) and globals (shading, wireframe,
  grid, shadows, ambient / environment / exposure, background, snap, units,
  active tool, camera + shot).
- **Shading selector is back.** The original PBR (original) / Lambert
  (old-school) / Unlit dropdown — lost in the 1.0.6 restructure — returns in
  the item properties, for models and images and now for block meshes too (the
  engine always supported it there). The roughness / metalness / emission
  sliders only show in PBR mode, where they exist. The mode is per object,
  applies to the whole multi-selection and is saved in project .zips (as
  before).
- **Block toolkit back on the left.** The block mesh **Faces** (edit face,
  collapse pad, add cube) and **Paint** (materials, masks, brush) sections live
  in a left-side panel again, shown while a block mesh is selected. The
  object-wide properties (shading, tessellation, UV tile, displacement,
  roughness, cast shadows) stay in the item properties on the right.
- **Global settings are collapsed by default.** A small **⚙ Global settings**
  button in the upper left expands/collapses the scene-wide settings drawer;
  the viewport starts unobstructed.

## 1.0.6 changes — outliner, properties split, material sliders, coords gizmo

- **Outliner (right column, top).** One row per scene item — imported models,
  image planes, block meshes, lights — with a type icon and chip. Text filter
  plus All / Meshes / Block / Lights chips. Click selects (the row highlights,
  the primary selection gets an accent edge), Shift+click adds to the
  multi-selection, double-click frames the object. The eye icon hides/shows a
  single item; **H** toggles hidden on the whole selection; **Del** deletes it.
  Hidden rows are dimmed, hidden objects are not pickable in the viewport and
  hidden lights only lose their gizmo — they keep illuminating (View ▸ Show all
  brings everything back; behaviour refined in 1.0.7).
  Hidden state is saved in project .zips and survives undo/redo.
- **Item properties are now separate from global settings.** The left panel is
  scene-wide settings only (Global). The right column below the outliner is the
  properties of the selected item: Transform, then per kind —
  - models / images: **material sliders** (roughness, metalness — live, no
    texture pickers), cast shadows, mipmaps, bone posing. Touching a slider
    switches the object to PBR shading.
  - lights: color, intensity, range, cone angle, delete (absorbs the old
    floating LightPanel).
  - block meshes: **Object** section (tessellation, UV tile, displacement,
    roughness — the block mesh's global properties, kept apart from the editing
    tools), **Faces** section (edit face, reset distortion, collapse pad, add
    cube) and **Paint** section (materials, masks, brush).
- **Coords gizmo (bottom-left).** A visual-only axes widget that mirrors the
  camera orientation (X red / Y green / Z blue, axes facing away fade out) plus
  a live world-coordinate readout of the point under the cursor (object hit,
  else the y=0 ground plane) and of the selected object's position, in the
  transform panel's units (m/cm/mm). It is a DOM overlay, so screenshots stay
  clean, and it hides in camera mode.

## Features (unchanged from the original)

- Import via drag & drop or picker: `.glb` (incl. meshopt-compressed), images as
  alpha-masked planes with shaped shadows, `.hdr` / LDR environments, project `.zip`
- Quick bone posing on skinned models: "Edit bones" checkbox shows every bone as a
  clickable handle plus a skeleton overlay; dragging a handle rotates the bone in all
  directions mapped to camera axes (move-tool feel, joints never stretch); "Reset pose"
  restores the bind pose; poses go through undo/redo and are saved in project .zips (and exported to .glb with the posed skeleton)
- Q/W/E/R select/translate/rotate/scale gizmos (world-aligned pivot), Shift+drag clone,
  X-held snapping (move 5 / rotate 5° / scale 0.5)
- Transform panel: m/cm/mm units, lock-ratio, real-size editing
- Per-object material sliders (roughness / metalness on the PBR materials), per-object cast-shadow + mipmap toggles
- (No animation playback — animation code was removed by request; posing only)
- Sun / point / spot lights with color, intensity, range, cone angle; lights on/off
- Undo/redo (Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y), duplicate, delete, clear, auto-frame (F)
- Camera mode: 14–100 mm focal length, bokeh depth of field, click-to-focus, saved
  camera state, 16:9 frame overlay, 1920×1080 screenshot (clipboard → PNG fallback)
- Save project `.zip` / export scene `.glb`; unsaved-changes guard on unload

### Fix vs. the original HTML

The original had an invisible 200×200 `ShadowMaterial` "shadow catcher" floor
sitting 2 mm above y=0. It caused three artifacts: a duplicate, slightly
offset shadow drawn on top of the one your textured ground already receives;
dark shadow blobs rendered on the void beyond the ground's edge; and a solid
floating shadow still visible in wireframe mode. The catcher is removed —
shadows are drawn only where real geometry (`receiveShadow`, set on every
imported mesh) exists.

## 1.0.2 changes

- **Screen-space brush.** Paint is no longer applied per face / per texture tile. Each dab is a brush tip
  (the selected mask image, or a soft round tip when no mask is chosen) of *Brush size* screen pixels,
  projected onto the block-mesh surface under the cursor and baked into a per-face paint layer. A single
  click stamps the whole mask once; dragging stamps along the stroke; it can be painted anywhere on screen,
  across any number of faces, ignoring the face grid. Ctrl+LMB erases. A dashed outline with the mask
  shape follows the cursor while painting. Faces hidden behind other blocks are not painted (ray test against the real, distorted geometry).
  The paint layer is saved in project .zips, goes through undo/redo and is baked into the exported GLB albedo.
- **Brush paint carries the whole material**: albedo, roughness AND displacement (height) are blended in by the brush coverage, in the viewport and in the export.
- **New blocks always have a material**: an added block (all six sides) is fully painted with the currently selected material (no mask); a carve gives the newly exposed faces the carved face's material.
- **Extruded blocks match the source face**: if the face was scaled / collapsed / moved, the new block is the
  same size and shape instead of snapping back to a plain cube.
- "Apply material" is now *Set material of selected faces* (base material only); *Clear brush paint* wipes the paint layer.

## Block mesh

Create ▸ **Block mesh** adds an editable block-grid mesh. With one selected, the
**Block mesh** panel appears and clicking selects a face (orange wireframe highlight):

Minecraft-style mouse flow on a selected block mesh:

- The initial cube is a **0.2 m voxel**. **LMB on a face** adds another
  voxel of the SAME size on that side (a new cap plus the chunk's own side
  walls; neighbours stay put — Minecraft-style building). The step is one
  cube in local units, so chunks always match the object's cube size at
  any object scale
- **Ctrl+LMB** — carve in one cube; when the face reaches an opposite
  parallel face it auto-collapses onto it (true-voxel merge — carving a
  cube's face all the way through flattens it to a plane)
- After every edit a **hygiene pass** runs: coincident verts are welded,
  faces with open (unshared) edges are cut off, and winding is propagated
  so no dangling shells, holes or reverse-facing faces remain
- **RMB** — select the face without editing it
- **Face scale slider** — scales the selected face in 0.2-snapped steps,
  reversible (slide back to 0 to undo before committing)
- **Collapse face** — arrow pad, camera-relative: **●** converges all four
  edges onto one apex vertex (a pyramid tip one step along the normal);
  **↑ ↓ ← →** collapse the face onto the edge that is up / down / left / right
  *on screen from the current camera*, giving ramps and wedges from any side.
  Applies to every selected face. The collapsed face disappears, neighbour quads
  become triangles, and orphaned vertices are cleaned up

Geometry details:

- **Tessellation** is adaptive: the slider sets a world-space cell size
  (1 / density), every face subdivides to match — cells never stretch and
  density is uniform across differently-sized faces
- Render vertices are **position-welded**, so shared edges displace
  identically — **displacement stays stitched, faces never escape**
- Albedo, displacement and roughness are sampled by a **world-space
  triplanar shader** (canonical per-axis projection × UV tile): texel
  density is uniform in world metres at ANY object scale — no stretching
  or streaking on 100×-scaled terrain — wholly planar, opposite faces
  identical, and the three maps pixel-aligned by construction
- **Aim raycast**: the orange highlight follows the face under the cursor
  while you move the mouse, so you always know which face a click will hit
- Displacement is a position-based field along the smooth welded normals:
  0.5-mid-gray = flat, brighter = out, darker = in; the surface stays
  stitched across edges at any strength
- Push steps are **world-space**: 0.2 stays 0.2 regardless of object scale
- Topology verts are position-welded too: scaling a face stretches
  neighbours instead of tearing the surface

Block meshes go through the normal pipeline: transform gizmos, snapping
(Global ▸ Snap: move 0.2 / rotate 5° / scale 0.2), undo/redo of every face
operation and parameter, shadows, project save/load (topology + maps in the
zip) and GLB export (posed/edit as-is; GLTF has no displacement extension so
displacement is baked by tessellation density only).

## Materials & masks (`assets/` → `materials.3dmat`)

**Materials** — drop images into `assets/mats/` named `<material>_<map>.<ext>`: the prefix is the
material, the suffix is the map type — `_a` albedo, `_h` height, `_r` roughness, `_n` normal
(e.g. `ground1_a.jpg`, `ground1_h.png`, `ground1_r.png`, `ground1_n.png`, `wall1_a.png`). Missing
maps fall back to defaults.

`_n` is a tangent-space normal map, **OpenGL convention (green = +Y up)**. It is sampled with the same
world-space triplanar projection as the other maps, blended by paint weights like albedo/roughness, and
merged into the surface normal per dominant axis (whiteout blend). Where a material has a normal map the
height-derived bump lighting is faded out (the normal map already carries that detail); displacement still
uses `_h`. GLB export bakes the result into a `normalTexture` (PNG) when any used material has an `_n` map.
Normal layers are RGBA8 (4 MB each at 1024²) like albedo, so they add to the resident-material memory.

**Masks** — drop images into `assets/masks/` (any name; a leading `mask_` is stripped, so
`mask_dirt_splatter.png` → `dirt_splatter`). A mask's value is its alpha channel when the image
has transparency, otherwise its red channel. In the paint brush the mask is the **brush tip**: the whole
image is stamped once at the brush size (white = paint goes down, black = nothing).

`npm run packmats` packs everything into one `public/materials.3dmat` that the app loads at
startup (a `.3dmat` can also be dropped onto the app). It also generates a **64×64 thumbnail**
for every material (from its albedo) and every mask (the mask value as greyscale); the thumbnails
live inside the pack and are what the panel shows. Thumbnails need `sharp` (installed by
`npm install`, Node ≥ 18.17); without it the pack is still written and the app falls back to
generating material thumbnails itself.

Block mesh panel: pick a material and (optionally) a mask from the thumbnail grids, toggle
**Paint material**, LMB paints faces (brush size = radius in cubes), Ctrl+LMB erases.
**Apply material to selected faces** does the same on the face selection.

- **No mask** — the material replaces whatever the face had (and drops any overlay).
- **With a mask** — the material is painted as an *overlay* blended over the face's existing
  material by the mask (a blank face blends over flat grey). A face holds one base material plus
  one masked overlay; painting another masked overlay replaces the previous overlay. Ctrl+LMB
  erases both.
- Masks are projected triplanar in world space with the same UV tile as the materials.
- Displacement follows the base material (the overlay's if the face has no base); the overlay
  contributes colour and roughness.
- A new **Block mesh** starts with the currently selected material instead of blank.
- Painted base / overlay / mask names are stored per face and saved in the project.

## Export GLB

Exports the selected object only (nothing selected = whole scene). Block meshs
are baked: displaced geometry, a new unique UV per block face, painted materials
baked into one albedo + one roughness texture (masked overlays included). Imported models are
written back at their original file size.

**Normals** follow the viewport: the viewport flat-shades a block mesh whenever the library
contains a height map, so the export then writes hard per-triangle normals (the mesh is un-indexed).
Earlier builds always wrote smooth welded normals, which softened every block edge and relief
compared with the viewport. With no height maps in the library the viewport is smooth-shaded
and the export writes smooth normals, as before.

## Multi-selection

- **Objects:** Shift+click adds / removes an object (or light); Ctrl+A selects all.
  Move / rotate / scale act on the group around its centre; delete, duplicate and
  the material / shadow / mipmap toggles apply to every selected object.
- **Block mesh faces:** RMB picks a face, Shift+RMB adds / removes, and dragging
  with RMB held sweeps over faces. Collapse, Add cube, Edit selected face
  (move / rotate / scale as a group) and **Apply material to selected faces**
  work on the whole selection.
- Face selection is part of undo / redo, so Ctrl+Z after a wrong collapse brings
  back the faces you had selected.

## Roadmap

**Next — adaptive mesh simplification pass during export**

1. Detect planar regions – identify adjacent faces with matching normals and coplanar positions.
2. Detect deformation – identify vertices affected by displacement, sculpting or tessellation.
3. Collapse unnecessary edges – remove interior edges that don't contribute to shape or deformation.
4. Preserve boundaries – don't destroy edges around material masks, UV seams or damaged geometry.
5. Retriangulate – rebuild the simplified surface for GLB export.

**Done in 1.0.1:** masks (selector + overlay painting over another material), thumbnails for
materials and masks, new block mesh starts with the selected material, export normals match the
viewport.
