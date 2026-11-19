<script setup lang="ts">
import { getEngine } from '../three/engine'
import { setMip } from '../three/materials'
import { store } from '../state'

const eng = () => getEngine()

function onMode(e: Event) {
  const v = (e.target as HTMLSelectElement).value
  if (eng().sel && !eng().sel.isLight) {
    eng().sel.userData.mode = v
    eng().applyAll()
  }
}
function onCast() {
  const e = eng()
  if (!e.sel || e.sel.isLight) return
  e.sel.userData.cast = store.selCast
  e.sel.traverse((o: any) => { if (o.isMesh) o.castShadow = e.sel.userData.cast })
  e.commit()
  e.history.dirty = true
}
function onMip() {
  const e = eng()
  if (!e.sel || e.sel.isLight) return
  e.sel.userData.mip = store.selMip
  setMip(e.sel, e.sel.userData.mip)
  e.commit()
  e.history.dirty = true
}
function onBoneEdit() { eng().toggleBoneEdit() }
function onResetPose() { eng().resetPose() }
</script>

<template>
  <div id="selbox" v-show="store.selboxVisible">
    <b>{{ store.selName }}</b>
    <label>Shading</label>
    <select id="mode" :value="store.selMode" @change="onMode">
      <option value="pbr">PBR (original)</option>
      <option value="lambert">Lambert (old-school)</option>
      <option value="unlit">Unlit</option>
    </select>
    <div class="row">
      <label><input type="checkbox" id="cast" v-model="store.selCast" @change="onCast" />Cast shadows</label>
      <label><input type="checkbox" id="mip" v-model="store.selMip" @change="onMip" />Mipmaps</label>
    </div>
    <div id="bonerow" v-show="store.boneEdit.available">
      <hr />
      <div class="row">
        <label title="Click a bone handle and drag to rotate it in any direction"><input type="checkbox" id="boneedit" :checked="store.boneEdit.active" @change="onBoneEdit" />Edit bones</label>
        <button id="poseReset" v-show="store.boneEdit.active" @click="onResetPose">Reset pose</button>
      </div>
      <div v-if="store.boneEdit.active && store.boneEdit.selBone" style="color:var(--mut)">
        Bone: {{ store.boneEdit.selBone }}
      </div>
    </div>
    <hr />
  </div>
</template>
