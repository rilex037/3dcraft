<script setup lang="ts">
import { computed } from 'vue'
import { getEngine } from '../three/engine'
import { setMip } from '../three/materials'
import { store } from '../state'
import TransformBox from './TransformBox.vue'

/**
 * Properties of the SELECTED item (right column, below the outliner) — kept
 * strictly separate from the Global panel (scene settings, left side).
 * Absorbs the old SelectionBox (shading → material sliders, shadows, mipmaps,
 * bone posing), the old LightPanel and the object-wide half of the old
 * PolyPanel (the face tools + painting live in the left-hand BlockPanel):
 *  - models / images: shading selector (PBR / Lambert / Unlit — as the original
 *    SelectionBox) + material sliders (roughness, metalness, emission; PBR only)
 *  - lights: color / intensity / range / cone
 *  - block meshes: shading selector + object-wide properties (tessellation,
 *    UV tile, displacement, bump, smooth angle, roughness) in their own
 *    section, separate from the toolkit on the left. Bump / smooth angle are
 *    block-mesh-only (voxel shader uniforms); they do nothing on imported
 *    models or images, so they are not shown there.
 */
const eng = () => getEngine()
const p = store.poly
const L = () => store.light

const chip = computed(() => {
  switch (store.item.kind) {
    case 'light': return 'Light'
    case 'poly': return 'Block mesh'
    case 'image': return 'Image'
    case 'model': return 'Mesh'
    default: return ''
  }
})

// ---- material sliders (models & images): live update, commit on release ----
function onMat(k: 'rough' | 'metal' | 'emc' | 'emi', e: Event) {
  const t = e.target as HTMLInputElement
  const v = k === 'emc' ? t.value : +t.value // emission color arrives as a hex string
  if (k === 'rough') store.item.rough = String(v)
  else if (k === 'metal') store.item.metal = String(v)
  else if (k === 'emc') store.item.emc = String(v)
  else store.item.emiI = String(v)
  eng().setMatProp(k, v)
}
const commit = () => { const e = eng(); e.commit(); e.history.dirty = true }

// ---- per-object toggles (old SelectionBox) ----
// shading selector, exactly as the original SelectionBox had it: sets the
// per-object mode on every selected non-light (block meshes honor it too)
function onMode(e: Event) {
  const v = (e.target as HTMLSelectElement).value
  const t = eng().multi.filter((o: any) => !o.isLight)
  if (t.length) {
    t.forEach((o: any) => (o.userData.mode = v))
    store.selMode = v
    eng().applyAll()
    eng().history.dirty = true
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

// ---- light (old LightPanel) ----
function onLight(k: 'color' | 'intensity' | 'dist' | 'angle', e: Event) {
  const t = e.target as HTMLInputElement
  eng().setLightProp(k, t.value)
  if (L()) {
    if (k === 'color') L()!.color = t.value
    else if (k === 'intensity') L()!.intensity = t.value
    else if (k === 'dist') L()!.dist = t.value
    else if (k === 'angle') L()!.angle = t.value
  }
}
const onLightChange = () => eng().commit()
function onLightCast(e: Event) {
  eng().setLightProp('cast', (e.target as HTMLInputElement).checked)
  eng().commit()
  eng().history.dirty = true
}
function delLight() { const e = eng(); e.sel && e.remove(e.sel); e.commit() }

// ---- block mesh ----
const onTess = () => eng().polySet('tess', p.tess)
const onTile = () => eng().polySet('uvTile', +p.uvTile)
const onDisp = () => eng().polySet('dispScale', +p.dispScale)
const onBump = () => eng().polySet('bump', +p.bump)
const onCrease = () => eng().polySet('crease', +p.crease)
const onRough = () => eng().polySet('rough', +p.rough)
</script>

<template>
  <div id="props" class="box" v-show="store.item.kind !== null">
    <div class="pr-head">
      <b class="pr-name" :title="store.selName">{{ store.selName }}</b>
      <span class="pr-chip">{{ chip }}</span>
    </div>

    <TransformBox />

    <!-- ================= light ================= -->
    <template v-if="store.item.kind === 'light' && L()">
      <hr />
      <label>Color <input type="color" id="lc" :value="L()!.color" @input="onLight('color', $event)" @change="onLightChange" /></label>
      <label>Intensity <span>{{ L()!.intensity }}</span></label>
      <input type="range" id="lint" min="0" max="10" step="0.05" :value="L()!.intensity" @input="onLight('intensity', $event)" @change="onLightChange" />
      <div v-show="L()!.type !== 'directional'">
        <label>Range, 0 = infinite <span>{{ L()!.dist }}</span></label>
        <input type="range" id="ldist" min="0" max="200" step="0.5" :value="L()!.dist" @input="onLight('dist', $event)" @change="onLightChange" />
        <div v-show="L()!.type === 'spot'">
          <label>Cone angle <span>{{ L()!.angle }}</span></label>
          <input type="range" id="lang" min="5" max="90" :value="L()!.angle" @input="onLight('angle', $event)" @change="onLightChange" />
        </div>
      </div>
      <div class="row">
        <label title="Shadows this light casts (the global Shadows toggle still gates everything)">
          <input type="checkbox" id="lcast" :checked="L()!.cast" @change="onLightCast" />Cast shadows
        </label>
      </div>
      <button id="ldel" style="margin-top:8px" @click="delLight">Delete light</button>
    </template>

    <!-- ================= model / image ================= -->
    <template v-else-if="store.item.kind === 'model' || store.item.kind === 'image'">
      <hr />
      <div class="sec">Material</div>
      <label>Shading</label>
      <select id="mode" :value="store.selMode" @change="onMode">
        <option value="pbr">PBR (original)</option>
        <option value="lambert">Lambert (old-school)</option>
        <option value="unlit">Unlit</option>
      </select>
      <!-- roughness / metalness / emission only exist in PBR shading -->
      <template v-if="store.selMode === 'pbr'">
        <label>Roughness <span>{{ store.item.rough }}</span></label>
        <input type="range" id="mrough" min="0" max="1" step="0.05" :value="store.item.rough" @input="onMat('rough', $event)" @change="commit" />
        <label>Metalness <span>{{ store.item.metal }}</span></label>
        <input type="range" id="mmetal" min="0" max="1" step="0.05" :value="store.item.metal" @input="onMat('metal', $event)" @change="commit" />
        <label>Emission <input type="color" id="memi" :value="store.item.emc" @input="onMat('emc', $event)" @change="commit" /></label>
        <label>Emission intensity <span>{{ store.item.emiI }}</span></label>
        <input type="range" id="memii" min="0" max="5" step="0.1" :value="store.item.emiI" @input="onMat('emi', $event)" @change="commit" />
      </template>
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
    </template>

    <!-- ================= block mesh ================= -->
    <!-- face tools + painting live in the left-hand BlockPanel (toolkit); -->
    <!-- this section keeps the object-wide properties only -->
    <template v-else-if="store.item.kind === 'poly'">
      <hr />
      <div class="sec">Object</div>
      <label>Shading</label>
      <select id="mode" :value="store.selMode" @change="onMode">
        <option value="pbr">PBR (original)</option>
        <option value="lambert">Lambert (old-school)</option>
        <option value="unlit">Unlit</option>
      </select>
      <label>Tessellation <span>{{ p.tess }}</span></label>
      <input type="range" id="tess" min="1" max="8" step="1" v-model.number="p.tess" @change="onTess" />
      <label>UV tile <span>{{ p.uvTile }}</span></label>
      <input type="range" id="uvtile" min="0.2" max="2" step="0.1" v-model="p.uvTile" @change="onTile" />
      <label>Displacement <span>{{ p.dispScale }}</span></label>
      <input type="range" id="disps" min="0" max="0.2" step="0.01" v-model="p.dispScale" @change="onDisp" />
      <label title="Scales the lighting from material height maps (needs displacement > 0)">Bump (lighting from height) <span>{{ p.bump }}</span></label>
      <input type="range" id="bump" min="0" max="4" step="0.1" v-model="p.bump" @change="onBump" />
      <label title="Smooth shading only across faces closer than this angle; 0 = fully faceted">Smooth angle <span>{{ p.crease }}°</span></label>
      <input type="range" id="crease" min="0" max="180" step="5" v-model="p.crease" @change="onCrease" />
      <template v-if="store.selMode === 'pbr'">
        <label>Roughness <span>{{ p.rough }}</span></label>
        <input type="range" id="rough" min="0" max="1" step="0.05" v-model="p.rough" @change="onRough" />
      </template>
      <div class="row">
        <label><input type="checkbox" id="cast" v-model="store.selCast" @change="onCast" />Cast shadows</label>
      </div>
      <div class="row" style="color:var(--mut);font-size:11px">Face tools + painting: <b>Block toolkit</b>, left side</div>
    </template>
  </div>
</template>

<style scoped>
.pr-head{display:flex;align-items:center;gap:8px;margin-bottom:2px}
.pr-name{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pr-chip{flex:0 0 auto;color:var(--mut);font-size:10px;border:1px solid var(--line);border-radius:8px;padding:0 7px}
.sec{color:var(--mut);font-size:10px;text-transform:uppercase;letter-spacing:.08em;margin:2px 0 4px}
</style>
