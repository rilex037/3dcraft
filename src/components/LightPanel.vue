<script setup lang="ts">
import { getEngine } from '../three/engine'
import { store } from '../state'

const eng = () => getEngine()
const L = () => store.light

function onInput(k: 'color' | 'intensity' | 'dist' | 'angle', e: Event) {
  eng().setLightProp(k, (e.target as HTMLInputElement).value)
  // mirror the raw input straight back into the panel for live labels
  const t = e.target as HTMLInputElement
  if (L()) {
    if (k === 'color') L()!.color = t.value
    else if (k === 'intensity') L()!.intensity = t.value
    else if (k === 'dist') L()!.dist = t.value
    else if (k === 'angle') L()!.angle = t.value
  }
}
function onChange() { eng().commit() }
function del() { const e = eng(); e.sel && e.remove(e.sel); e.commit() }
</script>

<template>
  <div id="lpanel" class="box" v-show="store.light">
    <b v-if="L()">{{ L()!.type }} light</b>
    <template v-if="L()">
      <label>Color <input type="color" id="lc" :value="L()!.color" @input="onInput('color', $event)" @change="onChange" /></label>
      <label>Intensity <span>{{ L()!.intensity }}</span></label>
      <input type="range" id="lint" min="0" max="10" step="0.05" :value="L()!.intensity" @input="onInput('intensity', $event)" @change="onChange" />
      <div id="lextra" v-show="L()!.type !== 'directional'">
        <label>Range, 0 = infinite <span>{{ L()!.dist }}</span></label>
        <input type="range" id="ldist" min="0" max="200" step="0.5" :value="L()!.dist" @input="onInput('dist', $event)" @change="onChange" />
        <div id="lspot" v-show="L()!.type === 'spot'">
          <label>Cone angle <span>{{ L()!.angle }}</span></label>
          <input type="range" id="lang" min="5" max="90" :value="L()!.angle" @input="onInput('angle', $event)" @change="onChange" />
        </div>
      </div>
      <button id="ldel" style="margin-top:8px" @click="del">Delete light</button>
    </template>
  </div>
</template>
