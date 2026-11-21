<script setup lang="ts">
import { getEngine } from '../three/engine'
import { store } from '../state'
import { bakeCfg } from '../three/bake'

const eng = () => getEngine()
const g = store.global

function onWire() { eng().applyAll() }
function onShadow() { eng().lights(); eng().applyAll() }
function onEnvIntensity() { eng().applyAll(); eng().lights() }
function onGrid(e: Event) { eng().grid.visible = (e.target as HTMLInputElement).checked }
function onLights() { eng().setLights(g.lightsOn) }
function onSnap() { eng().setSnap(g.snap) }
function onLightSettings() { eng().lights() }
</script>

<template>
  <div>
    <b>Global</b>
    <div class="row">
      <label><input type="checkbox" id="wire" v-model="g.wire" @change="onWire" />Wireframe</label>
      <label><input type="checkbox" id="grid" v-model="g.grid" @change="onGrid" />Grid</label>
    </div>
    <div class="row">
      <label><input type="checkbox" id="lights" v-model="g.lightsOn" @change="onLights" />Lights</label>
      <label><input type="checkbox" id="shadow" v-model="g.shadow" @change="onShadow" />Shadows</label>
    </div>
    <div class="row">
      <label title="Move 0.2 · Rotate 5° · Scale 0.2"><input type="checkbox" id="snap" v-model="g.snap" @change="onSnap" />Snap</label>
    </div>
    <label title="0 = shadows cover the whole scene. For big scenes set a distance: the sun shadow follows the camera and only covers this many metres (sharper, supports km-sized scenes).">Shadow distance <span>{{ g.shadowDist > 0 ? g.shadowDist + ' m' : 'whole scene' }}</span></label>
    <input type="range" id="shd" min="0" max="2000" step="10" v-model.number="g.shadowDist" />
    <hr />
    <label>Ambient <span>{{ g.am }}</span></label>
    <input type="range" id="am" min="0" max="3" step="0.05" v-model="g.am" @input="onLightSettings" />
    <label>Environment <span>{{ g.en }}</span></label>
    <input type="range" id="en" min="0" max="4" step="0.05" v-model="g.en" @input="onEnvIntensity" />
    <label>Exposure <span>{{ g.ex }}</span></label>
    <input type="range" id="ex" min="0.1" max="3" step="0.05" v-model="g.ex" @input="onLightSettings" />
    <div class="row">
      <label><input type="checkbox" id="bgenv" v-model="g.bgenv" @input="onLightSettings" />Env as background</label>
    </div>
    <label>Background <input type="color" id="bg" v-model="g.bg" @input="onLightSettings" /></label>
    <hr />
    <label>Bake ambient <span>{{ bakeCfg.amb }}</span></label>
    <input type="range" min="0" max="1" step="0.01" v-model.number="bakeCfg.amb" />
    <label>Bake AO (corner darkening) <span>{{ bakeCfg.ao }}</span></label>
    <input type="range" min="0" max="1" step="0.05" v-model.number="bakeCfg.ao" />
    <label>Bake light strength <span>{{ bakeCfg.light }}</span></label>
    <input type="range" min="0.2" max="3" step="0.05" v-model.number="bakeCfg.light" />
    <label>Bake detail (k verts) <span>{{ bakeCfg.detail }}</span></label>
    <input type="range" min="50" max="500" step="10" v-model.number="bakeCfg.detail" />
    <div class="row">
      <button @click="eng().bakeLight()">Bake light</button>
      <button @click="eng().clearBake()">Clear</button>
    </div>
  </div>
</template>
