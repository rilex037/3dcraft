<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount } from 'vue'
import { getEngine } from '../three/engine'
import { store, LightType } from '../state'

const emit = defineEmits<{ (e: 'open-picker'): void }>()

const menus = [
  { id: 'file', label: 'File' },
  { id: 'edit', label: 'Edit' },
  { id: 'create', label: 'Create' },
  { id: 'view', label: 'View' },
]
const openMenu = ref<string | null>(null)
const bar = ref<HTMLElement | null>(null)

function toggle(id: string) {
  openMenu.value = openMenu.value === id ? null : id
}
function onEnter(id: string) {
  if (openMenu.value) openMenu.value = id
}
function close() {
  openMenu.value = null
}
function onDocPointer(e: PointerEvent) {
  if (!bar.value || !bar.value.contains(e.target as Node)) close()
}
onMounted(() => document.addEventListener('pointerdown', onDocPointer, true))
onBeforeUnmount(() => document.removeEventListener('pointerdown', onDocPointer, true))

const eng = () => getEngine()
const undo = () => eng().undo()
const redo = () => eng().redo()
const duplicate = () => eng().duplicateSelection()
const del = () => eng().deleteSelection()
const clear = () => { const e = eng(); [...e.objs].forEach(x => e.remove(x)); e.commit() }
const addL = (t: LightType) => { const e = eng(); const p = e.controls.target.clone(); p.x += 2; p.y += 3; e.addLight(t, p) }
const frameSel = () => eng().frame(eng().sel)
</script>

<template>
  <div ref="bar" id="bar" class="box">
    <!-- File -->
    <div class="mn" :class="{ open: openMenu === 'file' }" @mouseenter="onEnter('file')">
      <button class="mt" @click.stop="toggle('file')">File</button>
      <div class="dd box" @click="close">
        <button @click="emit('open-picker')">Import…</button>
        <button @click="eng().ioSaveProject()">Save project</button>
        <button @click="eng().ioExportGLB()">Export GLB</button>
      </div>
    </div>
    <!-- Edit -->
    <div class="mn" :class="{ open: openMenu === 'edit' }" @mouseenter="onEnter('edit')">
      <button class="mt" @click.stop="toggle('edit')">Edit</button>
      <div class="dd box" @click="close">
        <button @click="undo">Undo<i>Ctrl+Z</i></button>
        <button @click="redo">Redo<i>Ctrl+Shift+Z</i></button>
        <hr />
        <button @click="duplicate">Duplicate<i>Ctrl+D</i></button>
        <button @click="del">Delete<i>Del</i></button>
        <hr />
        <button @click="clear">Clear scene</button>
      </div>
    </div>
    <!-- Create -->
    <div class="mn" :class="{ open: openMenu === 'create' }" @mouseenter="onEnter('create')">
      <button class="mt" @click.stop="toggle('create')">Create</button>
      <div class="dd box" @click="close">
        <button @click="addL('directional')">Sun light</button>
        <button @click="addL('point')">Point light</button>
        <button @click="addL('spot')">Spot light</button>
        <button @click="eng().createCube()">Block mesh</button>
      </div>
    </div>
    <!-- View -->
    <div class="mn" :class="{ open: openMenu === 'view' }" @mouseenter="onEnter('view')">
      <button class="mt" @click.stop="toggle('view')">View</button>
      <div class="dd box" @click="close">
        <button @click="frameSel">Frame selected<i>F</i></button>
        <button @click="eng().hideSelection()">Hide / show selected<i>H</i></button>
        <button @click="eng().showAll()">Show all</button>
        <hr />
        <button @click="eng().bakeLight()">Bake light</button>
        <button @click="eng().clearBake()">Clear bake</button>
        <hr />
        <button :class="{ on: store.camMode }" @click="eng().toggleCam()">Camera mode</button>
      </div>
    </div>
    <span id="st">{{ store.status }}</span>
  </div>
</template>
