<script setup lang="ts">
import { getEngine } from '../three/engine'
import { store } from '../state'

const eng = () => getEngine()
function onLens() { eng().applyLens() }
</script>

<template>
  <div id="cpanel" class="box" v-show="store.camMode">
    <b>Camera</b>
    <label>Lens mm <span>{{ store.lens }}</span></label>
    <input type="range" id="lens" min="14" max="100" v-model="store.lens" @input="onLens" />
    <label>Blur <span>{{ store.blur }}</span></label>
    <input type="range" id="blur" min="0" max="10" step="0.1" v-model="store.blur" />
    <div style="color:var(--mut);margin-top:8px">Click: focus<br />Alt+drag: move camera<br />Esc: exit</div>
  </div>
</template>
