import * as THREE from 'three'
import { reactive } from 'vue'
import { MeshBVH, acceleratedRaycast } from 'three-mesh-bvh'
import { setStatus } from '../state'

const RAYS = 32
/** User-tweakable bake settings (sliders in the Global panel). */
export const bakeCfg = reactive({ amb: 0.3, light: 1, ao: 1, detail: 200 })

function meshOf(root: any): THREE.Mesh { return root.children[0].children[0] }

function restoreGeo(r: any) {
  if (!r.userData.preBakeGeo) return
  const m = meshOf(r)
  m.geometry.dispose()
  m.geometry = r.userData.preBakeGeo
  r.userData.preBakeGeo = null
}

/** BVH cache for static (imported) geometry: building one for a 1M+ tri mesh takes seconds, and it only changes if the geometry does. */
const bvhCache = new WeakMap<THREE.BufferGeometry, { bvh: MeshBVH; cnt: number; ver: number }>()
function bvhFor(geo: any, cache: boolean): MeshBVH {
  const pos = geo.attributes.position
  if (cache) {
    const c = bvhCache.get(geo)
    if (c && c.cnt === pos.count && c.ver === pos.version) return c.bvh
  }
  const bvh = new MeshBVH(geo)
  if (cache) bvhCache.set(geo, { bvh, cnt: pos.count, ver: pos.version })
  return bvh
}

/** Vertices sharing position + normal (UV seams, un-welded or subdivided triangles) get identical light: per vertex, the first vertex with the same key (or itself). */
function dupMap(pos: any, nor: any): Int32Array {
  const n = pos.count, rep = new Int32Array(n)
  const bb = new THREE.Box3().setFromBufferAttribute(pos as any)
  const q = Math.max(1e-9, bb.getSize(new THREE.Vector3()).length() * 2e-6)
  const k = 1 / q, kn = 24
  const cap = 1 << Math.ceil(Math.log2(n * 2 + 2)), mask = cap - 1
  const tab = new Int32Array(cap).fill(-1)
  const key = new Int32Array(6), key2 = new Int32Array(6)
  const fill = (i: number, o: Int32Array) => {
    o[0] = Math.round(pos.getX(i) * k); o[1] = Math.round(pos.getY(i) * k); o[2] = Math.round(pos.getZ(i) * k)
    o[3] = Math.round(nor.getX(i) * kn); o[4] = Math.round(nor.getY(i) * kn); o[5] = Math.round(nor.getZ(i) * kn)
  }
  for (let i = 0; i < n; i++) {
    fill(i, key)
    let h = 0
    for (let j = 0; j < 6; j++) h = Math.imul(h ^ key[j], 0x9e3779b1) ^ (h >>> 15)
    let slot = h & mask, found = i
    for (;;) {
      const r = tab[slot]
      if (r < 0) { tab[slot] = i; break }
      fill(r, key2)
      if (key2[0] === key[0] && key2[1] === key[1] && key2[2] === key[2] && key2[3] === key[3] && key2[4] === key[4] && key2[5] === key[5]) { found = r; break }
      slot = (slot + 1) & mask
    }
    rep[i] = found
  }
  return rep
}

const _ch = typeof MessageChannel !== 'undefined' ? new MessageChannel() : null
/** Yield to the browser without the 4 ms setTimeout clamp. */
const yieldUI = () => new Promise<void>(res => { if (_ch) { _ch.port1.onmessage = () => res(); _ch.port2.postMessage(0) } else setTimeout(res, 0) })

const smooth = (e0: number, e1: number, x: number) => { if (e1 - e0 < 1e-5) return x >= e1 ? 1 : 0; const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t) }

/** Split every triangle into an n×n grid (all attributes interpolated) so light has enough vertices to resolve spot cones/shadow edges. */
function subdivide(mesh: THREE.Mesh): THREE.BufferGeometry {
  const g: any = mesh.geometry, pos = g.attributes.position, idx = g.index.array
  const sc = new THREE.Vector3().setFromMatrixScale(mesh.matrixWorld), k = (sc.x + sc.y + sc.z) / 3
  const nt = idx.length / 3, a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3()
  const per = (t: number, tgt: number) => {
    a.fromBufferAttribute(pos, idx[t * 3]); b.fromBufferAttribute(pos, idx[t * 3 + 1]); c.fromBufferAttribute(pos, idx[t * 3 + 2])
    const e = Math.max(a.distanceTo(b), b.distanceTo(c), c.distanceTo(a)) * k
    return Math.min(24, Math.max(1, Math.ceil(e / tgt)))
  }
  let tgt = 0.25
  for (let it = 0; it < 4; it++) {
    let tot = 0
    for (let t = 0; t < nt; t++) { const n = per(t, tgt); tot += (n + 1) * (n + 2) / 2 }
    if (tot <= bakeCfg.detail * 1000) break
    tgt *= Math.sqrt(tot / (bakeCfg.detail * 1000)) * 1.05
  }
  const ns: number[] = []; let nv = 0, ni = 0
  for (let t = 0; t < nt; t++) { const n = per(t, tgt); ns.push(n); nv += (n + 1) * (n + 2) / 2; ni += n * n * 3 }
  const out = new THREE.BufferGeometry()
  const names = Object.keys(g.attributes)
  const arrs: Record<string, Float32Array> = {}
  names.forEach(nm => { arrs[nm] = new Float32Array(nv * g.attributes[nm].itemSize) })
  const index = new Uint32Array(ni * 1)
  let v0 = 0, ip = 0
  for (let t = 0; t < nt; t++) {
    const n = ns[t], base = v0, row: number[] = []
    const i0 = idx[t * 3], i1 = idx[t * 3 + 1], i2 = idx[t * 3 + 2]
    let o = v0
    for (let i = 0; i <= n; i++) {
      row.push(o - base)
      for (let j = 0; j <= n - i; j++, o++) {
        const wb = i / n, wc = j / n, wa = 1 - wb - wc
        for (const nm of names) {
          const at = g.attributes[nm], sz = at.itemSize, ar = at.array, dst = arrs[nm]
          for (let q = 0; q < sz; q++) dst[o * sz + q] = ar[i0 * sz + q] * wa + ar[i1 * sz + q] * wb + ar[i2 * sz + q] * wc
        }
      }
    }
    v0 = o
    for (let i = 0; i < n; i++) for (let j = 0; j < n - i; j++) {
      const p0 = base + row[i] + j, p1 = base + row[i] + j + 1, p2 = base + row[i + 1] + j
      index[ip++] = p0; index[ip++] = p2; index[ip++] = p1
      if (j < n - i - 1) { const p3 = base + row[i + 1] + j + 1; index[ip++] = p1; index[ip++] = p2; index[ip++] = p3 }
    }
  }
  names.forEach(nm => out.setAttribute(nm, new THREE.BufferAttribute(arrs[nm], g.attributes[nm].itemSize)))
  out.setIndex(new THREE.BufferAttribute(index.slice(0, ip), 1))
  return out
}

/** Per-vertex baked light: every light (sun / point / spot: colour, intensity, range, cone, per-light shadow flag) + sky/AO (hemisphere rays). Sealed space -> black. */
export interface BakeLight { type: string; dir: THREE.Vector3; pos: THREE.Vector3; color: THREE.Color; k: number; dist: number; decay: number; cosOuter: number; cosInner: number; shadow: boolean }

export async function bakeLight(roots: any[], lights: BakeLight[], extra: THREE.Mesh[] = []) {
  restoreProps(roots)
  const polys = roots.filter(r => r.userData.poly)
  if (!polys.length) { setStatus('Bake: no block mesh'); return }
  polys.forEach(restoreGeo)

  // occluders: poly meshes + props, any-hit BVH queries in each mesh's local space (no Raycaster allocations)
  interface Occ { bvh: MeshBVH; inv: THREE.Matrix4 }
  const occ: Occ[] = []
  const addOcc = (m: THREE.Mesh, cache: boolean) => {
    const geo: any = m.geometry
    if (!geo || !geo.attributes.position) return
    m.updateMatrixWorld(true)
    occ.push({ bvh: bvhFor(geo, cache), inv: new THREE.Matrix4().copy(m.matrixWorld).invert() })
  }
  setStatus('Building occluders…')
  await yieldUI()
  for (const r of polys) { r.updateMatrixWorld(true); addOcc(meshOf(r), false) }
  extra.forEach(m => addOcc(m, true)) // props: BVH is cached between bakes

  const lray = new THREE.Ray(), lo = new THREE.Vector3(), la = new THREE.Vector3(), tb = new THREE.Vector3(), tt = new THREE.Vector3()
  let farSq = Infinity
  const cbs = {
    intersectsBounds: (box: THREE.Box3) => {
      if (farSq === Infinity) return lray.intersectsBox(box)
      const pt = lray.intersectBox(box, tb)
      return pt !== null && (pt.distanceToSquared(lray.origin) <= farSq || box.containsPoint(lray.origin))
    },
    intersectsTriangle: (tri: any) => {
      const pt = lray.intersectTriangle(tri.a, tri.b, tri.c, false, tt)
      return pt !== null && pt.distanceToSquared(lray.origin) <= farSq
    },
  }
  /** true if anything blocks o + t·d for 0 < t < far (world units) */
  const hit = (o: THREE.Vector3, d: THREE.Vector3, far = Infinity) => {
    for (const oc of occ) {
      lo.copy(o).applyMatrix4(oc.inv)
      la.copy(o).add(d).applyMatrix4(oc.inv).sub(lo)
      const l = la.length()
      lray.origin.copy(lo); lray.direction.copy(la).divideScalar(l)
      farSq = far === Infinity ? Infinity : (far * l) * (far * l)
      if (oc.bvh.shapecast(cbs as any)) return true
    }
    return false
  }

  // fibonacci cosine-weighted hemisphere samples (local z up)
  const genSamp = (N: number) => {
    const a: THREE.Vector3[] = []
    for (let i = 0; i < N; i++) {
      const u = (i + 0.5) / N, ang = i * 2.399963
      const r = Math.sqrt(u), z = Math.sqrt(1 - u)
      a.push(new THREE.Vector3(r * Math.cos(ang), r * Math.sin(ang), z))
    }
    return a
  }
  const sampW = genSamp(RAYS), sampP = genSamp(12)
  const p = new THREE.Vector3(), n = new THREE.Vector3(), t = new THREE.Vector3(), b = new THREE.Vector3(), d = new THREE.Vector3(), o = new THREE.Vector3()
  let tY = performance.now(), done = 0, total = 0
  const out = [0, 0, 0]
  const lightAt = (samp: THREE.Vector3[]) => {
    o.copy(p).addScaledVector(n, 0.02)
    let cr = 0, cg = 0, cb = 0
    for (const L of lights) {
      let ndl: number, w = 1
      if (L.type === 'directional') {
        ndl = n.dot(L.dir)
        if (ndl <= 0 || (L.shadow && hit(o, L.dir))) continue
      } else {
        d.copy(L.pos).sub(o)
        const dist = d.length(); d.divideScalar(dist)
        ndl = n.dot(d)
        if (ndl <= 0) continue
        // same falloff as the realtime renderer: range 0 = no falloff, otherwise (1 - d/range)^decay
        if (L.dist > 0 && L.decay > 0) w = Math.pow(Math.max(0, 1 - dist / L.dist), L.decay)
        else if (L.dist > 0 && dist >= L.dist) w = 0
        if (L.type === 'spot') w *= smooth(L.cosOuter, L.cosInner, -d.dot(L.dir))
        if (w <= 0.001) continue
        if (L.shadow && hit(o, d, dist - 0.05)) continue
      }
      const f = ndl * w * L.k
      cr += L.color.r * f; cg += L.color.g * f; cb += L.color.b * f
    }
    t.set(Math.abs(n.y) < 0.99 ? 0 : 1, Math.abs(n.y) < 0.99 ? 1 : 0, 0).cross(n).normalize()
    b.crossVectors(n, t)
    let esc = 0
    for (const s of samp) {
      d.set(0, 0, 0).addScaledVector(t, s.x).addScaledVector(b, s.y).addScaledVector(n, s.z)
      if (!hit(o, d)) esc++
    }
    const sky = +bakeCfg.amb * (1 - +bakeCfg.ao + +bakeCfg.ao * (esc / samp.length)) + 0.003
    out[0] = Math.min(1, cr + sky); out[1] = Math.min(1, cg + sky); out[2] = Math.min(1, cb + sky)
  }
  /** cheap counter; only looks at the clock every 128 vertices and yields to the UI about every 40 ms */
  const tick = (): Promise<void> | null => {
    done++
    if ((done & 127) !== 0) return null
    const now = performance.now()
    if (now - tY < 40) return null
    setStatus(`Baking… ${Math.min(99, Math.round(done / total * 100))}%`)
    tY = performance.now()
    return yieldUI().then(() => { tY = performance.now() })
  }

  const subs = polys.map(r => { r.updateMatrixWorld(true); setStatus('Subdividing…'); const sg = subdivide(meshOf(r)); return sg })
  const reps = new Map<any, Int32Array>()
  const uniq = (rep: Int32Array) => { let u = 0; for (let i = 0; i < rep.length; i++) if (rep[i] === i) u++; return u }
  setStatus('Merging duplicate vertices…')
  await yieldUI()
  subs.forEach(sg => { const r = dupMap(sg.attributes.position, sg.attributes.normal); reps.set(sg, r); total += uniq(r) })
  const propGeo = extra.map(m => (m.geometry as any).attributes.normal ? m.geometry : null)
  propGeo.forEach(g => { if (!g) return; const r = dupMap((g as any).attributes.position, (g as any).attributes.normal); reps.set(g, r); total += uniq(r) })
  total = Math.max(1, total)
  await yieldUI()

  for (let pi = 0; pi < polys.length; pi++) {
    const r = polys[pi], mesh = meshOf(r)
    r.userData.preBakeGeo = mesh.geometry
    mesh.geometry = subs[pi]
    const geo = mesh.geometry
    const pos = geo.attributes.position, nor = geo.attributes.normal, rep = reps.get(geo)!
    const col = new Float32Array(pos.count * 3)
    const nm = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld)
    for (let i = 0; i < pos.count; i++) {
      const ri = rep[i]
      if (ri !== i) { col[i * 3] = col[ri * 3]; col[i * 3 + 1] = col[ri * 3 + 1]; col[i * 3 + 2] = col[ri * 3 + 2]; continue }
      p.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld)
      n.fromBufferAttribute(nor, i).applyMatrix3(nm).normalize()
      lightAt(sampW)
      col[i * 3] = out[0]; col[i * 3 + 1] = out[1]; col[i * 3 + 2] = out[2]
      const y = tick(); if (y) await y
    }
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3))
    const mat: any = mesh.material
    mat.vertexColors = true
    mat.needsUpdate = true
    if (!r.userData.baked) r.userData.preBakeMode = r.userData.mode || 'pbr'
    r.userData.baked = true
    r.userData.mode = 'unlit'
  }

  // imported props: per-instance geometry copy + vertex colors (their own mesh density, fewer sky rays)
  for (let ei = 0; ei < extra.length; ei++) {
    const m = extra[ei], g0: any = m.geometry, root = (m as any).userData.root
    if (!propGeo[ei]) continue
    const rep = reps.get(g0)!
    const geo = g0.clone()
    const pos = geo.attributes.position, nor = geo.attributes.normal
    const col = new Float32Array(pos.count * 3)
    const nm = new THREE.Matrix3().getNormalMatrix(m.matrixWorld)
    const sk: any = (m as any).isSkinnedMesh ? m : null
    if (sk) sk.skeleton.update()
    for (let i = 0; i < pos.count; i++) {
      const ri = rep[i]
      if (ri !== i) { col[i * 3] = col[ri * 3]; col[i * 3 + 1] = col[ri * 3 + 1]; col[i * 3 + 2] = col[ri * 3 + 2]; continue }
      if (sk) sk.boneTransform(i, p); else p.fromBufferAttribute(pos, i)
      p.applyMatrix4(m.matrixWorld)
      n.fromBufferAttribute(nor, i).applyMatrix3(nm).normalize()
      lightAt(sampP)
      col[i * 3] = out[0]; col[i * 3 + 1] = out[1]; col[i * 3 + 2] = out[2]
      const y = tick(); if (y) await y
    }
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3))
    m.userData.preBakeGeo = g0
    m.geometry = geo
    m.userData.baked = true
    if (!root.userData.baked) root.userData.preBakeMode = root.userData.mode || 'pbr'
    root.userData.baked = true
    root.userData.mode = 'unlit'
  }
  setStatus('Bake done')
}

function restoreProps(roots: any[]) {
  for (const r of roots) r.traverse((m: any) => {
    if (!m.isMesh || !m.userData.preBakeGeo) return
    m.geometry.dispose(); m.geometry = m.userData.preBakeGeo; m.userData.preBakeGeo = null; m.userData.baked = false
  })
}

export function clearBake(roots: any[]) {
  restoreProps(roots)
  for (const r of roots) {
    if (!r.userData.baked) continue
    if (!r.userData.poly) { r.userData.mode = r.userData.preBakeMode || 'pbr'; r.userData.baked = false; continue }
    restoreGeo(r)
    const mesh = meshOf(r), mat: any = mesh.material
    if (mesh.geometry.attributes.color) mesh.geometry.deleteAttribute('color')
    mat.vertexColors = false
    mat.needsUpdate = true
    r.userData.mode = r.userData.preBakeMode || 'pbr'
    r.userData.baked = false
  }
  setStatus('Bake cleared')
}
