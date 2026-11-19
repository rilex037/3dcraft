<script setup lang="ts">
import { getEngine } from '../three/engine'
import { setMip } from '../three/materials'
import { store } from '../state'

const eng = () => getEngine()

function onMode(e: Event) {
  const v = (e.target as HTMLSelectElement).value
  const t = eng().multi.filter((o: any) => !o.isLight)
  if (t.length) {
    t.forEach((o: any) => (o.userData.mode = v))
    eng().applyAll()
  }
}
function onCast() {
  const e = eng()
  const t = e.multi.filter((o: any) => !o.isLight)
  if (!t.length) return
  t.forEach((r: any) => { r.userData.cast = store.selCast; r.traverse((o: any) => { if (o.isMesh) o.castShadow = store.selCast }) })
  e.commit()
  e.history.dirty = true
}
function onMip() {
  const e = eng()
  const t = e.multi.filter((o: any) => !o.isLight)
  if (!t.length) return
  t.forEach((r: any) => { r.userData.mip = store.selMip; setMip(r, store.selMip) })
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
