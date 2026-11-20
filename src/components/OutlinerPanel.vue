<script setup lang="ts">
import { computed } from 'vue'
import { getEngine } from '../three/engine'
import { store } from '../state'

/**
 * Outliner — right column, top box. One row per scene object (imported models,
 * image planes, block meshes) and light. Click selects (shift = multi),
 * double-click frames, the eye toggles visibility, the H / Del keys act on the
 * current selection. Hidden rows are dimmed. The filter box matches names and
 * type labels; the chips narrow by kind.
 */
const eng = () => getEngine()

const chips = [
  { id: 'all', label: 'All' },
  { id: 'mesh', label: 'Meshes' },
  { id: 'poly', label: 'Block' },
  { id: 'light', label: 'Lights' },
] as const

const rows = computed(() => {
  const f = store.outFilter.trim().toLowerCase()
  return store.outliner.filter(it => {
    if (store.outKind === 'mesh' && it.kind !== 'model' && it.kind !== 'image') return false
    if (store.outKind === 'poly' && it.kind !== 'poly') return false
    if (store.outKind === 'light' && it.kind !== 'light') return false
    if (f && !(it.name.toLowerCase().includes(f) || it.typeLabel.toLowerCase().includes(f))) return false
    return true
  })
})

function clickRow(id: number, e: MouseEvent) {
  eng().selectById(id, e.shiftKey)
}
function dblRow(id: number) {
  eng().frameById(id)
}
function eye(id: number, e: MouseEvent) {
  e.stopPropagation()
  eng().toggleHiddenById(id)
}
</script>

<template>
  <div id="outliner" class="box">
    <div class="ot-head">
      <b>Outliner</b>
      <span class="ot-count" v-if="store.outliner.length">{{ store.outliner.length }}</span>
    </div>
    <input id="otfilter" type="text" placeholder="Filter…" v-model="store.outFilter" />
    <div class="ot-chips">
      <button v-for="c in chips" :key="c.id" :class="{ on: store.outKind === c.id }" @click="store.outKind = c.id">{{ c.label }}</button>
    </div>
    <div class="ot-list">
      <div v-if="!rows.length" class="ot-empty">
        {{ store.outliner.length ? 'no matches' : 'scene is empty — Create menu or drop files' }}
      </div>
      <div
        v-for="it in rows" :key="it.id"
        class="ot-row" :class="{ sel: it.selected, primary: it.primary, hidden: it.hidden }"
        :title="it.name + ' · ' + it.typeLabel + (it.hidden ? ' · hidden' : '')"
        @click="clickRow(it.id, $event)"
        @dblclick="dblRow(it.id)"
      >
        <span class="ot-ico" :data-k="it.kind">
          <!-- imported model: cube -->
          <svg v-if="it.kind === 'model'" viewBox="0 0 24 24"><path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z"/><path class="fill" d="M12 12l8-4.5L12 12 4 7.5l8 4.5zm0 0v9"/></svg>
          <!-- image plane: picture -->
          <svg v-else-if="it.kind === 'image'" viewBox="0 0 24 24"><rect x="3.5" y="5.5" width="17" height="13" rx="1.5"/><circle class="fill" cx="9" cy="10" r="1.4"/><path d="M20.5 15.5l-4.5-4.5-8.5 7.5"/></svg>
          <!-- block mesh: gridded cube -->
          <svg v-else-if="it.kind === 'poly'" viewBox="0 0 24 24"><rect x="4.5" y="4.5" width="15" height="15" rx="1.5"/><path d="M12 4.5v15M4.5 12h15"/></svg>
          <!-- light: sun -->
          <svg v-else viewBox="0 0 24 24"><circle cx="12" cy="12" r="3.6"/><path d="M12 3.5v2.6M12 17.9v2.6M3.5 12h2.6M17.9 12h2.6M6 6l1.8 1.8M16.2 16.2L18 18M18 6l-1.8 1.8M7.8 16.2L6 18"/></svg>
        </span>
        <span class="ot-name">{{ it.name }}</span>
        <span class="ot-type">{{ it.typeLabel }}</span>
        <button class="ot-eye" :title="it.hidden ? 'Show' : 'Hide'" @click="eye(it.id, $event)">
          <svg v-if="!it.hidden" viewBox="0 0 24 24"><path d="M2.5 12S6 5.8 12 5.8 21.5 12 21.5 12 18 18.2 12 18.2 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.6"/></svg>
          <svg v-else viewBox="0 0 24 24"><path d="M2.5 12S6 5.8 12 5.8 21.5 12 21.5 12 18 18.2 12 18.2 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.6"/><path d="M4.5 4.5l15 15"/></svg>
        </button>
      </div>
    </div>
    <div class="ot-hint">click select · dblclick frame · H hide</div>
  </div>
</template>

<style scoped>
.ot-head{display:flex;align-items:center;justify-content:space-between}
.ot-count{color:var(--mut);font-size:11px;border:1px solid var(--line);border-radius:8px;padding:0 7px}
#otfilter{width:100%;box-sizing:border-box;margin-top:6px;padding:4px 8px;border:1px solid var(--line);border-radius:6px;background:var(--bg);color:var(--fg);font:inherit}
#otfilter:focus{outline:1px solid var(--acc)}
.ot-chips{display:flex;gap:4px;margin-top:6px}
.ot-chips button{flex:1;padding:3px 0;font-size:11px}
.ot-chips button.on{background:var(--acc);color:#fff;border-color:var(--acc)}
.ot-list{margin-top:6px;overflow:auto;min-height:34px;max-height:34vh;flex:1 1 auto}
.ot-empty{color:var(--mut);padding:6px 2px}
.ot-row{display:flex;align-items:center;gap:6px;padding:3px 6px;border-radius:6px;cursor:pointer;user-select:none;min-height:24px}
.ot-row:hover{background:rgba(128,128,128,.16)}
.ot-row.sel{background:rgba(96,165,250,.22)}
.ot-row.primary{box-shadow:inset 2px 0 0 var(--acc)}
.ot-row.hidden{opacity:.42}
.ot-row.hidden .ot-name{color:var(--mut)}
.ot-ico{flex:0 0 auto;width:14px;height:14px;display:inline-flex}
.ot-ico svg{width:100%;height:100%;fill:none;stroke:currentColor;stroke-width:1.6;stroke-linejoin:round;stroke-linecap:round}
.ot-ico svg .fill{fill:currentColor;stroke:none}
.ot-ico[data-k='model']{color:#7d9cff}
.ot-ico[data-k='image']{color:#5fbf9f}
.ot-ico[data-k='poly']{color:#e8a34d}
.ot-ico[data-k='light']{color:#e6c84f}
.ot-name{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ot-type{flex:0 0 auto;color:var(--mut);font-size:10px}
.ot-eye{flex:0 0 auto;width:22px;height:20px;padding:0;display:inline-flex;align-items:center;justify-content:center;border-color:transparent;background:transparent;opacity:.55}
.ot-row:hover .ot-eye{opacity:1}
.ot-eye:hover{background:rgba(128,128,128,.25)}
.ot-eye svg{width:15px;height:15px;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linejoin:round;stroke-linecap:round}
.ot-hint{color:var(--mut);font-size:10px;margin-top:6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
</style>
