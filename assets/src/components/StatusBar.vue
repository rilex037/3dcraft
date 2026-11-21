<script setup lang="ts">
import { store } from '../state'
</script>

<template>
  <div id="sbar" class="box">
    Tris <b>{{ store.tris }}</b>
    <span v-if="store.selTris !== null"> · Selected <b>{{ store.selTris }}</b></span>
  </div>
</template>
