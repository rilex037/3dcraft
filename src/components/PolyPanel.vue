<script setup lang="ts">
import { getEngine } from '../three/engine'
import { store } from '../state'
import ThumbPicker from './ThumbPicker.vue'

/**
 * Block mesh panel — shown when the selected object is a block mesh.
 * Material brush (materials + masks from materials.3dmat), UV tile, tessellation density,
 * displacement strength.
 */
const eng = () => getEngine()
const p = store.poly

const onOp = (op: 'flattenAll' | 'push' | 'scaleUp' | 'scaleDown' | 'collapseCenter' | 'collapseUp' | 'collapseDown' | 'collapseLeft' | 'collapseRight') => eng().polyOp(op)
const onTess = () => eng().polySet('tess', p.tess)
const onTile = () => eng().polySet('uvTile', +p.uvTile)
const onDisp = () => eng().polySet('dispScale', +p.dispScale)
const onRough = () => eng().polySet('rough', +p.rough)

</script>

<template>
  <div id="polypanel" v-show="store.polyVisible">
    <b>Block mesh</b>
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
    <label>Tessellation <span>{{ p.tess }}</span></label>
    <input type="range" id="tess" min="1" max="8" step="1" v-model.number="p.tess" @change="onTess" />
    <label>UV tile <span>{{ p.uvTile }}</span></label>
    <input type="range" id="uvtile" min="0.2" max="2" step="0.1" v-model="p.uvTile" @change="onTile" />
    <label>Displacement <span>{{ p.dispScale }}</span></label>
    <input type="range" id="disps" min="0" max="0.2" step="0.01" v-model="p.dispScale" @change="onDisp" />
    <label>Roughness <span>{{ p.rough }}</span></label>
    <input type="range" id="rough" min="0" max="1" step="0.05" v-model="p.rough" @change="onRough" />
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
    <hr />
  </div>
</template>
