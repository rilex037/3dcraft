# 3dcraft — Vue 3 + Vite + TypeScript

Modularized rewrite of `GLB_Scene_Blockout_patched.html` (three.js r128) as a
Vue 3 app: `<script setup lang="ts">` composition API, a reactive store as the
bridge between the imperative three.js engine and the UI components.
Functionality is unchanged.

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
├── styles/style.css        original stylesheet, unchanged
├── components/             one component per UI block
│   ├── MenuBar.vue         File/Edit/Create/View menus + status line
│   ├── HintOverlay.vue     drop-hint splash
│   ├── StatusBar.vue       triangle stats (dock)
│   ├── TransformBox.vue    position/rotation/scale/size fields, units
│   ├── SelectionBox.vue    shading mode, shadows, mipmaps, bone posing toggle
│   ├── GlobalPanel.vue     wireframe/grid/lights/shadows/ambient/env/exposure/bg
│   ├── LightPanel.vue      color/intensity/range/cone per selected light
│   ├── CameraPanel.vue     lens mm / DOF blur (camera mode)
│   ├── SFrame.vue          dashed 16:9 screenshot frame
│   └── ShotButton.vue      1920×1080 grab
└── three/                  imperative three.js layer (no Vue inside)
    ├── SceneEngine.ts      renderer, scene, gizmos, picking, lights, camera mode, loop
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
- PBR / Lambert / Unlit shading, per-object cast-shadow + mipmap toggles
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
material, the suffix is the map type — `_a` albedo, `_h` height, `_r` roughness
(e.g. `ground1_a.jpg`, `ground1_h.png`, `ground1_r.png`, `wall1_a.png`). Missing
maps fall back to defaults.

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
  the shading / shadow / mipmap toggles apply to every selected object.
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
