<script setup lang="ts">
import { store } from '../state'
</script>

<template>
  <div
    id="sframe"
    v-show="store.sframe.visible"
    :style="{ width: store.sframe.w + 'px', height: store.sframe.h + 'px' }"
  ></div>
</template>
