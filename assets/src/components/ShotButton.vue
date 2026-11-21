<script setup lang="ts">
import { getEngine } from '../three/engine'
import { store } from '../state'
</script>

<template>
  <button id="shotbtn" class="box" v-show="store.shotBtnVisible" @click="getEngine().grabShot()">
    Grab screenshot (1920×1080)
  </button>
</template>
