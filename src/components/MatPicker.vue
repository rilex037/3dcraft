<script setup lang="ts">
/**
 * Material picker for large libraries: filter box + virtual-scrolled thumbnail grid
 * (only the visible rows are in the DOM, so 1000+ materials stay fast).
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'

const props = defineProps<{ items: string[]; thumbs: string[]; modelValue: string }>()
const emit = defineEmits<{ (e: 'update:modelValue', v: string): void }>()

const TILE = 50, GAP = 4, VIEW_H = 214
const q = ref('')
const box = ref<HTMLElement | null>(null)
const w = ref(220)
const top = ref(0)

const idx = computed(() => {
  const t = q.value.toLowerCase().split(/\s+/).filter(Boolean)
  const out: number[] = []
  props.items.forEach((n, i) => { const l = n.toLowerCase(); if (t.every(x => l.includes(x))) out.push(i) })
  return out
})
const cols = computed(() => Math.max(1, Math.floor((w.value + GAP) / (TILE + GAP))))
const rowH = TILE + GAP
const rows = computed(() => Math.ceil(idx.value.length / cols.value))
const first = computed(() => Math.max(0, Math.floor(top.value / rowH) - 1))
const last = computed(() => Math.min(rows.value, Math.ceil((top.value + VIEW_H) / rowH) + 1))
const vis = computed(() => {
  const out: { i: number; x: number; y: number }[] = []
  for (let r = first.value; r < last.value; r++)
    for (let c = 0; c < cols.value; c++) {
      const k = r * cols.value + c
      if (k >= idx.value.length) break
      out.push({ i: idx.value[k], x: c * (TILE + GAP), y: r * rowH })
    }
  return out
})

let ro: ResizeObserver | null = null
onMounted(() => {
  if (!box.value) return
  w.value = box.value.clientWidth
  ro = new ResizeObserver(() => { if (box.value) w.value = box.value.clientWidth })
  ro.observe(box.value)
})
onBeforeUnmount(() => ro && ro.disconnect())
watch(q, () => { top.value = 0; if (box.value) box.value.scrollTop = 0 })

function onScroll(e: Event) { top.value = (e.target as HTMLElement).scrollTop }
function reveal() {
  const k = idx.value.indexOf(props.items.indexOf(props.modelValue))
  if (k < 0 || !box.value) return
  box.value.scrollTop = Math.max(0, Math.floor(k / cols.value) * rowH - VIEW_H / 2 + TILE / 2)
}
onMounted(reveal)
</script>

<template>
  <div class="mp">
    <div class="mp-bar">
      <input v-model="q" type="text" placeholder="Filter materials…" spellcheck="false" @keydown.esc.stop="q = ''" @keydown.stop />
      <span>{{ idx.length }}/{{ items.length }}</span>
    </div>
    <div v-if="!items.length" class="mp-empty">no materials loaded</div>
    <div v-else-if="!idx.length" class="mp-empty">no match</div>
    <div v-else ref="box" class="mp-box" :style="{ height: VIEW_H + 'px' }" @scroll.passive="onScroll">
      <div class="mp-in" :style="{ height: rows * rowH + 'px' }">
        <button
          v-for="t in vis"
          :key="items[t.i]"
          type="button"
          class="mp-tile"
          :class="{ on: modelValue === items[t.i] }"
          :style="{ transform: `translate(${t.x}px,${t.y}px)`, width: TILE + 'px', height: TILE + 'px' }"
          :title="items[t.i]"
          @click="emit('update:modelValue', items[t.i])"
        >
          <img v-if="thumbs[t.i]" :src="thumbs[t.i]" :alt="items[t.i]" loading="lazy" draggable="false" />
          <span v-else>{{ items[t.i] }}</span>
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.mp-bar{display:flex;align-items:center;gap:6px;margin-bottom:4px}
.mp-bar input{flex:1;min-width:0}
.mp-bar span{color:var(--mut);font-size:10px;white-space:nowrap}
.mp-empty{color:var(--mut);padding:6px 0}
.mp-box{overflow-y:auto;overflow-x:hidden;position:relative}
.mp-in{position:relative}
.mp-tile{position:absolute;left:0;top:0;padding:0;border:2px solid transparent;border-radius:6px;overflow:hidden;background:var(--bg);outline:1px solid var(--line);outline-offset:-1px;display:flex;align-items:center;justify-content:center}
.mp-tile img{width:100%;height:100%;object-fit:cover;display:block}
.mp-tile span{font-size:9px;color:var(--mut);word-break:break-all;padding:2px}
.mp-tile.on{border-color:var(--acc);outline-color:var(--acc)}
</style>
