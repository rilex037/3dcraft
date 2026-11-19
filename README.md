# GLB Scene Blockout — Vue 3 + Vite + TypeScript

Modularized rewrite of `GLB_Scene_Blockout_patched.html` (three.js r128) as a
Vue 3 app: `<script setup lang="ts">` composition API, a reactive store as the
bridge between the imperative three.js engine and the UI components.
Functionality is unchanged.

## Run

```bash
npm install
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
