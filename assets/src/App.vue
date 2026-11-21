<script setup lang="ts">
import { ref, onMounted } from 'vue'
import MenuBar from './components/MenuBar.vue'
import HintOverlay from './components/HintOverlay.vue'
import SFrame from './components/SFrame.vue'
import ShotButton from './components/ShotButton.vue'
import StatusBar from './components/StatusBar.vue'
import GlobalPanel from './components/GlobalPanel.vue'
import CameraPanel from './components/CameraPanel.vue'
import BrushCursor from './components/BrushCursor.vue'
import OutlinerPanel from './components/OutlinerPanel.vue'
import PropsPanel from './components/PropsPanel.vue'
import BlockPanel from './components/BlockPanel.vue'
import CoordsGizmo from './components/CoordsGizmo.vue'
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

  <!-- left: collapsible global settings (upper-left button) + block toolkit -->
  <div id="left" v-show="store.panelVisible">
    <button id="gtoggle" :class="{ open: store.globalOpen }" @click="store.globalOpen = !store.globalOpen">
      <span class="gt-ico">⚙</span> Global settings <span class="gt-chev">{{ store.globalOpen ? '▾' : '▸' }}</span>
    </button>
    <div id="panel" class="box" v-show="store.globalOpen">
      <GlobalPanel />
    </div>
    <BlockPanel />
  </div>

  <!-- right: outliner (everything in the scene) + selected item properties -->
  <div id="right" v-show="store.panelVisible">
    <OutlinerPanel />
    <PropsPanel />
  </div>

  <div id="dock" v-show="store.dockVisible">
    <StatusBar />
  </div>

  <input ref="file" type="file" accept=".glb,.hdr,.zip,.3dmat,image/*" multiple hidden @change="onPickFiles" />

  <BrushCursor />
  <CameraPanel />
  <CoordsGizmo />
</template>
