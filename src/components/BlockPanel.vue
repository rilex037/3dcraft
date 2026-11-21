<script setup lang="ts">
import { getEngine } from '../three/engine'
import { store } from '../state'
import ThumbPicker from './ThumbPicker.vue'
import MatPicker from './MatPicker.vue'
import { ref } from 'vue'

/**
 * Block-mesh toolkit (LEFT side) — the editing tools of the selected block
 * mesh: face selection, collapse / add-cube operations and material painting.
 * The object-wide properties (tessellation, UV tile, displacement, roughness)
 * stay with the item in the properties panel on the right; this panel is the
 * toolkit only, mirroring the original app's left-hand poly panel.
 */
const eng = () => getEngine()
const p = store.poly

const open = ref({ sel: true, edit: true, paint: true })
const modes: { id: 'object' | 'vertex' | 'edge' | 'face'; label: string; key: string }[] = [
  { id: 'object', label: 'Object', key: 'F8' },
  { id: 'vertex', label: 'Vertex', key: 'F9' },
  { id: 'edge', label: 'Edge', key: 'F10' },
  { id: 'face', label: 'Face', key: 'F11' },
]
const onOp = (op: 'push' | 'scaleUp' | 'scaleDown' | 'collapseCenter' | 'collapseUp' | 'collapseDown' | 'collapseLeft' | 'collapseRight') => eng().polyOp(op)
</script>

<template>
  <div id="blk" class="box" v-show="store.polyVisible">
    <div class="blk-head">
      <b>Block toolkit</b>
      <span class="blk-chip">Block mesh</span>
    </div>

    <div class="modes">
      <button
        v-for="m in modes"
        :key="m.id"
        :class="{ on: p.mode === m.id }"
        :title="m.label + ' mode (' + m.key + ')'"
        @click="eng().setPolyMode(m.id)"
      >{{ m.label }}</button>
    </div>
    <div class="row hint">
      {{ p.mode === 'object' ? 'LMB adds cubes · Ctrl+LMB carves · RMB selects face' :
         'LMB select · Shift add/remove · drag sweeps · W/E/R transform · F8 object' }}
    </div>
    <div class="row hint">
      {{ p.mode === 'vertex' ? p.vertCount + ' vertices' : p.mode === 'edge' ? p.edgeCount + ' edges' : p.faceCount + ' faces' }} selected
    </div>

    <button :class="{ on: p.loopCut }" title="Loop cut (L): hover an edge to preview the cut, click to apply" @click="eng().polyLoopCut()">
      {{ p.loopCut ? 'Loop cut — hover an edge, click to cut · Esc' : 'Loop cut (L)' }}
    </button>

    <hr />
    <div class="sec clk" @click="open.edit = !open.edit">{{ open.edit ? '▾' : '▸' }} Faces</div>
    <template v-if="open.edit">
      <label>Collapse toward (as seen on screen)</label>
      <div class="pad">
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
    </template>

    <hr />
    <div class="sec clk" @click="open.paint = !open.paint">{{ open.paint ? '▾' : '▸' }} Paint</div>
    <template v-if="open.paint">
      <label>Material <span class="nm">{{ p.mat || '—' }}</span></label>
      <MatPicker v-model="p.mat" :items="store.mats" :thumbs="store.matThumbs" />
      <label title="With a mask the material is painted as an overlay: it shows where the mask is white, the face's existing material shows through where it is black">
        Mask <span class="nm">{{ p.mask || 'none' }}</span>
      </label>
      <ThumbPicker v-model="p.mask" :items="store.masks" :thumbs="store.maskThumbs" none="No mask — replaces the material" empty="no masks in assets/masks" />
      <div class="row hint">
        {{ p.mask ? 'Brush tip = the mask image, stamped once at the brush size (white = paint)' : 'Brush tip = soft round dab' }}
      </div>
      <button @click="eng().paintSelected()">Set material of selected faces</button>
      <button :class="{ on: p.paint }" @click="p.paint = !p.paint">
        {{ p.paint ? 'Painting — LMB stamp / drag · Ctrl+LMB erase' : 'Paint with brush' }}
      </button>
      <label>Brush size <span>{{ p.brush }} px</span></label>
      <input type="range" min="10" max="500" step="5" v-model.number="p.brush" />
      <button @click="eng().clearPaint()">Clear brush paint</button>
    </template>
  </div>
</template>

<style scoped>
.blk-head{display:flex;align-items:center;gap:8px;margin-bottom:2px}
.blk-head b{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.blk-chip{flex:0 0 auto;color:var(--mut);font-size:10px;border:1px solid var(--line);border-radius:8px;padding:0 7px}
.sec{color:var(--mut);font-size:10px;text-transform:uppercase;letter-spacing:.08em;margin:2px 0 4px}
.clk{cursor:pointer;user-select:none}
.hint{color:var(--mut);font-size:11px;margin-top:4px}
.modes{display:grid;grid-template-columns:repeat(4,1fr);gap:3px;margin:4px 0}
.modes button{padding:4px 0;font-size:11px}
button.on{background:var(--acc);color:#fff}
.pad{display:grid;grid-template-columns:repeat(3,1fr);gap:4px}
.nm{max-width:130px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
hr{margin:8px 0}
</style>
