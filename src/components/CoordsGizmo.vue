<script setup lang="ts">
import { onMounted, onBeforeUnmount, ref } from 'vue'
import * as THREE from 'three'
import { getEngine } from '../three/engine'
import { store } from '../state'

/**
 * Visual-only coords gizmo, bottom-left of the viewport. A small 2D-canvas axes
 * widget that mirrors the camera orientation (X red / Y green / Z blue, axes
 * pointing away from the camera fade out), plus a world-coordinate readout:
 * the point under the cursor (object hit, else the y=0 ground plane) and the
 * selected object's position, in the transform panel's units.
 * Not interactive, never rendered into the WebGL canvas — screenshots stay clean.
 */
const cv = ref<HTMLCanvasElement | null>(null)
let raf = 0

const SIZE = 84 // css px
const R = 27    // axis radius
const AXES = [
  { d: new THREE.Vector3(1, 0, 0), c: '#ff5f6e', l: 'X' },
  { d: new THREE.Vector3(0, 1, 0), c: '#7ddb63', l: 'Y' },
  { d: new THREE.Vector3(0, 0, 1), c: '#6d9bff', l: 'Z' },
]
const q = new THREE.Quaternion()
const v = new THREE.Vector3()

function draw() {
  raf = requestAnimationFrame(draw)
  const el = cv.value
  if (!el) return
  let eng: any = null
  try { eng = getEngine() } catch (_) { return }
  const cam = eng && eng.camera
  if (!cam) return
  const dpr = Math.min(devicePixelRatio || 1, 2)
  if (el.width !== SIZE * dpr) { el.width = SIZE * dpr; el.height = SIZE * dpr }
  const g = el.getContext('2d')!
  g.setTransform(dpr, 0, 0, dpr, 0, 0)
  g.clearRect(0, 0, SIZE, SIZE)
  const cx = SIZE / 2, cy = SIZE / 2

  // world axis directions → view space → 2D (screen y is flipped)
  q.copy(cam.quaternion).invert()
  const ax = AXES.map(a => {
    v.copy(a.d).applyQuaternion(q)
    return { c: a.c, l: a.l, x: cx + v.x * R, y: cy - v.y * R, z: v.z }
  })

  g.lineWidth = 1.5
  // negative ends: dim dots, drawn first
  ax.forEach(a => {
    const nx = cx - (a.x - cx), ny = cy - (a.y - cy)
    g.globalAlpha = .18
    g.fillStyle = a.c
    g.beginPath(); g.arc(nx, ny, 2.4, 0, Math.PI * 2); g.fill()
  })
  // positive axes: farthest first so the near ones sit on top; an axis pointing
  // toward the viewer (view-space z > 0) is drawn brighter
  ax.slice().sort((a, b) => a.z - b.z).forEach(a => {
    const t = Math.max(0, Math.min(1, (a.z + .7) / 1.4))
    g.globalAlpha = .3 + .7 * t
    g.strokeStyle = a.c
    g.beginPath(); g.moveTo(cx, cy); g.lineTo(a.x, a.y); g.stroke()
    g.fillStyle = a.c
    g.beginPath(); g.arc(a.x, a.y, 6.5, 0, Math.PI * 2); g.fill()
    g.globalAlpha = .55 + .45 * t
    g.fillStyle = '#fff'
    g.font = 'bold 9px system-ui,sans-serif'
    g.textAlign = 'center'; g.textBaseline = 'middle'
    g.fillText(a.l, a.x, a.y + .5)
  })
  g.globalAlpha = 1
}
onMounted(() => { raf = requestAnimationFrame(draw) })
onBeforeUnmount(() => cancelAnimationFrame(raf))

const unit = () => (+store.tu === 1000 ? 'mm' : +store.tu === 100 ? 'cm' : 'm')
</script>

<template>
  <div id="cgizmo" v-show="!store.camMode">
    <canvas ref="cv" :width="84" :height="84"></canvas>
    <div class="cg-txt">
      <div><span class="cg-k">cursor</span>
        <span v-if="store.coords.hasG" class="cg-v">{{ store.coords.gx }} {{ store.coords.gy }} {{ store.coords.gz }}<i>{{ unit() }}</i></span>
        <span v-else class="cg-v cg-off">—</span>
      </div>
      <div><span class="cg-k">select</span>
        <span v-if="store.coords.hasS" class="cg-v">{{ store.coords.sx }} {{ store.coords.sy }} {{ store.coords.sz }}<i>{{ unit() }}</i></span>
        <span v-else class="cg-v cg-off">—</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
#cgizmo{position:absolute;left:8px;bottom:calc(8px + env(safe-area-inset-bottom,0px));z-index:2;display:flex;align-items:flex-end;gap:6px;pointer-events:none}
#cgizmo canvas{width:84px;height:84px;display:block}
.cg-txt{display:flex;flex-direction:column;gap:2px;padding:4px 8px;background:var(--panel);border:1px solid var(--line);border-radius:8px;backdrop-filter:blur(8px);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;white-space:nowrap}
.cg-k{color:var(--mut);margin-right:8px}
.cg-v{color:var(--fg)}
.cg-v i{font-style:normal;color:var(--mut);margin-left:3px}
.cg-off{color:var(--mut)}
</style>
