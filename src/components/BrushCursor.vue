<script setup lang="ts">
import { computed } from 'vue'
import { store } from '../state'

/** Screen-space brush preview: the actual mask shape (or a round dab) at the brush size under the cursor. */
const c = store.brushCursor
const thumb = computed(() => {
  const i = store.masks.indexOf(store.poly.mask)
  return i >= 0 ? store.maskThumbs[i] : ''
})
const style = computed(() => ({
  left: c.x + 'px', top: c.y + 'px', width: store.poly.brush + 'px', height: store.poly.brush + 'px',
}))
</script>

<template>
  <div v-if="c.show" class="brushcur" :class="{ round: !thumb }" :style="style">
    <img v-if="thumb" :src="thumb" draggable="false" />
  </div>
</template>

<style>
.brushcur { position: fixed; transform: translate(-50%, -50%); pointer-events: none; z-index: 5; outline: 1px dashed rgba(255, 255, 255, .55); }
.brushcur.round { border-radius: 50%; }
.brushcur img { width: 100%; height: 100%; display: block; opacity: .45; mix-blend-mode: screen; image-rendering: auto; }
</style>
