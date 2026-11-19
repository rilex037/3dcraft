<script setup lang="ts">
import { ref, onMounted } from 'vue'
import MenuBar from './components/MenuBar.vue'
import HintOverlay from './components/HintOverlay.vue'
import SFrame from './components/SFrame.vue'
import ShotButton from './components/ShotButton.vue'
import StatusBar from './components/StatusBar.vue'
import TransformBox from './components/TransformBox.vue'
import SelectionBox from './components/SelectionBox.vue'
import GlobalPanel from './components/GlobalPanel.vue'
import LightPanel from './components/LightPanel.vue'
import CameraPanel from './components/CameraPanel.vue'
import PolyPanel from './components/PolyPanel.vue'
import BrushCursor from './components/BrushCursor.vue'
import { initEngine } from './three/engine'
import { store } from './state'

const wrap = ref<HTMLElement | null>(null)
const file = ref<HTMLInputElement | null>(null)

onMounted(() => {
  initEngine(wrap.value!)
})

function onPickFiles(e: Event) {
  const el = e.target as HTMLInputElement
  if (el.files?.length) initEngineOnDemand().importFromPicker(el.files)
  el.value = ''
}
function initEngineOnDemand() {
  // engine is created on mount; by the time a user clicks anything it exists
  return initEngine(wrap.value!)
}
</script>

<template>
  <div ref="wrap" id="wrap"></div>

  <HintOverlay />
  <MenuBar @open-picker="file?.click()" />

  <SFrame />
  <ShotButton />

  <div id="dock" v-show="store.dockVisible">
    <StatusBar />
    <TransformBox />
  </div>

  <input ref="file" type="file" accept=".glb,.hdr,.zip,.3dmat,image/*" multiple hidden @change="onPickFiles" />

  <BrushCursor />
  <CameraPanel />
  <LightPanel />

  <div id="panel" class="box" v-show="store.panelVisible">
    <PolyPanel />
    <SelectionBox />
    <GlobalPanel />
  </div>
</template>
