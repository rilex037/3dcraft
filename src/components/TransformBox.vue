<script setup lang="ts">
import { watch } from 'vue'
import { getEngine } from '../three/engine'
import { store } from '../state'

/**
 * Transform fields. Values live in the store, but the DOM inputs are updated
 * imperatively (skipping the focused one) so typing is never clobbered —
 * same behaviour as the original app.
 */

const $ = (id: string) => document.getElementById(id) as HTMLInputElement
const AXES = ['x', 'y', 'z']

watch(
  () => store.tfRev,
  () => {
    const force = store.tfForce
    const set = (id: string, v: string) => {
      const el = $(id)
      if (force || document.activeElement !== el) el.value = v
    }
    AXES.forEach((_, i) => {
      set('tp' + i, store.tf.p[i])
      set('tr' + i, store.tf.r[i])
      if (!store.tf.isLight) {
        set('ts' + i, store.tf.s[i])
        set('tz' + i, store.tf.z[i])
      }
    })
  }
)

const onEdit = (kind: string, i: number, e: Event) => getEngine().tEdit(kind, i, (e.target as HTMLInputElement).value)
const onUnit = () => getEngine().refreshT(true)
</script>

<template>
  <div id="tbox" class="box" v-show="store.tboxVisible">
    <div class="th">
      <b>Transform</b>
      <span style="display:flex;gap:10px;align-items:center">
        <label><input type="checkbox" id="tlock" v-model="store.tlock" />Lock ratio</label>
        <select id="tu" v-model="store.tu" @change="onUnit">
          <option value="1">m</option>
          <option value="100">cm</option>
          <option value="1000">mm</option>
        </select>
      </span>
    </div>
    <div class="tr"><span></span><i>X</i><i>Y</i><i>Z</i></div>
    <div class="tr"><span>Position</span>
      <input type="number" step="any" :id="'tp0'" @change="onEdit('p', 0, $event)" />
      <input type="number" step="any" :id="'tp1'" @change="onEdit('p', 1, $event)" />
      <input type="number" step="any" :id="'tp2'" @change="onEdit('p', 2, $event)" />
    </div>
    <div class="tr"><span>Rotation °</span>
      <input type="number" step="any" :id="'tr0'" @change="onEdit('r', 0, $event)" />
      <input type="number" step="any" :id="'tr1'" @change="onEdit('r', 1, $event)" />
      <input type="number" step="any" :id="'tr2'" @change="onEdit('r', 2, $event)" />
    </div>
    <div class="tr" id="trs" v-show="store.trsVisible"><span>Scale</span>
      <input type="number" step="any" :id="'ts0'" @change="onEdit('s', 0, $event)" />
      <input type="number" step="any" :id="'ts1'" @change="onEdit('s', 1, $event)" />
      <input type="number" step="any" :id="'ts2'" @change="onEdit('s', 2, $event)" />
    </div>
    <div class="tr" id="trz" v-show="store.trzVisible" title="Real size along the object's own axes (1 world unit = 1 m)"><span>Size</span>
      <input type="number" step="any" :id="'tz0'" @change="onEdit('z', 0, $event)" />
      <input type="number" step="any" :id="'tz1'" @change="onEdit('z', 1, $event)" />
      <input type="number" step="any" :id="'tz2'" @change="onEdit('z', 2, $event)" />
    </div>
  </div>
</template>
