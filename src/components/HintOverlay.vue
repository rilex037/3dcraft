<script setup lang="ts">
import { store } from '../state'
</script>

<template>
  <div id="hint" v-show="store.hint">
    Drop .glb files here (multiple OK, lands under the cursor)<br />
    Drop an image to insert it as a plane · .hdr to light the scene
  </div>
</template>
