<script setup lang="ts">
import { getEngine } from '../three/engine'
import { store } from '../state'
import ThumbPicker from './ThumbPicker.vue'

/**
 * Block-mesh toolkit (LEFT side) — the editing tools of the selected block
 * mesh: face selection, collapse / add-cube operations and material painting.
 * The object-wide properties (tessellation, UV tile, displacement, roughness)
 * stay with the item in the properties panel on the right; this panel is the
 * toolkit only, mirroring the original app's left-hand poly panel.
 */
const eng = () => getEngine()
const p = store.poly

const onOp = (op: 'flattenAll' | 'push' | 'scaleUp' | 'scaleDown' | 'collapseCenter' | 'collapseUp' | 'collapseDown' | 'collapseLeft' | 'collapseRight') => eng().polyOp(op)
</script>

<template>
  <div id="blk" class="box" v-show="store.polyVisible">
    <div class="blk-head">
      <b>Block toolkit</b>
      <span class="blk-chip">Block mesh</span>
    </div>

    <div class="sec">Faces</div>
    <div class="row" style="color:var(--mut)">
      {{ p.faceCount === 0 ? 'R-click a face to select it' : p.faceCount === 1 ? '1 face selected' : p.faceCount + ' faces selected' }}
    </div>
    <div class="row" style="color:var(--mut);font-size:11px">
      Hold LMB to add cubes (drag to fill) · Ctrl+LMB carves<br />
      RMB select · drag RMB to sweep · Shift+RMB add / remove
    </div>
    <button :style="p.editing ? 'background:var(--acc);color:#fff' : ''" @click="eng().polyFaceEdit()">
      {{ p.editing ? 'Editing face — W move · E rotate · R scale · Q exit' : 'Edit selected face' }}
    </button>
    <button @click="onOp('flattenAll')">Reset distortion</button>
    <label>Collapse toward (as seen on screen)</label>
    <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:4px">
      <span></span>
      <button title="Collapse onto the edge that is up on screen" @click="onOp('collapseUp')">↑</button>
      <span></span>
      <button title="Collapse onto the edge that is left on screen" @click="onOp('collapseLeft')">←</button>
      <button title="Collapse to a point" @click="onOp('collapseCenter')">●</button>
      <button title="Collapse onto the edge that is right on screen" @click="onOp('collapseRight')">→</button>
      <span></span>
      <button title="Collapse onto the edge that is down on screen" @click="onOp('collapseDown')">↓</button>
      <span></span>
    </div>
    <button @click="onOp('push')">Add cube</button>

    <hr />
    <div class="sec">Paint</div>
    <label>Material <span>{{ p.mat || '—' }}</span></label>
    <ThumbPicker v-model="p.mat" :items="store.mats" :thumbs="store.matThumbs" empty="no materials loaded" />
    <label title="With a mask the material is painted as an overlay: it shows where the mask is white, the face's existing material shows through where it is black">
      Mask <span>{{ p.mask || 'none' }}</span>
    </label>
    <ThumbPicker v-model="p.mask" :items="store.masks" :thumbs="store.maskThumbs" none="No mask — replaces the material" empty="no masks in assets/masks" />
    <div class="row" style="color:var(--mut);font-size:11px">
      {{ p.mask ? 'Brush tip = the mask image, stamped once at the brush size (white = paint)' : 'Brush tip = soft round dab' }}
    </div>
    <button @click="eng().paintSelected()">Set material of selected faces</button>
    <button :style="p.paint ? 'background:var(--acc);color:#fff' : ''" @click="p.paint = !p.paint">
      {{ p.paint ? 'Painting — LMB stamp / drag · Ctrl+LMB erase' : 'Paint with brush' }}
    </button>
    <label>Brush size <span>{{ p.brush }} px</span></label>
    <input type="range" min="10" max="500" step="5" v-model.number="p.brush" />
    <button @click="eng().clearPaint()">Clear brush paint</button>
  </div>
</template>

<style scoped>
.blk-head{display:flex;align-items:center;gap:8px;margin-bottom:2px}
.blk-head b{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.blk-chip{flex:0 0 auto;color:var(--mut);font-size:10px;border:1px solid var(--line);border-radius:8px;padding:0 7px}
.sec{color:var(--mut);font-size:10px;text-transform:uppercase;letter-spacing:.08em;margin:2px 0 4px}
</style>
