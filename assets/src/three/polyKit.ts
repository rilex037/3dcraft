import * as THREE from 'three'
import { store } from '../state'
import { matLib, sample, RES } from './matLib'

/**
 * Polygon modeling toolkit for Minecraft-like wall / building blockouts.
 *
 * A poly object is a real mesh inside the normal scene pipeline (so it gets
 * transformed, shadowed, exported to GLB like everything else), but its
 * geometry comes from a small quad-dominant topology:
 *
 *   root.userData.polyData = { verts: Vector3[], faces: number[][] }
 *
 * Face conventions:
 *   [a,b,c]         triangle
 *   [a,b,c,d]       quad (CCW seen from outside)
 *   [a,b,c,d,m]     quad merged to center: m is the center vertex, the face
 *                   still behaves as ONE face for selection / extrude / scale,
 *                   and Ctrl+LMB kills it (punches a window hole).
 *
 * Faces share a position-welded vertex table, so extrude / scale / merge move
 * shared vertex positions and neighbours stretch along — the surface never
 * tears. The render geometry welds coincident grid vertices, so displacement
 * displaces shared edges identically: faces stay stitched, never escape.
 *
 * One material per object (never per face): albedo + displacement + roughness
 * maps share the same planar per-face UVs, so they scale together. UVs are
 * world-space planar (dominant-axis projection) × UV-tile factor — uniform
 * texel density on every face. Tessellation is adaptive: every face is
 * subdivided to a uniform world-space cell size (1 / density slider), so
 * cells never stretch between faces.
 */

/*
 * Painting (1.0.2): the brush is SCREEN-SPACE. Each dab (a mask image or a soft round tip, N screen
 * pixels wide) is projected onto the visible block faces and baked into a per-face paint tile
 * (coverage + material id). The paint is stored in a texture atlas that the shader blends over the
 * face's base material, and it is baked into the albedo on export. Painting is independent of the
 * face grid and of the material textures' UV tiling.
 */
export const EXTRUDE_STEP = 1 // one cube: a push always adds a same-size voxel
export const SCALE_STEP = 0.2
const MAX_SUB = 64 // hard cap per edge (slider 8 x view LOD 8)
let tessLod = 1 // view-dependent multiplier on the density slider (set from userData.lod, 1 for export/bake)
let noLod = false
let edgeN: Map<string, number> | null = null // segments per shared edge (see edgeCounts)
const tessScale = new THREE.Vector3(1, 1, 1) // world scale of the object being tessellated

export interface PolyData {
  verts: THREE.Vector3[]
  faces: number[][]
  keys: string[]                          // lattice key of every vert
  meta: { c: number[]; d: number }[]      // owning block + direction of every face
  fmap: Map<string, number>               // "x|y|z#d" -> face index
}

/**
 * The AUTHORITATIVE model is a block grid:
 *   userData.cells : Map<"x|y|z", [x,y,z]>   solid blocks (block 0,0,0 spans -0.5..0.5)
 *   userData.off   : Map<"x|y|z", [dx,dy,dz]> per-lattice-corner distortion
 * The surface (polyData) is REGENERATED from it: one quad for every block side
 * that has no solid neighbour. Adding / removing a block therefore always
 * yields a closed shell with consistent outward winding — no dangling faces,
 * no reversed normals, whatever distortion the corners carry.
 */
const DIRS = [[0, 0, -1], [0, 0, 1], [0, -1, 0], [0, 1, 0], [-1, 0, 0], [1, 0, 0]]
const CORNER = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]]
const FACE = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [3, 7, 6, 2], [0, 4, 7, 3], [1, 2, 6, 5]]
const ck = (x: number, y: number, z: number) => x + '|' + y + '|' + z
const parseK = (k: string) => k.split('|').map(Number)

/** Rebuild the surface (verts / faces / meta) from cells + corner offsets. */
export function regen(root: any) {
  const u = root.userData
  const pd: PolyData = u.polyData
  const verts: THREE.Vector3[] = [], keys: string[] = [], faces: number[][] = [], meta: { c: number[]; d: number }[] = []
  const vmap = new Map<string, number>(), fmap = new Map<string, number>()
  const vid = (x: number, y: number, z: number) => {
    const k = ck(x, y, z)
    let i = vmap.get(k)
    if (i == null) {
      i = verts.length; vmap.set(k, i); keys.push(k)
      const o = u.off.get(k) || [0, 0, 0]
      verts.push(new THREE.Vector3(x - 0.5 + o[0], y - 0.5 + o[1], z - 0.5 + o[2]))
    }
    return i
  }
  u.cells.forEach((c: number[]) => {
    for (let d = 0; d < 6; d++) {
      const n = DIRS[d]
      if (u.cells.has(ck(c[0] + n[0], c[1] + n[1], c[2] + n[2]))) continue
      faces.push(FACE[d].map(ci => vid(c[0] + CORNER[ci][0], c[1] + CORNER[ci][1], c[2] + CORNER[ci][2])))
      meta.push({ c, d })
      fmap.set(ck(c[0], c[1], c[2]) + '#' + d, faces.length - 1)
    }
  })
  u.off.forEach((_: any, k: string) => { if (!vmap.has(k)) u.off.delete(k) }) // distortion of gone corners is dropped
  pd.verts = verts; pd.faces = faces; pd.keys = keys; pd.meta = meta; pd.fmap = fmap
}

/** Face of block c in direction d (null if that side is covered / absent). */
export function faceAt(root: any, c: number[], d: number): number | null {
  const i = root.userData.polyData.fmap.get(ck(c[0], c[1], c[2]) + '#' + d)
  return i == null ? null : i
}
export const dirOf = (d: number) => DIRS[d]

// ---------- face selection ----------

/** Stable identity of a face: its block + side. Survives regeneration. */
export function faceKey(root: any, fi: number): string | null {
  const m = root.userData.polyData.meta[fi]
  return m ? ck(m.c[0], m.c[1], m.c[2]) + '#' + m.d : null
}
export function faceOfKey(root: any, key: string): number | null {
  const i = root.userData.polyData.fmap.get(key)
  return i == null ? null : i
}
export function facesFromKeys(root: any, keys: string[]): number[] {
  const out: number[] = []
  keys.forEach(k => { const i = faceOfKey(root, k); if (i != null) out.push(i) })
  return out
}
/** All selected faces (the primary one is the last picked). */
export function getFaceSel(root: any): number[] {
  const u = root.userData, n = u.polyData.faces.length
  return (u.polyFaces || []).filter((i: number) => i < n)
}
export function setFaceSel(root: any, idx: number[], primary: number | null = idx.length ? idx[idx.length - 1] : null) {
  const u = root.userData
  u.polyFaces = Array.from(new Set(idx))
  u.polyFace = primary
}

/** Persist current positions of the given verts as corner offsets. */
export function storeOffsets(root: any, vis: number[]) {
  const u = root.userData, pd: PolyData = u.polyData
  vis.forEach(vi => {
    const k = pd.keys[vi], v = pd.verts[vi], [x, y, z] = parseK(k)
    const o = [v.x - (x - 0.5), v.y - (y - 0.5), v.z - (z - 0.5)]
    if (Math.abs(o[0]) + Math.abs(o[1]) + Math.abs(o[2]) < 1e-6) u.off.delete(k)
    else u.off.set(k, o)
  })
}

// ---------- creation ----------

/** Cube 1×1×1 centred on `pos`, added like an imported model root. */
export function makeCube(pos: THREE.Vector3, matName: string | null = null): any {
  const root = new THREE.Group()
  const m = new THREE.Group()
  root.add(m)
  const mat = new THREE.MeshStandardMaterial({ color: 0x9aa0a6, roughness: 0.85, metalness: 0, flatShading: true })
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), mat)
  mesh.userData = { orig: mat, root, polyMesh: true }
  m.add(mesh)
  root.userData = {
    name: 'block mesh', poly: true, key: Math.random().toString(36).slice(2),
    polyData: { verts: [], faces: [], keys: [], meta: [], fmap: new Map() } as PolyData,
    cells: new Map<string, number[]>([[ck(0, 0, 0), [0, 0, 0]]]),
    off: new Map<string, number[]>(),
    tess: 2, uvTile: 1, dispScale: 0.03, rough: 0.8, bump: 1, crease: 40,
    paint: new Map<string, string>(),          // face key ("x|y|z#d") -> base material name
    tiles: new Map<string, PTile>(),           // face key -> screen-painted layer (coverage + material id)
    palette: [] as string[],                   // material names referenced by the tiles (id - 1)
    paintVer: 0,
  }
  root.position.copy(pos)
  root.scale.setScalar(1) // 1 m voxel (scene units are meters); pushes are local so chunks always match cube size
  polyShader(root, mat)
  makeShadowMats(root)
  rebuild(root)
  if (matName && matLib.index(matName) >= 0) { // a new block mesh starts with the selected material, not blank
    const pd: PolyData = root.userData.polyData
    pd.meta.forEach(m => root.userData.paint.set(ck(m.c[0], m.c[1], m.c[2]) + '#' + m.d, matName))
    rebuild(root)
  }
  return root
}

// ---------- face helpers ----------

export function faceOutline(pd: PolyData, f: number[]): number[] {
  return f.length >= 5 ? f.slice(0, 4) : f.slice()
}

/** Outward normal of a face (Newell's method — correct for any polygon). */
export function faceNormal(pd: PolyData, f: number[]): THREE.Vector3 {
  const o = faceOutline(pd, f)
  const n = new THREE.Vector3()
  for (let i = 0; i < o.length; i++) {
    const a = pd.verts[o[i]], b = pd.verts[o[(i + 1) % o.length]]
    n.x += (a.y - b.y) * (a.z + b.z)
    n.y += (a.z - b.z) * (a.x + b.x)
    n.z += (a.x - b.x) * (a.y + b.y)
  }
  return n.normalize()
}

function faceCentroid(pd: PolyData, f: number[]): THREE.Vector3 {
  const o = faceOutline(pd, f)
  const c = new THREE.Vector3()
  o.forEach(i => c.add(pd.verts[i]))
  return c.divideScalar(o.length)
}

// ---------- geometry building ----------

/**
 * Canonical planar UV basis, chosen per dominant world axis only — never by
 * the face's own normal sign. Every face along the same axis gets the exact
 * same world-unit planar mapping: uniform tiling, wholly planar, identical
 * on opposite faces (no sign-flip mirroring).
 */
function uvBasis(n: THREE.Vector3): [THREE.Vector3, THREE.Vector3] {
  const ax = Math.abs(n.x), ay = Math.abs(n.y), az = Math.abs(n.z)
  if (ax >= ay && ax >= az) return [new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 1, 0)]  // (z, y)
  if (ay >= az) return [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, 1)]              // (x, z)
  return [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0)]                            // (x, y)
}

/** Quantised position key. Math.round()+0 avoids the "-0.0000" vs "0.0000" mismatch of toFixed. */
const q4 = (x: number) => Math.round(x * 1e4) + 0
const pkey = (v: THREE.Vector3) => q4(v.x) + '|' + q4(v.y) + '|' + q4(v.z)

interface GeoSink {
  pos: number[]
  uv: number[]
  idx: number[]
  mat: number[]       // per vertex: base material layer of the face it belongs to (-1 = none)
  fid: number[]       // per vertex: topology face it belongs to (vertices are never shared between faces)
  kid: number[]       // per vertex: id of its quantised position (shared across materials)
  fuv: number[]       // per vertex: face-local (u,v), used by the bake
  triFace: number[]   // per triangle: topology face index
  weld: Map<string, number> | null // (position, material) → vertex index (null = loose)
  keys: Map<string, number>
  curMat: number
  curF: number
}

const newSink = (weld: boolean): GeoSink => ({
  pos: [], uv: [], idx: [], mat: [], fid: [], kid: [], fuv: [], triFace: [],
  weld: weld ? new Map() : null, keys: new Map(), curMat: -1, curF: 0,
})

function addV(w: GeoSink, p: THREE.Vector3, uv: [number, number], fuv?: [number, number]): number {
  const pk = pkey(p)
  let id = w.keys.get(pk)
  if (id == null) { id = w.keys.size; w.keys.set(pk, id) }
  if (w.weld) {
    const key = pk + '#' + w.curMat + '#' + w.curF // per face: every face owns its paint-atlas tile
    const got = w.weld.get(key)
    if (got != null) return got // welded: shared position+material → no cracks
    w.weld.set(key, w.pos.length / 3)
  }
  w.pos.push(p.x, p.y, p.z)
  w.uv.push(uv[0], uv[1])
  w.mat.push(w.curMat)
  w.fid.push(w.curF)
  w.kid.push(id)
  w.fuv.push(fuv ? fuv[0] : 0, fuv ? fuv[1] : 0)
  return w.pos.length / 3 - 1
}

function tri(w: GeoSink, a: number, b: number, c: number) {
  w.idx.push(a, b, c)
  w.triFace.push(w.curF)
}

/** Face point by bilinear interpolation: u along v0→v1, v along v0→v3. */
export function quadPoint(pd: PolyData, o: number[], u: number, v: number): THREE.Vector3 {
  const [a, b, c, d] = o.map(i => pd.verts[i])
  return new THREE.Vector3()
    .addScaledVector(a, (1 - u) * (1 - v))
    .addScaledVector(b, u * (1 - v))
    .addScaledVector(c, u * v)
    .addScaledVector(d, (1 - u) * v)
}

const clampSub = (x: number) => Math.max(1, Math.min(MAX_SUB, Math.ceil(x - 1e-6)))
/** World-space length of the edge a-b (object scale applied). */
const wlen = (a: THREE.Vector3, b: THREE.Vector3) => Math.hypot((a.x - b.x) * tessScale.x, (a.y - b.y) * tessScale.y, (a.z - b.z) * tessScale.z)

const ekey = (a: number, b: number) => a < b ? a + '_' + b : b + '_' + a

/**
 * Segments for every edge of the mesh. An edge's count depends on its world length (same density everywhere),
 * and OPPOSITE edges of a quad are forced equal (union-find over edge loops, count = the longest edge of the
 * loop). Both faces that share an edge therefore always use the same count, and a quad's grid matches all four
 * of its edges: no T-junctions, no cracks, even on stretched / flared faces and big single faces.
 */
function edgeCounts(pd: PolyData, d: number): Map<string, number> {
  const par = new Map<string, string>()
  const find = (k: string): string => { let r = k; while (par.get(r) !== r) r = par.get(r)!; let c = k; while (par.get(c) !== r) { const n = par.get(c)!; par.set(c, r); c = n } return r }
  const add = (k: string) => { if (!par.has(k)) par.set(k, k) }
  const len = new Map<string, number>()
  const reg = (a: number, b: number) => { const k = ekey(a, b); add(k); if (!len.has(k)) len.set(k, wlen(pd.verts[a], pd.verts[b])); return k }
  pd.faces.forEach(f => {
    const o = faceOutline(pd, f)
    const ks = o.map((v, i) => reg(v, o[(i + 1) % o.length]))
    if (f.length === 4 && o.length === 4) {
      const u = (x: string, y: string) => { const a = find(x), b = find(y); if (a !== b) par.set(a, b) }
      u(ks[0], ks[2]); u(ks[1], ks[3])
    }
  })
  const mx = new Map<string, number>()
  len.forEach((l, k) => { const r = find(k); mx.set(r, Math.max(mx.get(r) || 0, l)) })
  const out = new Map<string, number>()
  len.forEach((_, k) => out.set(k, clampSub(mx.get(find(k))! * d)))
  return out
}

/** Triangle count of the object at a given view LOD (cheap, no geometry built). */
export function estimateTris(root: any, lod: number): number {
  const u = root.userData, pd: PolyData = u.polyData
  root.updateMatrixWorld(true)
  tessScale.setFromMatrixScale(root.children[0].children[0].matrixWorld)
  const m = edgeCounts(pd, lod * (u.tess || 1))
  let t = 0
  pd.faces.forEach(f => {
    const o = faceOutline(pd, f)
    const en = (i: number) => m.get(ekey(o[i], o[(i + 1) % o.length]))!
    if (f.length >= 5) for (let k = 0; k < 4; k++) t += en(k) * en(k)
    else if (o.length === 4) t += 2 * en(0) * en(1)
    else t += Math.max(en(0), en(1), en(2)) ** 2
  })
  return t
}

/** Barycentric grid of triangle (a,b,c): i toward b, j toward c. */
function baryFan(w: GeoSink, a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, s: number, P2: (p: THREE.Vector3) => [number, number]): number {
  const bp = (u: number, v: number) => new THREE.Vector3().copy(a).addScaledVector(new THREE.Vector3().subVectors(b, a), u).addScaledVector(new THREE.Vector3().subVectors(c, a), v)
  let count = 0
  for (let i = 0; i < s; i++) for (let j = 0; j < s - i; j++) {
    const A = bp(i / s, j / s), B = bp((i + 1) / s, j / s), C = bp(i / s, (j + 1) / s)
    if (j < s - 1 - i) {
      const D = bp((i + 1) / s, (j + 1) / s)
      tri(w, addV(w, A, P2(A)), addV(w, B, P2(B)), addV(w, C, P2(C)))
      tri(w, addV(w, B, P2(B)), addV(w, D, P2(D)), addV(w, C, P2(C)))
      count += 2
    } else {
      tri(w, addV(w, A, P2(A)), addV(w, B, P2(B)), addV(w, C, P2(C)))
      count++
    }
  }
  return count
}

/**
 * Append one face's tessellated triangles to the sink. Returns tri count.
 * Every edge of every face is split into exactly N segments (N = density), no
 * matter how long it is. Neighbouring faces therefore always produce the same
 * vertices along a shared edge — no T-junctions, so displacement can never
 * open cracks between faces.
 */
export function tessFace(w: GeoSink, pd: PolyData, f: number[], cell: number): number {
  const n = faceNormal(pd, f)
  const [t1, t2] = uvBasis(n)
  const P2 = (p: THREE.Vector3): [number, number] => [p.dot(t1), p.dot(t2)]
  const o = faceOutline(pd, f)
  const d = tessLod / cell // segments per WORLD unit
  const V = (i: number) => pd.verts[o[i]]
  const en = (i: number) => { const j = (i + 1) % o.length; return (edgeN && edgeN.get(ekey(o[i], o[j]))) || clampSub(wlen(V(i), V(j)) * d) }

  if (f.length >= 5) {
    const c = pd.verts[f[4]]
    let count = 0
    for (let k = 0; k < 4; k++) count += baryFan(w, V(k), V((k + 1) % 4), c, en(k), P2)
    return count
  }

  if (o.length === 4) {
    const Nu = en(0), Nv = en(1) // opposite edges share a count (edgeCounts), so the grid fits all 4 edges
    let count = 0
    for (let i = 0; i < Nu; i++) for (let j = 0; j < Nv; j++) {
      const fu: [number, number][] = [[i / Nu, j / Nv], [(i + 1) / Nu, j / Nv], [(i + 1) / Nu, (j + 1) / Nv], [i / Nu, (j + 1) / Nv]]
      const ids = fu.map(([a, b]) => { const p = quadPoint(pd, o, a, b); return addV(w, p, P2(p), [a, b]) })
      tri(w, ids[0], ids[1], ids[2])
      tri(w, ids[0], ids[2], ids[3])
      count += 2
    }
    return count
  }

  const [a, b, c] = o.map(i => pd.verts[i])
  return baryFan(w, a, b, c, Math.max(en(0), en(1), en(2)), P2)
}

/** Base material layer of every face of the current topology. */
function faceLayers(root: any): { base: number[] } {
  const u = root.userData, pd: PolyData = u.polyData
  const base: number[] = []
  pd.meta.forEach(m => base.push(matLib.index(u.paint.get(ck(m.c[0], m.c[1], m.c[2]) + '#' + m.d))))
  return { base }
}

interface Built { w: GeoSink; nrm: Float32Array; owner: Int32Array; faces: number[]; sn: Float32Array }

/**
 * Build the render buffers. Vertices are welded per (position, material) so the
 * fragment stage knows the face's material, while normals and the displacement
 * material ("owner") are resolved per POSITION: every duplicate of a shared
 * point is pushed the same way → no cracks at material borders.
 */
function build(root: any, weld: boolean): Built {
  regen(root)
  root.updateMatrixWorld(true)
  tessLod = noLod ? 1 : (root.userData.lod || 1)
  tessScale.setFromMatrixScale(root.children[0].children[0].matrixWorld)
  const pd: PolyData = root.userData.polyData
  const cell = 1 / (root.userData.tess || 1)
  edgeN = edgeCounts(pd, tessLod / cell) // per-edge-loop segment counts for this build
  const L = faceLayers(root)
  const w = newSink(weld)
  pd.faces.forEach((f, i) => { w.curF = i; w.curMat = L.base[i]; tessFace(w, pd, f, cell) })

  const nk = w.keys.size
  const acc = new Float32Array(nk * 3)
  const owner = new Int32Array(nk).fill(-1)
  const pos = w.pos, A = new THREE.Vector3(), B = new THREE.Vector3(), C = new THREE.Vector3()
  for (let t = 0; t < w.idx.length; t += 3) {
    const a = w.idx[t], b = w.idx[t + 1], c = w.idx[t + 2]
    A.fromArray(pos, a * 3); B.fromArray(pos, b * 3); C.fromArray(pos, c * 3)
    const n = B.sub(A).cross(C.sub(A)) // area-weighted
    for (const v of [a, b, c]) { const k = w.kid[v] * 3; acc[k] += n.x; acc[k + 1] += n.y; acc[k + 2] += n.z }
  }
  for (let v = 0; v < w.kid.length; v++) {
    const k = w.kid[v], m = w.mat[v] // displacement follows the base material
    const cur = owner[k]
    // displacement owner: a material that has a height map beats one without, then lowest id
    const hm = m >= 0 && matLib.hasH[m], hc = cur >= 0 && matLib.hasH[cur]
    if (cur < 0 && !hm) continue
    if (cur < 0 || (hm && !hc) || (hm === hc && m < cur)) owner[k] = hm ? m : -1
  }
  for (let k = 0; k < nk; k++) {
    const l = Math.hypot(acc[k * 3], acc[k * 3 + 1], acc[k * 3 + 2]) || 1
    acc[k * 3] /= l; acc[k * 3 + 1] /= l; acc[k * 3 + 2] /= l
  }
  // shading normals: smooth only across faces closer than the crease angle (hard cube edges stay hard, gentle slopes smooth out)
  const nvv = w.kid.length, sn = new Float32Array(nvv * 3)
  const perKey = new Map<number, Map<number, number[]>>() // welded key -> face -> area-weighted normal sum
  for (let t = 0; t < w.idx.length; t += 3) {
    const a = w.idx[t], b = w.idx[t + 1], c = w.idx[t + 2]
    A.fromArray(pos, a * 3); B.fromArray(pos, b * 3); C.fromArray(pos, c * 3)
    const n = B.sub(A).cross(C.sub(A))
    const f = w.fid[a]
    for (const v of [a, b, c]) {
      const k = w.kid[v]
      let m = perKey.get(k); if (!m) { m = new Map(); perKey.set(k, m) }
      const e = m.get(f); if (e) { e[0] += n.x; e[1] += n.y; e[2] += n.z } else m.set(f, [n.x, n.y, n.z])
    }
  }
  const cosC = Math.cos(Math.min(180, Math.max(0, root.userData.crease ?? 40)) * Math.PI / 180)
  for (let v = 0; v < nvv; v++) {
    const m = perKey.get(w.kid[v])!, own = m.get(w.fid[v])
    if (!own) continue
    const ol = Math.hypot(own[0], own[1], own[2]) || 1
    let x = 0, y = 0, z = 0
    m.forEach(e => {
      const el = Math.hypot(e[0], e[1], e[2]) || 1
      if ((e[0] * own[0] + e[1] * own[1] + e[2] * own[2]) / (el * ol) >= cosC - 1e-6) { x += e[0]; y += e[1]; z += e[2] }
    })
    const l = Math.hypot(x, y, z) || 1
    sn[v * 3] = x / l; sn[v * 3 + 1] = y / l; sn[v * 3 + 2] = z / l
  }
  return { w, nrm: acc, owner, faces: pd.faces.map((_, i) => i), sn }
}

/**
 * Rebuild the render geometry of a poly root from its topology.
 * Vertices are position-welded (stitched displacement), tessellation is
 * adaptive to a uniform world-space cell size = 1 / density.
 */
export function rebuild(root: any) {
  const mesh: THREE.Mesh = root.children[0].children[0]
  const { w, nrm, owner, sn } = build(root, true)
  const L = syncPaint(root)
  const nv = w.kid.length
  const normal = new Float32Array(nv * 3), dm = new Float32Array(nv)
  for (let v = 0; v < nv; v++) {
    const k = w.kid[v]
    normal[v * 3] = nrm[k * 3]; normal[v * 3 + 1] = nrm[k * 3 + 1]; normal[v * 3 + 2] = nrm[k * 3 + 2]
    dm[v] = owner[k]
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(w.pos, 3))
  g.setAttribute('normal', new THREE.BufferAttribute(normal, 3)) // welded: displacement direction (must match across faces)
  g.setAttribute('aSN', new THREE.BufferAttribute(sn, 3)) // shading normal (crease angle)
  g.setAttribute('uv', new THREE.Float32BufferAttribute(w.uv, 2))
  g.setAttribute('aMat', new THREE.Float32BufferAttribute(w.mat, 1))
  const puv = new Float32Array(nv * 2), PSa = L.T - 2 * L.pad
  for (let v = 0; v < nv; v++) {
    const fi = w.fid[v], cx = (fi % L.cols) * L.T, cy = Math.floor(fi / L.cols) * L.T
    puv[v * 2] = (cx + L.pad + w.fuv[v * 2] * PSa) / L.AW
    puv[v * 2 + 1] = (cy + L.pad + w.fuv[v * 2 + 1] * PSa) / L.AH
  }
  g.setAttribute('aPUV', new THREE.BufferAttribute(puv, 2))
  g.setAttribute('aDMat', new THREE.BufferAttribute(dm, 1))
  // vertices on a face border: each face has its own paint tile, so paint-driven displacement there would differ per side and tear the seam
  const edgeA = new Float32Array(nv)
  for (let v = 0; v < nv; v++) { const fu = w.fuv[v * 2], fv = w.fuv[v * 2 + 1]; edgeA[v] = (fu < 1e-4 || fu > 1 - 1e-4 || fv < 1e-4 || fv > 1 - 1e-4) ? 1 : 0 }
  g.setAttribute('aEdge', new THREE.BufferAttribute(edgeA, 1))
  const pids = new Float32Array(nv * 4).fill(-1)
  g.setAttribute('aPIds', new THREE.BufferAttribute(pids, 4))
  const fr = new Map<number, [number, number]>() // face -> [first, last] vertex (a face's vertices are contiguous)
  for (let v = 0; v < nv; v++) { const r = fr.get(w.fid[v]); if (r) r[1] = v; else fr.set(w.fid[v], [v, v]) }
  root.userData.faceRange = fr
  { const sh: any = mesh.material && (mesh.material as any).userData.shader; if (sh && sh.uniforms.uVtxStep) sh.uniforms.uVtxStep.value = 1 / ((root.userData.tess || 1) * (root.userData.lod || 1)) }
  const lmI = libMap(root.userData)
  for (let fi = 0; fi < L.keys.length; fi++) writeFaceIds(root, g, fi, root.userData.tiles.get(L.keys[fi]), lmI)
  g.setIndex(w.idx)
  if (root.userData.baked) { // geometry changed -> bake is stale
    const mt: any = mesh.material; mt.vertexColors = false; mt.needsUpdate = true
    root.userData.mode = root.userData.preBakeMode || 'pbr'; root.userData.baked = false
  }
  if (root.userData.preBakeGeo) { root.userData.preBakeGeo.dispose(); root.userData.preBakeGeo = null }
  mesh.geometry.dispose()
  mesh.geometry = g
  mesh.userData.triFace = w.triFace
  root.userData.tris = null // clear the countTris cache
}

/** Material-library layer of each of a face's 4 paint slots → aPIds of all the face's vertices (-1 = none). */
function writeFaceIds(root: any, g: THREE.BufferGeometry, fi: number, tile: PTile | undefined, lm: number[]) {
  const r = (root.userData.faceRange as Map<number, [number, number]> | undefined)?.get(fi)
  if (!r) return
  const a = g.getAttribute('aPIds') as THREE.BufferAttribute
  for (let v = r[0]; v <= r[1]; v++) for (let k = 0; k < 4; k++) (a.array as Float32Array)[v * 4 + k] = tile && tile.ids[k] ? lm[tile.ids[k]] - 1 : -1
  a.needsUpdate = true
}

// ---------- face picking ----------

/** Map a raycast triangle index to a topology face index (null if none). */
export function triToFace(root: any, triIdx: number): number | null {
  const mesh: any = root.children[0].children[0]
  const tf: number[] = mesh.userData.triFace || []
  const f = tf[triIdx]
  return f == null ? null : f
}

// ---------- component selection (vertex / edge / face) ----------

export type PolyMode = 'object' | 'vertex' | 'edge' | 'face'
const edgeKey = (a: string, b: string) => (a < b ? a + '~' + b : b + '~' + a)

function kmap(pd: PolyData): Map<string, number> {
  const a: any = pd
  if (a._kf !== pd.keys) { a._kf = pd.keys; a._km = new Map(pd.keys.map((k, i) => [k, i] as [string, number])) }
  return a._km
}
const quad = (f: number[]) => (f.length >= 5 ? f.slice(0, 4) : f)

/** Stable ids of the selection in a mode (vertex: lattice key, edge: "a~b", face: "cell#dir"). */
export function getCompKeys(root: any, mode: PolyMode): string[] {
  const u = root.userData
  if (mode === 'vertex') { const m = kmap(u.polyData); return (u.polyVKeys || []).filter((k: string) => m.has(k)) }
  if (mode === 'edge') { const m = kmap(u.polyData); return (u.polyEKeys || []).filter((k: string) => k.split('~').every(x => m.has(x))) }
  return getFaceSel(root).map(fi => faceKey(root, fi)!).filter(Boolean)
}
export function setCompKeys(root: any, mode: PolyMode, keys: string[]) {
  const u = root.userData, ks = Array.from(new Set(keys))
  if (mode === 'vertex') u.polyVKeys = ks
  else if (mode === 'edge') u.polyEKeys = ks
  else setFaceSel(root, facesFromKeys(root, ks))
}
export function getFaceKeysAll(root: any): string[] { return getFaceSel(root).map(fi => faceKey(root, fi)!).filter(Boolean) }

/** Unique vertex indices touched by the selection of `mode` (what the gizmo moves). */
export function selectedVerts(root: any, mode: PolyMode): number[] {
  const pd: PolyData = root.userData.polyData, m = kmap(pd), out = new Set<number>()
  if (mode === 'vertex') getCompKeys(root, 'vertex').forEach(k => out.add(m.get(k)!))
  else if (mode === 'edge') getCompKeys(root, 'edge').forEach(k => k.split('~').forEach(x => out.add(m.get(x)!)))
  else getFaceSel(root).forEach(fi => pd.faces[fi] && quad(pd.faces[fi]).forEach(vi => out.add(vi)))
  return Array.from(out)
}

function faceEdgeKeys(root: any, fi: number): string[] {
  const pd: PolyData = root.userData.polyData, f = quad(pd.faces[fi])
  return f.map((vi, i) => edgeKey(pd.keys[vi], pd.keys[f[(i + 1) % f.length]]))
}

/** Maya-style: keep the selection when the component type changes (converted to the new type). */
export function convertSel(root: any, from: PolyMode, to: PolyMode) {
  const u = root.userData, pd: PolyData = u.polyData
  if (from === to) return
  const vs = new Set(getCompKeys(root, 'vertex')), es = new Set(getCompKeys(root, 'edge')), fk = getFaceSel(root)
  let nv: string[] = [], ne: string[] = [], nf: number[] = []
  if (from === 'face' || from === 'object') {
    fk.forEach(fi => { quad(pd.faces[fi]).forEach(vi => nv.push(pd.keys[vi])); faceEdgeKeys(root, fi).forEach(k => ne.push(k)) })
    nf = fk
  } else if (from === 'edge') {
    es.forEach(k => k.split('~').forEach(x => nv.push(x)))
    ne = Array.from(es)
    pd.faces.forEach((f, fi) => { if (faceEdgeKeys(root, fi).every(k => es.has(k))) nf.push(fi) })
  } else {
    nv = Array.from(vs)
    pd.faces.forEach((f, fi) => { if (quad(f).every(vi => vs.has(pd.keys[vi]))) { nf.push(fi); faceEdgeKeys(root, fi).forEach(k => ne.push(k)) } })
  }
  if (to === 'vertex') { u.polyVKeys = Array.from(new Set(nv)); }
  else if (to === 'edge') { u.polyEKeys = Array.from(new Set(ne)) }
  else setFaceSel(root, Array.from(new Set(nf)))
}

const dSeg = (p: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3) => {
  const ab = b.clone().sub(a), t = Math.max(0, Math.min(1, p.clone().sub(a).dot(ab) / (ab.lengthSq() || 1)))
  return p.distanceTo(a.clone().addScaledVector(ab, t))
}

/** Component of `mode` on face fi nearest to local-space point p. */
export function pickComponent(root: any, mode: PolyMode, fi: number, p: THREE.Vector3): { id: string; v?: number; e?: [number, number] } | null {
  const pd: PolyData = root.userData.polyData, f = pd.faces[fi]
  if (!f) return null
  const q = quad(f)
  if (mode === 'vertex') {
    let best = Infinity, bv = q[0]
    q.forEach(vi => { const d = pd.verts[vi].distanceTo(p); if (d < best) { best = d; bv = vi } })
    return { id: pd.keys[bv], v: bv }
  }
  if (mode === 'edge') {
    let best = Infinity, be: [number, number] = [q[0], q[1]]
    q.forEach((vi, i) => { const wi = q[(i + 1) % q.length], d = dSeg(p, pd.verts[vi], pd.verts[wi]); if (d < best) { best = d; be = [vi, wi] } })
    return { id: edgeKey(pd.keys[be[0]], pd.keys[be[1]]), e: be }
  }
  return { id: faceKey(root, fi)! }
}

// ---------- loop selection (Shift + double-click) ----------

/**
 * Ids (in `mode`) of the whole loop through the component picked on face fi at local point p.
 * `prevId` (a component already selected, same mode) sets the direction when it lies in the same
 * ring; otherwise the loop runs across the edge nearest to p / around the face that was clicked.
 * Edge / vertex loops: the closed ring of surface edges in one lattice plane. Face loops: the belt of
 * faces of one block layer (same ring a loop cut would cut).
 */
export function loopSelect(root: any, mode: PolyMode, fi: number, p: THREE.Vector3, prevId: string | null): string[] {
  const pd: PolyData = root.userData.polyData, f = pd.faces[fi], m = pd.meta[fi]
  if (!f || !m) return []
  const q = quad(f), n = dirAxis(m.d)
  // nearest edge of the clicked face
  let best = Infinity, ne: [number, number] = [q[0], q[1]]
  q.forEach((vi, i) => { const wi = q[(i + 1) % q.length], d = dSeg(p, pd.verts[vi], pd.verts[wi]); if (d < best) { best = d; ne = [vi, wi] } })
  const axisOf = (a: string, b: string) => { const A = parseK(a), B = parseK(b); return A.findIndex((v, j) => v !== B[j]) }
  const bAx = axisOf(pd.keys[ne[0]], pd.keys[ne[1]])

  if (mode === 'face') {
    let axis = bAx
    const pm = prevId ? pd.meta[pd.fmap.get(prevId) ?? -1] : null
    if (pm) {
      const same = [0, 1, 2].filter(a => pm.c[a] === m.c[a] && dirAxis(pm.d) !== a && dirAxis(m.d) !== a)
      if (same.length && !same.includes(axis)) axis = same[0]
    }
    const k = m.c[axis]
    const inSet = (i: number) => { const mm = pd.meta[i]; return !!mm && mm.c[axis] === k && dirAxis(mm.d) !== axis }
    if (!inSet(fi)) return [faceKey(root, fi)!]
    // connected belt (faces linked through shared edges)
    const byEdge = new Map<string, number[]>()
    pd.faces.forEach((g, i) => { if (!inSet(i)) return; faceEdgeKeys(root, i).forEach(e => { const l = byEdge.get(e); if (l) l.push(i); else byEdge.set(e, [i]) }) })
    const seen = new Set<number>([fi]), st = [fi]
    while (st.length) { const i = st.pop()!; faceEdgeKeys(root, i).forEach(e => (byEdge.get(e) || []).forEach(j => { if (!seen.has(j)) { seen.add(j); st.push(j) } })) }
    return Array.from(seen).map(i => faceKey(root, i)!)
  }

  // edge / vertex: ring of edges in one lattice plane
  let bEdge: [number, number] = ne, ax = bAx
  if (mode === 'vertex') {
    let bv = q[0], bd = Infinity
    q.forEach(vi => { const d = pd.verts[vi].distanceTo(p); if (d < bd) { bd = d; bv = vi } })
    if (prevId) {
      const A = parseK(prevId), B = parseK(pd.keys[bv]), diff = [0, 1, 2].filter(j => A[j] !== B[j])
      if (diff.length === 1) { ax = diff[0]; const other = q.find(vi => vi !== bv && axisOf(pd.keys[bv], pd.keys[vi]) === ax); if (other != null) bEdge = [bv, other] }
    }
    if (bEdge === ne && !ne.includes(bv)) { const e2 = q.map((vi, i) => [vi, q[(i + 1) % q.length]] as [number, number]).find(e => e.includes(bv)); if (e2) { bEdge = e2; ax = axisOf(pd.keys[e2[0]], pd.keys[e2[1]]) } }
  } else if (prevId) {
    const [pa, pb] = prevId.split('~'), A0 = parseK(pa), A1 = parseK(pb), B0 = parseK(pd.keys[bEdge[0]])
    const cand = [0, 1, 2].filter(a => a !== ax && A0[a] === A1[a] && A0[a] === B0[a])
    if (cand.length === 1) { /* previous edge lies in exactly one candidate plane: that fixes the ring */ }
    var preferred = cand.length === 1 ? cand[0] : -1
  }
  let a = 3 - ax - n
  if (a === ax || a < 0 || a > 2) a = [0, 1, 2].find(x => x !== ax)!
  if (typeof preferred === 'number' && preferred >= 0) a = preferred
  const pc = parseK(pd.keys[bEdge[0]])[a]
  // surface edges on the plane a = pc that belong to the ring of faces around it (not the faces lying IN the plane)
  const edges = new Map<string, [number, number]>()
  pd.faces.forEach((g, gi) => { const gm = pd.meta[gi]; if (!gm || dirAxis(gm.d) === a || (gm.c[a] !== pc && gm.c[a] !== pc - 1)) return; const gq = quad(g); gq.forEach((vi, i) => { const wi = gq[(i + 1) % gq.length]; if (parseK(pd.keys[vi])[a] === pc && parseK(pd.keys[wi])[a] === pc) edges.set(edgeKey(pd.keys[vi], pd.keys[wi]), [vi, wi]) }) })
  const startK = edgeKey(pd.keys[bEdge[0]], pd.keys[bEdge[1]])
  if (!edges.has(startK)) return mode === 'vertex' ? [pd.keys[bEdge[0]]] : [startK]
  const byV = new Map<number, string[]>()
  edges.forEach(([u, v], k) => { [u, v].forEach(x => { const l = byV.get(x); if (l) l.push(k); else byV.set(x, [k]) }) })
  const seen = new Set<string>([startK]), st = [startK]
  while (st.length) { const k = st.pop()!, [u, v] = edges.get(k)!; [u, v].forEach(x => (byV.get(x) || []).forEach(k2 => { if (!seen.has(k2)) { seen.add(k2); st.push(k2) } })) }
  if (mode === 'edge') return Array.from(seen)
  const vs = new Set<string>()
  seen.forEach(k => k.split('~').forEach(x => vs.add(x)))
  return Array.from(vs)
}

// ---------- loop cut ----------

const dirAxis = (d: number) => (d < 2 ? 2 : d < 4 ? 1 : 0)

/** The loop that a cut across the edge of face fi nearest to p would make: axis of that edge + block layer. */
export function loopCutAt(root: any, fi: number, p: THREE.Vector3): { axis: number; k: number } | null {
  const pd: PolyData = root.userData.polyData, f = pd.faces[fi]
  if (!f) return null
  const q = quad(f)
  let best = Infinity, res: { axis: number; k: number } | null = null
  q.forEach((vi, i) => {
    const wi = q[(i + 1) % q.length], d = dSeg(p, pd.verts[vi], pd.verts[wi])
    if (d >= best) return
    const ka = parseK(pd.keys[vi]), kb = parseK(pd.keys[wi]), axis = ka.findIndex((v, j) => v !== kb[j])
    if (axis < 0) return
    best = d; res = { axis, k: Math.min(ka[axis], kb[axis]) }
  })
  return res
}

/** Preview polyline segments (flat xyz pairs, local space) of the loop: across every outer face of the layer. */
export function loopCutLine(root: any, axis: number, k: number): number[] {
  const pd: PolyData = root.userData.polyData, out: number[] = []
  pd.faces.forEach((f, fi) => {
    const m = pd.meta[fi]
    if (!m || m.c[axis] !== k || dirAxis(m.d) === axis) return
    const q = quad(f), mids: THREE.Vector3[] = []
    q.forEach((vi, i) => {
      const wi = q[(i + 1) % q.length], ka = parseK(pd.keys[vi]), kb = parseK(pd.keys[wi])
      if (ka[axis] !== kb[axis]) mids.push(pd.verts[vi].clone().add(pd.verts[wi]).multiplyScalar(0.5))
    })
    if (mids.length === 2) out.push(mids[0].x, mids[0].y, mids[0].z, mids[1].x, mids[1].y, mids[1].z)
  })
  return out
}

/**
 * Insert a new block layer in the middle of layer k along `axis`. The shape is preserved exactly:
 * everything above moves up one lattice step and its corner offsets absorb the shift, the new
 * mid-plane corners sit halfway between the layer's old planes. Paint follows its faces; brush paint
 * on the side faces of the split layer is dropped; the new half takes the selected material (the faces no longer exist as they were).
 */
export function loopCut(root: any, axis: number, k: number): boolean {
  const u = root.userData
  const slab: number[][] = []
  u.cells.forEach((c: number[]) => { if (c[axis] === k) slab.push(c) })
  if (!slab.length) return false
  const posOf = (x: number, y: number, z: number) => {
    const o = u.off.get(ck(x, y, z)) || [0, 0, 0]
    return [x - 0.5 + o[0], y - 0.5 + o[1], z - 0.5 + o[2]]
  }
  const shifted = (c: number[], by: number) => { const q = c.slice(); q[axis] += by; return q }
  const cells = new Map<string, number[]>()
  u.cells.forEach((c: number[]) => { const q = c[axis] > k ? shifted(c, 1) : c.slice(); cells.set(ck(q[0], q[1], q[2]), q) })
  slab.forEach(c => { const q = shifted(c, 1); cells.set(ck(q[0], q[1], q[2]), q) })

  const off = new Map<string, number[]>()
  const put = (x: number, y: number, z: number, pos: number[]) => {
    const o = [pos[0] - (x - 0.5), pos[1] - (y - 0.5), pos[2] - (z - 0.5)]
    if (Math.abs(o[0]) + Math.abs(o[1]) + Math.abs(o[2]) > 1e-6) off.set(ck(x, y, z), o)
  }
  const corners = new Set<string>()
  u.cells.forEach((c: number[]) => CORNER.forEach(cc => corners.add(ck(c[0] + cc[0], c[1] + cc[1], c[2] + cc[2]))))
  corners.forEach(key => {
    const q = parseK(key), pos = posOf(q[0], q[1], q[2])
    if (q[axis] >= k + 1) q[axis] += 1
    put(q[0], q[1], q[2], pos)
  })
  slab.forEach(c => CORNER.forEach(cc => {
    if (cc[axis] !== 0) return
    const lo = [c[0] + cc[0], c[1] + cc[1], c[2] + cc[2]], hi = lo.slice(); hi[axis] += 1
    const a = posOf(lo[0], lo[1], lo[2]), b = posOf(hi[0], hi[1], hi[2])
    const mid = lo.slice(); mid[axis] = k + 1
    put(mid[0], mid[1], mid[2], [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2])
  }))

  const paint = new Map<string, string>()
  u.paint.forEach((name: string, key: string) => {
    const [cs, d] = key.split('#'), c = parseK(cs)
    if (c[axis] > k) { c[axis] += 1; paint.set(ck(c[0], c[1], c[2]) + '#' + d, name) }
    else paint.set(key, name)
  })
  // the whole cut layer (both halves) is filled with the SELECTED material; its old brush paint is removed, nothing is carried over
  const defMat = store.poly.mat || null
  slab.forEach(c => {
    const q = shifted(c, 1)
    for (const cc of [c, q]) {
      const base = ck(cc[0], cc[1], cc[2])
      for (let d = 0; d < 6; d++) {
        const nm = defMat ?? u.paint.get(ck(c[0], c[1], c[2]) + '#' + d)
        if (nm) paint.set(base + '#' + d, nm)
      }
    }
  })
  const tiles = new Map<string, PTile>()
  u.tiles.forEach((t: PTile, key: string) => {
    const [cs, ds] = key.split('#'), c = parseK(cs)
    if (c[axis] > k) { c[axis] += 1; tiles.set(ck(c[0], c[1], c[2]) + '#' + ds, t) }
    else if (c[axis] < k) tiles.set(key, t)
  })

  u.cells = cells; u.off = off; u.paint = paint; u.tiles = tiles
  u.paintVer = (u.paintVer || 0) + 1
  u.polyVKeys = []; u.polyEKeys = []; u.polyCut = null
  setFaceSel(root, [])
  regen(root)
  return true
}

// ---------- highlight ----------

const C_SEL = [1, 0.42, 0], C_AIM = [1, 0.88, 0.3]

function mkHl(): any {
  const g = new THREE.Group()
  const add = (o: any, ro: number, name: string) => { o.name = name; o.raycast = () => {}; o.userData.skipTri = true; o.frustumCulled = false; o.renderOrder = ro; g.add(o); return o }
  const E = () => new THREE.BufferGeometry()
  add(new THREE.LineSegments(E(), new THREE.LineBasicMaterial({ color: 0x7f8c99, transparent: true, opacity: 0.6, toneMapped: false })), 996, 'cage')
  add(new THREE.Mesh(E(), new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.32, depthTest: false, depthWrite: false, side: THREE.DoubleSide, toneMapped: false })), 997, 'fill')
  add(new THREE.LineSegments(E(), new THREE.LineBasicMaterial({ vertexColors: true, depthTest: false, toneMapped: false })), 998, 'sel')
  add(new THREE.Points(E(), new THREE.PointsMaterial({ size: 4, sizeAttenuation: false, color: 0x9aa7b4, toneMapped: false })), 996, 'pall')
  add(new THREE.Points(E(), new THREE.PointsMaterial({ size: 8, sizeAttenuation: false, vertexColors: true, depthTest: false, toneMapped: false })), 999, 'psel')
  add(new THREE.LineSegments(E(), new THREE.LineBasicMaterial({ color: 0x35e0ff, depthTest: false, toneMapped: false })), 999, 'cut')
  return g
}
function setGeo(o: any, pos: number[], col?: number[], idx?: number[]) {
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  if (col) g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3))
  if (idx) g.setIndex(idx)
  o.geometry.dispose(); o.geometry = g; o.visible = pos.length > 0
}

/**
 * Selection overlay. Every highlighted face is drawn as ONE quad from its 4 corners (outline + soft
 * fill), never as the tessellated wireframe. Component modes also show the quad cage; vertex mode its
 * points. Orange = selected, yellow = under the cursor, cyan = loop-cut preview.
 */
export function updateHighlight(root: any) {
  const u = root.userData, pd: PolyData = u.polyData
  const mode: PolyMode = store.poly.mode
  let hl = u.polyHighlight
  if (!hl) { hl = mkHl(); u.polyHighlight = hl; root.children[0].add(hl) }
  const part = (n: string) => hl.getObjectByName(n)
  const P = pd.verts, comp = mode !== 'object'
  const push = (arr: number[], v: THREE.Vector3) => arr.push(v.x, v.y, v.z)
  const nV = P.length

  // cage
  const cage: number[] = []
  if (comp) {
    const seen = new Set<number>()
    pd.faces.forEach(f => { const q = quad(f); for (let i = 0; i < q.length; i++) { const a = q[i], b = q[(i + 1) % q.length], k = a < b ? a * nV + b : b * nV + a; if (seen.has(k)) continue; seen.add(k); push(cage, P[a]); push(cage, P[b]) } })
  }
  setGeo(part('cage'), cage)

  // faces (object + face mode)
  const fpos: number[] = [], fcol: number[] = [], fidx: number[] = [], lpos: number[] = [], lcol: number[] = []
  const line = (a: THREE.Vector3, b: THREE.Vector3, c: number[]) => { push(lpos, a); push(lpos, b); lcol.push(...c, ...c) }
  if (mode === 'object' || mode === 'face') {
    const sel = getFaceSel(root), list = sel.map(i => [i, C_SEL] as [number, number[]])
    const aim = u.polyAim
    if (aim != null && aim < pd.faces.length && !sel.includes(aim)) list.push([aim, C_AIM])
    list.forEach(([fi, c]) => {
      const q = quad(pd.faces[fi]), base = fpos.length / 3
      q.forEach(vi => { push(fpos, P[vi]); fcol.push(...c) })
      fidx.push(base, base + 1, base + 2); if (q.length > 3) fidx.push(base, base + 2, base + 3)
      q.forEach((vi, i) => line(P[vi], P[q[(i + 1) % q.length]], c))
    })
  }
  setGeo(part('fill'), fpos, fcol, fidx)

  // edges
  if (mode === 'edge') {
    const m = kmap(pd), sel = getCompKeys(root, 'edge')
    sel.forEach(k => { const [a, b] = k.split('~'); line(P[m.get(a)!], P[m.get(b)!], C_SEL) })
    const ae = u.polyAimE as [number, number] | null
    if (ae && u.polyAimFor === pd.keys && !sel.includes(edgeKey(pd.keys[ae[0]], pd.keys[ae[1]]))) line(P[ae[0]], P[ae[1]], C_AIM)
  }
  setGeo(part('sel'), lpos, lcol)

  // vertices
  const all: number[] = [], pp: number[] = [], pc: number[] = []
  if (mode === 'vertex') {
    P.forEach(v => push(all, v))
    const m = kmap(pd), sel = getCompKeys(root, 'vertex')
    sel.forEach(k => { push(pp, P[m.get(k)!]); pc.push(...C_SEL) })
    const av = u.polyAimV as number | null
    if (av != null && u.polyAimFor === pd.keys && !sel.includes(pd.keys[av])) { push(pp, P[av]); pc.push(...C_AIM) }
  }
  setGeo(part('pall'), all)
  setGeo(part('psel'), pp, pc)

  // loop-cut preview
  setGeo(part('cut'), store.poly.loopCut && u.polyCut ? u.polyCut : [])
  hl.userData.want = true
  hl.visible = true
}

// ---------- paint ----------

/** Base material of one face key (null = erase the base material). Used by "Apply material to selected faces". */
export function setFacePaint(root: any, key: string, name: string | null): boolean {
  const u = root.userData
  if (name == null) return u.paint.delete(key)
  if (u.paint.get(key) === name) return false
  u.paint.set(key, name)
  return true
}

/**
 * Screen-space paint layer.
 *
 * Every block face owns a 64x64 tile (PT) of paint: coverage (0..255) + a material id (palette index + 1).
 * Tiles are created lazily, only for faces a stroke actually touched. They are copy-on-write: a tile that
 * was handed out by serializePoly() (undo history) is frozen and gets cloned before the next stroke edits it.
 * The tiles are packed into one atlas (a coverage texture + a material-id texture) that the shader samples
 * through the per-vertex aPUV attribute and blends over the base material.
 */
const PT = 64, PPAD = 2, PS = PT - 2 * PPAD
/** One face's paint: up to 4 materials (palette ids in `ids`, 0 = free slot) with a weight (0..255) per texel and slot, RGBA-interleaved. The weights sum to <= 255; the rest shows the face's base material. */
export interface PTile { w: Uint8Array; ids: Uint8Array }
const newTile = (): PTile => ({ w: new Uint8Array(PT * PT * 4), ids: new Uint8Array(4) })
const frozenTiles = new WeakSet<object>()

interface PaintLayer {
  keys: string[]; T: number; pad: number; cols: number; AW: number; AH: number
  w: Uint8Array
  wTex: THREE.DataTexture
  ver: number; lib: number
}

function atlasLayout(n: number) {
  for (const T of [64, 32, 16]) {
    const cols = Math.max(1, Math.min(n, Math.floor(4096 / T))), rows = Math.max(1, Math.ceil(n / cols))
    if (rows * T <= 4096 || T === 16) return { T, pad: T >= 64 ? 2 : 1, cols, AW: cols * T, AH: rows * T }
  }
  return { T: 16, pad: 1, cols: 1, AW: 16, AH: 16 }
}

function makeAtlasTex(data: Uint8Array, w: number, h: number): THREE.DataTexture {
  const t = new THREE.DataTexture(data as any, w, h, THREE.RGBAFormat, THREE.UnsignedByteType)
  t.magFilter = THREE.LinearFilter
  t.minFilter = THREE.LinearMipmapLinearFilter
  t.generateMipmaps = true
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping
  t.unpackAlignment = 1
  t.needsUpdate = true
  return t
}

/** Palette id (1-based) → material-library layer + 1 (0 = none / material gone). */
function libMap(u: any): number[] {
  return [0].concat((u.palette as string[]).map(n => { const i = matLib.index(n); return i >= 0 ? i + 1 : 0 }))
}

function blitTile(L: PaintLayer, fi: number, tile: PTile | undefined) {
  const { T, pad, cols, AW } = L, S = T - 2 * pad, x0 = (fi % cols) * T, y0 = Math.floor(fi / cols) * T
  for (let py = 0; py < T; py++) {
    const ty = Math.max(0, Math.min(PT - 1, Math.round(((py - pad + 0.5) / S) * PS + PPAD - 0.5)))
    for (let px = 0; px < T; px++) {
      const di = ((y0 + py) * AW + x0 + px) * 4
      if (!tile) { L.w[di] = L.w[di + 1] = L.w[di + 2] = L.w[di + 3] = 0; continue }
      const tx = Math.max(0, Math.min(PT - 1, Math.round(((px - pad + 0.5) / S) * PS + PPAD - 0.5)))
      const ti = (ty * PT + tx) * 4
      L.w[di] = tile.w[ti]; L.w[di + 1] = tile.w[ti + 1]; L.w[di + 2] = tile.w[ti + 2]; L.w[di + 3] = tile.w[ti + 3]
    }
  }
}

/** Make the atlas (layout + textures + contents) match the current topology and tiles. */
function syncPaint(root: any): PaintLayer {
  const u = root.userData, pd: PolyData = u.polyData
  const keys = pd.meta.map(m => ck(m.c[0], m.c[1], m.c[2]) + '#' + m.d)
  const lay = atlasLayout(keys.length)
  let L: PaintLayer | undefined = u.pl
  const sameDims = !!L && L.AW === lay.AW && L.AH === lay.AH
  const sameKeys = !!L && L.keys.length === keys.length && L.keys.every((k, i) => k === keys[i])
  if (L && sameDims && sameKeys && L.T === lay.T && L.ver === u.paintVer && L.lib === matLib.version) return L
  if (!L || !sameDims) {
    if (L) L.wTex.dispose()
    const w = new Uint8Array(lay.AW * lay.AH * 4)
    L = { keys, ...lay, w, wTex: makeAtlasTex(w, lay.AW, lay.AH), ver: -1, lib: -1 }
  }
  L.keys = keys; L.T = lay.T; L.pad = lay.pad; L.cols = lay.cols
  for (let fi = 0; fi < keys.length; fi++) blitTile(L, fi, u.tiles.get(keys[fi]))
  L.ver = u.paintVer; L.lib = matLib.version
  L.wTex.needsUpdate = true
  u.pl = L
  bindPaint(root)
  return L
}

function bindPaint(root: any) {
  const L: PaintLayer | undefined = root.userData.pl
  const sh: any = root.children[0].children[0].material.userData.shader
  if (!L || !sh) return
  sh.uniforms.uPaintW.value = L.wTex
}

function paletteId(u: any, name: string): number {
  let i = (u.palette as string[]).indexOf(name)
  if (i < 0) { if (u.palette.length >= 255) return 255; u.palette.push(name); i = u.palette.length - 1 }
  return i + 1
}

/** Remove every screen-painted pixel from the object. */
export function clearPaint(root: any): boolean {
  const u = root.userData
  if (!u.tiles.size) return false
  u.tiles.clear(); u.paintVer++
  return true
}

/**
 * One brush dab.
 *   (sx, sy)  dab centre in canvas CSS pixels, `size` its width in pixels
 *   mask      brush tip = this mask image (white = paint) stamped ONCE at `size`; null = soft round tip
 *   erase     removes paint instead of adding it
 * Every visible, camera-facing block face is projected to the screen; each of its paint texels whose
 * screen position falls inside the dab receives the tip value. Hidden faces (blocked by other blocks) are
 * skipped, so paint never leaks through the model. Returns true if any paint changed.
 */
export function paintStamp(root: any, cam: THREE.Camera, vw: number, vh: number, sx: number, sy: number, size: number,
  erase: boolean, matName: string | null, maskName: string | null): boolean {
  const u = root.userData, pd: PolyData = u.polyData
  const L: PaintLayer | undefined = u.pl
  if (!L || (!erase && !matName) || size < 1) return false
  const mesh: THREE.Mesh = root.children[0].children[0]
  root.updateMatrixWorld(true); cam.updateMatrixWorld(true)
  const VP = new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse).multiply(mesh.matrixWorld).elements
  const camL = mesh.worldToLocal(cam.getWorldPosition(new THREE.Vector3()))
  const pid = erase ? 0 : paletteId(u, matName!)
  const mi = maskName ? matLib.maskIndex(maskName) : -1
  const mbuf = mi >= 0 ? matLib.cpuM[mi] : null
  const half = size / 2
  // occluder triangles = the REAL (distorted) faces, so squashed / flared blocks are handled correctly
  const nF = pd.faces.length, TR = new Float64Array(nF * 2 * 9), TF = new Int32Array(nF * 2)
  for (let fi = 0; fi < nF; fi++) {
    const f = pd.faces[fi]
    if (f.length !== 4) { TF[fi * 2] = TF[fi * 2 + 1] = -1; continue }
    const a = pd.verts[f[0]], b = pd.verts[f[1]], c = pd.verts[f[2]], d = pd.verts[f[3]]
    ;[[a, b, c], [a, c, d]].forEach(([p0, p1, p2], q) => {
      const o = (fi * 2 + q) * 9
      TR[o] = p0.x; TR[o + 1] = p0.y; TR[o + 2] = p0.z
      TR[o + 3] = p1.x - p0.x; TR[o + 4] = p1.y - p0.y; TR[o + 5] = p1.z - p0.z
      TR[o + 6] = p2.x - p0.x; TR[o + 7] = p2.y - p0.y; TR[o + 8] = p2.z - p0.z
      TF[fi * 2 + q] = fi
    })
  }
  /** Is anything but face `self` between the camera and point (px,py,pz)? (Moller-Trumbore, two-sided) */
  const blocked = (self: number, px: number, py: number, pz: number): boolean => {
    const dx = px - camL.x, dy = py - camL.y, dz = pz - camL.z
    for (let t = 0; t < nF * 2; t++) {
      const fo = TF[t]
      if (fo < 0 || fo === self) continue
      const o = t * 9
      const e1x = TR[o + 3], e1y = TR[o + 4], e1z = TR[o + 5], e2x = TR[o + 6], e2y = TR[o + 7], e2z = TR[o + 8]
      const hx = dy * e2z - dz * e2y, hy = dz * e2x - dx * e2z, hz = dx * e2y - dy * e2x
      const det = e1x * hx + e1y * hy + e1z * hz
      if (det > -1e-12 && det < 1e-12) continue
      const inv = 1 / det
      const sx0 = camL.x - TR[o], sy0 = camL.y - TR[o + 1], sz0 = camL.z - TR[o + 2]
      const uu = (sx0 * hx + sy0 * hy + sz0 * hz) * inv
      if (uu < 0 || uu > 1) continue
      const qx = sy0 * e1z - sz0 * e1y, qy = sz0 * e1x - sx0 * e1z, qz = sx0 * e1y - sy0 * e1x
      const vv = (dx * qx + dy * qy + dz * qz) * inv
      if (vv < 0 || uu + vv > 1) continue
      const tt = (e2x * qx + e2y * qy + e2z * qz) * inv // 1 = the point itself
      if (tt > 0 && tt < 0.985) return true
    }
    return false
  }

  // clip-space (x, y, w) of the 4 corners of each candidate face, then bilinear in homogeneous space (exact)
  const cl = new Float64Array(12)
  const lm = libMap(u)
  const touched: number[] = []
  /** Slot of `pid` in the tile (allocating one; if all 4 are taken the least-used slot is evicted). */
  const slotFor = (t: PTile): number => {
    for (let k = 0; k < 4; k++) if (t.ids[k] === pid) return k
    for (let k = 0; k < 4; k++) if (!t.ids[k]) { t.ids[k] = pid; return k }
    const sum = [0, 0, 0, 0]
    for (let i = 0; i < PT * PT; i++) for (let k = 0; k < 4; k++) sum[k] += t.w[i * 4 + k]
    let e = 0
    for (let k = 1; k < 4; k++) if (sum[k] < sum[e]) e = k
    for (let i = 0; i < PT * PT; i++) t.w[i * 4 + e] = 0
    t.ids[e] = pid
    return e
  }
  let changed = false
  const A = new THREE.Vector3(), N = new THREE.Vector3()

  for (let fi = 0; fi < pd.faces.length; fi++) {
    const f = pd.faces[fi]
    if (f.length !== 4) continue
    const key = L.keys[fi]
    N.copy(faceNormal(pd, f))
    A.copy(faceCentroid(pd, f))
    if (N.dot(new THREE.Vector3().subVectors(camL, A)) <= 0) continue // back-facing
    let behind = false, mnx = Infinity, mxx = -Infinity, mny = Infinity, mxy = -Infinity
    for (let k = 0; k < 4; k++) {
      const v = pd.verts[f[k]]
      const X = VP[0] * v.x + VP[4] * v.y + VP[8] * v.z + VP[12]
      const Y = VP[1] * v.x + VP[5] * v.y + VP[9] * v.z + VP[13]
      const W = VP[3] * v.x + VP[7] * v.y + VP[11] * v.z + VP[15]
      cl[k * 3] = X; cl[k * 3 + 1] = Y; cl[k * 3 + 2] = W
      if (W <= 1e-4) { behind = true; continue }
      const px = (X / W * 0.5 + 0.5) * vw, py = (1 - (Y / W * 0.5 + 0.5)) * vh
      mnx = Math.min(mnx, px); mxx = Math.max(mxx, px); mny = Math.min(mny, py); mxy = Math.max(mxy, py)
    }
    if (!behind && (mxx < sx - half || mnx > sx + half || mxy < sy - half || mny > sy + half)) continue

    // visibility of a 4x4 grid of the face, lazily (ray from the camera against the real geometry)
    const vis: number[] = new Array(16).fill(-1)
    const visible = (gu: number, gv: number): boolean => {
      const gi = gv * 4 + gu
      if (vis[gi] >= 0) return vis[gi] === 1
      const P = quadPoint(pd, f, (gu + 0.5) / 4, (gv + 0.5) / 4)
      vis[gi] = blocked(fi, P.x, P.y, P.z) ? 0 : 1
      return vis[gi] === 1
    }

    let tile: PTile | undefined = u.tiles.get(key)
    const edit = (): PTile => {
      if (!tile) { tile = newTile(); u.tiles.set(key, tile) }
      else if (frozenTiles.has(tile)) { tile = { w: tile.w.slice(), ids: tile.ids.slice() }; u.tiles.set(key, tile) }
      return tile
    }
    let faceChanged = false
    for (let py = 0; py < PT; py++) {
      const fv = (py - PPAD + 0.5) / PS
      for (let px = 0; px < PT; px++) {
        const fu = (px - PPAD + 0.5) / PS
        const w0 = (1 - fu) * (1 - fv), w1 = fu * (1 - fv), w2 = fu * fv, w3 = (1 - fu) * fv
        const W = cl[2] * w0 + cl[5] * w1 + cl[8] * w2 + cl[11] * w3
        if (W <= 1e-4) continue
        const X = cl[0] * w0 + cl[3] * w1 + cl[6] * w2 + cl[9] * w3
        const Y = cl[1] * w0 + cl[4] * w1 + cl[7] * w2 + cl[10] * w3
        const dx = (X / W * 0.5 + 0.5) * vw - sx, dy = (1 - (Y / W * 0.5 + 0.5)) * vh - sy
        if (dx < -half || dx > half || dy < -half || dy > half) continue
        let k: number
        if (mbuf) {
          const tu = 0.5 + dx / size, tv = 0.5 - dy / size // mask rows run bottom → top
          k = mbuf[Math.min(RES - 1, Math.floor(tv * RES)) * RES + Math.min(RES - 1, Math.floor(tu * RES))]
        } else {
          const r = Math.hypot(dx, dy) / half
          k = r >= 1 ? 0 : Math.round(255 * Math.min(1, (1 - r) / 0.3))
        }
        if (k <= 0) continue
        const cu = Math.min(3, Math.floor(Math.max(0, Math.min(0.999, fu)) * 4)), cv = Math.min(3, Math.floor(Math.max(0, Math.min(0.999, fv)) * 4))
        if (!visible(cu, cv)) continue
        const o4 = (py * PT + px) * 4
        if (erase) {
          if (!tile) continue
          let any = false
          for (let c = 0; c < 4; c++) if (tile.w[o4 + c]) any = true
          if (!any) continue
          const t = edit(), f = 1 - k / 255
          for (let c = 0; c < 4; c++) { const nv = Math.round(t.w[o4 + c] * f); t.w[o4 + c] = nv < 4 ? 0 : nv }
          faceChanged = true
        } else {
          let slot = -1
          if (tile) for (let c = 0; c < 4; c++) if (tile.ids[c] === pid) slot = c
          const cur = slot >= 0 ? tile!.w[o4 + slot] : 0
          if (k <= cur) continue
          const t = edit()
          if (slot < 0) slot = slotFor(t)
          const c0 = t.w[o4 + slot]
          // the target slot rises to k; every other slot is scaled down so the weights keep summing to <= 1
          const sc = c0 >= 255 ? 0 : (255 - k) / (255 - c0)
          for (let c = 0; c < 4; c++) if (c !== slot) { const nv = Math.round(t.w[o4 + c] * sc); t.w[o4 + c] = nv < 4 ? 0 : nv }
          t.w[o4 + slot] = k
          faceChanged = true
        }
      }
    }
    if (faceChanged && erase && tile) { // free slots that no longer carry any weight
      for (let c = 0; c < 4; c++) if (tile.ids[c]) { let any = false; for (let i = 0; i < PT * PT && !any; i++) if (tile.w[i * 4 + c]) any = true; if (!any) tile.ids[c] = 0 }
    }
    if (faceChanged) { touched.push(fi); changed = true }
  }
  if (!changed) return false
  u.paintVer++
  touched.forEach(fi => { blitTile(L, fi, u.tiles.get(L.keys[fi])); writeFaceIds(root, mesh.geometry, fi, u.tiles.get(L.keys[fi]), lm) })
  L.ver = u.paintVer; L.lib = matLib.version
  L.wTex.needsUpdate = true
  return true
}

const LOD_TRI_BUDGET = 1_500_000
const lodFor = (dist: number) => dist < 1 ? 8 : dist < 2 ? 4 : dist < 4 ? 2 : 1
const _box = new THREE.Box3()

/**
 * View-dependent density: the whole object is re-tessellated at 1x / 2x / 4x / 8x of the slider value as the
 * camera gets closer (distance to the object's bounds), with hysteresis and a triangle budget. One level for the
 * whole object keeps every shared edge identical, so displacement never cracks. Returns true if it rebuilt.
 */
export function autoLod(root: any, cam: THREE.Camera, force = false): boolean {
  const u = root.userData
  if (!u.poly || u.baked || !root.visible) return false
  const now = performance.now()
  if (!force && now - (u.lodT || 0) < 300) return false
  u.lodT = now
  const mesh: THREE.Mesh = root.children[0].children[0]
  _box.setFromObject(mesh)
  const dist = _box.distanceToPoint(cam.getWorldPosition(new THREE.Vector3()))
  const cur: number = u.lod || 1
  let next = cur
  // go finer only once clearly inside the next band, coarser only once clearly outside it (bands must not overlap)
  if (force) next = lodFor(dist)
  else if (lodFor(dist * 1.15) > cur) next = lodFor(dist * 1.15)
  else if (lodFor(dist * 0.85) < cur) next = lodFor(dist * 0.85)
  // the triangle budget is re-checked every time (also when the level itself did not change), so the density
  // slider, edits and the camera all feed the same decision
  while (next > 1 && estimateTris(root, next) > LOD_TRI_BUDGET) next /= 2
  if (next === cur) return false
  u.lod = next
  rebuild(root)
  updateHighlight(root)
  return true
}

/** Library was (re)loaded: refresh geometry attributes + shader inputs of one poly. */
export function refreshLib(root: any) {
  const mat: any = root.children[0].children[0].material
  const sh = mat.userData.shader
  if (sh) bindLib(sh)
  rebuild(root)
  bindPaint(root)
}

function bindLib(shader: any) {
  shader.uniforms.uAlbedoArr.value = matLib.albedo
  shader.uniforms.uHeightArr.value = matLib.height
  shader.uniforms.uRoughArr.value = matLib.rough
  shader.uniforms.uNormArr.value = matLib.normal
}

// ---------- editing operations ----------

export type CollapseDir = 'center' | 'top' | 'bottom' | 'left' | 'right'

function setPos(root: any, vi: number, pos: THREE.Vector3) {
  root.userData.polyData.verts[vi].copy(pos)
  storeOffsets(root, [vi])
}

/**
 * LMB: add one block on the face (the block next to it).
 * Ctrl+LMB: remove the block that owns the face. Returns false if refused.
 * Always a closed shell: the surface is regenerated from the block grid.
 */
export function pushFace(root: any, faceIdx: number, step = EXTRUDE_STEP, defMat: string | null = null): boolean {
  const u = root.userData, pd: PolyData = u.polyData
  const m = pd.meta[faceIdx]
  if (!m) return false
  const n = DIRS[m.d]
  const srcKey = ck(m.c[0], m.c[1], m.c[2]) + '#' + m.d
  const baseMat: string | null = defMat ?? u.paint.get(srcKey) ?? null // new geometry is fully painted with the SELECTED material (no mask); the source face's only if none is selected
  if (step > 0) {
    const nc = [m.c[0] + n[0], m.c[1] + n[1], m.c[2] + n[2]]
    if (u.cells.has(ck(nc[0], nc[1], nc[2]))) return false
    // the new block is the SAME SIZE as the face it grows from: its far corners inherit the distortion of the near corners
    const have = new Set<string>(pd.keys)
    FACE[m.d].forEach(ci => {
      const x = m.c[0] + CORNER[ci][0], y = m.c[1] + CORNER[ci][1], z = m.c[2] + CORNER[ci][2]
      const o = u.off.get(ck(x, y, z)), fk = ck(x + n[0], y + n[1], z + n[2])
      if (o && !have.has(fk) && !u.off.has(fk)) u.off.set(fk, o.slice())
    })
    u.cells.set(ck(nc[0], nc[1], nc[2]), nc)
    if (baseMat) for (let d = 0; d < 6; d++) { const k = ck(nc[0], nc[1], nc[2]) + '#' + d; u.paint.set(k, baseMat); u.tiles.delete(k) }
    regen(root)
    setFaceSel(root, faceAt(root, nc, m.d) == null ? [] : [faceAt(root, nc, m.d)!])
    return true
  }
  if (u.cells.size <= 1) return false // never delete the last block
  u.cells.delete(ck(m.c[0], m.c[1], m.c[2]))
  if (baseMat) for (let d = 0; d < 6; d++) { // faces the carve exposes get the carved face's material
    const q = DIRS[d], nb = [m.c[0] + q[0], m.c[1] + q[1], m.c[2] + q[2]]
    const k = ck(nb[0], nb[1], nb[2]) + '#' + (d ^ 1)
    if (u.cells.has(ck(nb[0], nb[1], nb[2])) && !u.paint.has(k)) u.paint.set(k, baseMat)
  }
  regen(root)
  { const nf = faceAt(root, [m.c[0] - n[0], m.c[1] - n[1], m.c[2] - n[2]], m.d); setFaceSel(root, nf == null ? [] : [nf]) } // the new floor
  return true
}

/**
 * Collapse the face (Tomb-Raider-style blocking) by moving its corners:
 *  - 'center': all four corners converge on one apex above the face
 *  - edge k (0..3, edge k = corner k → corner k+1): the opposite edge snaps onto it
 */
export function collapse(root: any, faceIdx: number, dir: 'center' | number, step = 0.5) {
  const pd: PolyData = root.userData.polyData
  const f = pd.faces[faceIdx]
  if (!f) return
  const o = f.slice(0, 4)
  const P = o.map(vi => pd.verts[vi].clone())
  if (dir === 'center') {
    const apex = faceCentroid(pd, f).addScaledVector(faceNormal(pd, f), step)
    o.forEach(vi => setPos(root, vi, apex))
  } else {
    setPos(root, o[(dir + 3) % 4], P[dir])
    setPos(root, o[(dir + 2) % 4], P[(dir + 1) % 4])
  }
}

/** Scale the face's corners around its centroid by factor k. */
export function scaleFace(root: any, faceIdx: number, k: number) {
  const pd: PolyData = root.userData.polyData
  const f = pd.faces[faceIdx]
  if (!f) return
  const c = faceCentroid(pd, f)
  Array.from(new Set(f)).forEach(vi => setPos(root, vi, pd.verts[vi].clone().sub(c).multiplyScalar(k).add(c)))
}

/** World-space step converted to local units for this root's scale. */
export function worldStep(root: any, step = EXTRUDE_STEP): number {
  const s = root.scale
  const avg = (Math.abs(s.x) + Math.abs(s.y) + Math.abs(s.z)) / 3 || 1
  return step / avg
}

const DISP_VERT_DECL = [
  'precision highp sampler2DArray;',
  'uniform sampler2DArray uHeightArr;',
  'uniform sampler2D uPaintW;',
  'uniform float uDispScale;',
  'uniform float uTile;',
  'uniform float uScaleAvg;',
  'uniform float uVtxStep;',
  'attribute float aMat;',
  'attribute vec2 aPUV;',
  'attribute vec4 aPIds;',
  'attribute float aEdge;',
  'attribute float aDMat;',
].join('\n')

/** Vertex displacement, shared by the visible material and the shadow depth materials. */
const DISP_VERT: string[] = [
        '  #ifdef HAS_LIB',
        '  vec4 pwV = texture2D(uPaintW, aPUV);',
        '  if (aEdge > 0.5) pwV = vec4(0.0);',
        '  float pSumV = pwV.r + pwV.g + pwV.b + pwV.a;',
        '  if (pSumV > 1.0) pwV /= pSumV;',
        '  if (aDMat > -0.5 || pSumV > 0.004) {',
        '    vec3 wP = (modelMatrix * vec4(position, 1.0)).xyz;',
        '    vec3 anN = abs(normal);',
        '    vec2 duv = (anN.x >= anN.y && anN.x >= anN.z ? wP.zy : (anN.y >= anN.z ? wP.xz : wP.xy)) * uTile;',
        '    float hLod = max(0.0, log2(uVtxStep * uTile * 1024.0 * 0.5));', // low-pass the height map to what one vertex spacing can represent (no aliasing noise)
        '    float hh = aDMat > -0.5 ? textureLod(uHeightArr, vec3(duv, floor(aDMat + 0.5)), hLod).r : 0.5;',
        '    if (pSumV > 0.004) {',
        '      float wsV = min(pSumV, 1.0); float hp = hh * (1.0 - wsV);',
        '      if (pwV.r > 0.002 && aPIds.x > -0.5) hp += pwV.r * textureLod(uHeightArr, vec3(duv, aPIds.x), hLod).r;',
        '      if (pwV.g > 0.002 && aPIds.y > -0.5) hp += pwV.g * textureLod(uHeightArr, vec3(duv, aPIds.y), hLod).r;',
        '      if (pwV.b > 0.002 && aPIds.z > -0.5) hp += pwV.b * textureLod(uHeightArr, vec3(duv, aPIds.z), hLod).r;',
        '      if (pwV.a > 0.002 && aPIds.w > -0.5) hp += pwV.a * textureLod(uHeightArr, vec3(duv, aPIds.w), hLod).r;',
        '      hh = hp;',
        '    }',
        '    transformed += normal * (hh - 0.5) * uDispScale / uScaleAvg;',
        '  }',
        '  #endif'
]

function shared(root: any) {
  const u = root.userData
  return u.shU || (u.shU = {
    uHeightArr: { value: null }, uPaintW: { value: null }, uTile: { value: 1 },
    uDispScale: { value: 0.03 }, uScaleAvg: { value: 1 }, uVtxStep: { value: 1 },
  })
}

/** Depth/distance materials so shadow maps displace exactly like the visible surface. */
function makeShadowMats(root: any) {
  const SU = shared(root)
  const patch = (shader: any) => {
    Object.assign(shader.uniforms, SU)
    shader.vertexShader = DISP_VERT_DECL + '\n' + shader.vertexShader
      .replace('#include <begin_vertex>', ['#include <begin_vertex>', ...DISP_VERT].join('\n'))
  }
  const d = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking })
  const c = new THREE.MeshDistanceMaterial()
  d.onBeforeCompile = c.onBeforeCompile = patch
  d.defines = {}; c.defines = {}
  root.userData.shadowMats = [d, c]
  const mesh = root.children[0].children[0]
  mesh.customDepthMaterial = d
  mesh.customDistanceMaterial = c
}

function syncShadowDefines(root: any, lib: boolean) {
  for (const m of (root.userData.shadowMats || [])) {
    const has = m.defines.HAS_LIB !== undefined
    if (lib && !has) { m.defines.HAS_LIB = ' '; m.needsUpdate = true }
    if (!lib && has) { delete m.defines.HAS_LIB; m.needsUpdate = true }
  }
}

/**
 * Triplanar poly material. Albedo, roughness and displacement come from the
 * shared material-library texture arrays; the layer is a per-vertex attribute
 * (aMat for colour/roughness, aDMat for displacement). All maps are sampled
 * from WORLD-space position with the same canonical per-axis projection
 * (x→(z,y), y→(x,z), z→(x,y)) × UV-tile, so texel density is world-uniform at
 * any object scale. Displacement runs along the smooth welded normals with
 * one owner material per position → continuous, no cracks at material borders.
 */
function polyShader(root: any, mat: any) {
  const NL = '\n'
  const TB = '    '
  const u = root.userData
  mat.onBeforeCompile = (shader: any) => {
    shader.uniforms.uAlbedoArr = { value: matLib.albedo }
    shader.uniforms.uRoughArr = { value: matLib.rough }
    shader.uniforms.uNormArr = { value: matLib.normal }
    shader.uniforms.uBump = { value: u.bump ?? 1 }
    const SU = shared(root)
    SU.uHeightArr.value = matLib.height
    SU.uPaintW.value = u.pl ? u.pl.wTex : null
    SU.uTile.value = u.uvTile || 1
    SU.uDispScale.value = u.dispScale ?? 0.03
    SU.uVtxStep.value = 1 / ((u.tess || 1) * (u.lod || 1))
    const sc = root.scale || new THREE.Vector3(1, 1, 1)
    SU.uScaleAvg.value = (Math.abs(sc.x) + Math.abs(sc.y) + Math.abs(sc.z)) / 3 || 1
    Object.assign(shader.uniforms, SU)
    shader.vertexShader = [
      'precision highp sampler2DArray;',
      'uniform sampler2DArray uHeightArr;',
      'uniform sampler2D uPaintW;',
      'uniform float uDispScale;',
      'uniform float uTile;',
      'uniform float uScaleAvg;',
      'uniform float uVtxStep;',
      'attribute float aMat;',
      'attribute vec2 aPUV;',
      'attribute vec4 aPIds;',
      'attribute vec3 aSN;',
      'attribute float aEdge;',
      'attribute float aDMat;',
      'varying vec4 vPIds;',
      'varying float vMat;',
      'varying vec2 vPUV;',
      'varying vec3 vWorldPos;',
    ].join(NL) + NL + shader.vertexShader
      .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = aSN;')
      .replace('#include <uv_vertex>', '#include <uv_vertex>' + NL + TB + 'vWorldPos = (modelMatrix * vec4(position, 1.0)).xyz;' + NL + TB + 'vMat = aMat;' + NL + TB + 'vPUV = aPUV;' + NL + TB + 'vPIds = aPIds;')
      .replace('#include <begin_vertex>', ['#include <begin_vertex>', ...DISP_VERT].join(NL))
    shader.fragmentShader = [
      'precision highp sampler2DArray;',
      'uniform sampler2DArray uAlbedoArr;',
      'uniform sampler2DArray uRoughArr;',
      'uniform sampler2DArray uNormArr;',
      'uniform sampler2D uPaintW;',
      'uniform sampler2DArray uHeightArr;',
      'uniform float uDispScale;',
      'uniform float uBump;',
      'uniform float uTile;',
      'varying vec4 vPIds;',
      'varying float vMat;',
      'varying vec2 vPUV;',
      'varying vec3 vWorldPos;',
      // tangent-space normal layer: xyz decoded to -1..1, a = 1 when the layer has a real normal map
      'vec4 polyNrm(float layer, vec2 uv) { vec4 s = texture(uNormArr, vec3(uv, layer)); return vec4(s.rgb * 2.0 - 1.0, s.a); }',
      // whiteout blend of a tangent normal into world normal wn for the dominant triplanar axis
      // (same projections as albedo: x->(z,y), y->(x,z), z->(x,y))
      'vec3 polyWorldNormal(vec3 tn, vec3 wn, vec3 an) {',
      '  if (an.x >= an.y && an.x >= an.z) { vec3 t = vec3(tn.xy + wn.zy, abs(tn.z) * wn.x); return vec3(t.z, t.y, t.x); }',
      '  if (an.y >= an.z) { vec3 t = vec3(tn.xy + wn.xz, abs(tn.z) * wn.y); return vec3(t.x, t.z, t.y); }',
      '  vec3 t = vec3(tn.xy + wn.xy, abs(tn.z) * wn.z); return t;',
      '}',
    ].join(NL) + NL + shader.fragmentShader
      .replace('#include <map_fragment>', ['{',
        '  vec3 base = vec3(0.604, 0.627, 0.651);',
        '  #ifdef HAS_LIB',
        '  vec4 pw = texture2D(uPaintW, vPUV);',
        '  float pSum = pw.r + pw.g + pw.b + pw.a;',
        '  if (pSum > 1.0) pw /= pSum;',
        '  if (vMat > -0.5 || pSum > 0.004) {',
        '    vec3 anN = abs(normalize(cross(dFdx(vWorldPos), dFdy(vWorldPos))));',
        '    vec2 duv = (anN.x >= anN.y && anN.x >= anN.z ? vWorldPos.zy : (anN.y >= anN.z ? vWorldPos.xz : vWorldPos.xy)) * uTile;',
        '    if (vMat > -0.5) base = pow(texture(uAlbedoArr, vec3(duv, floor(vMat + 0.5))).rgb, vec3(2.2));',
        '    if (pSum > 0.004) {',
        '      vec3 acc = base * (1.0 - min(pSum, 1.0));',
        '      if (pw.r > 0.002 && vPIds.x > -0.5) acc += pw.r * pow(texture(uAlbedoArr, vec3(duv, floor(vPIds.x + 0.5))).rgb, vec3(2.2));',
        '      if (pw.g > 0.002 && vPIds.y > -0.5) acc += pw.g * pow(texture(uAlbedoArr, vec3(duv, floor(vPIds.y + 0.5))).rgb, vec3(2.2));',
        '      if (pw.b > 0.002 && vPIds.z > -0.5) acc += pw.b * pow(texture(uAlbedoArr, vec3(duv, floor(vPIds.z + 0.5))).rgb, vec3(2.2));',
        '      if (pw.a > 0.002 && vPIds.w > -0.5) acc += pw.a * pow(texture(uAlbedoArr, vec3(duv, floor(vPIds.w + 0.5))).rgb, vec3(2.2));',
        '      base = acc;',
        '    }',
        '  }',
        '  #endif',
        '  diffuseColor.rgb *= base;',
        '}'].join(NL))
      .replace('#include <normal_fragment_begin>', ['#include <normal_fragment_begin>',
        '#if defined(HAS_LIB) && !defined(POLY_UNLIT)',
        'vec3 anB = abs(normalize(cross(dFdx(vWorldPos), dFdy(vWorldPos))));',
        'vec2 duvB = (anB.x >= anB.y && anB.x >= anB.z ? vWorldPos.zy : (anB.y >= anB.z ? vWorldPos.xz : vWorldPos.xy)) * uTile;',
        'vec4 pwB = texture2D(uPaintW, vPUV);',
        'float pSB = pwB.r + pwB.g + pwB.b + pwB.a;',
        'if (pSB > 1.0) pwB /= pSB;',
        'float wsB = min(pSB, 1.0);',
        // normal maps: weighted tangent normals of the base + painted layers (layers without a map = flat, coverage 0)
        'vec4 nmB = vMat > -0.5 ? polyNrm(floor(vMat + 0.5), duvB) : vec4(0.0, 0.0, 1.0, 0.0);',
        'vec4 nmA = nmB * (1.0 - wsB);',
        'if (pwB.r > 0.002 && vPIds.x > -0.5) nmA += pwB.r * polyNrm(floor(vPIds.x + 0.5), duvB);',
        'if (pwB.g > 0.002 && vPIds.y > -0.5) nmA += pwB.g * polyNrm(floor(vPIds.y + 0.5), duvB);',
        'if (pwB.b > 0.002 && vPIds.z > -0.5) nmA += pwB.b * polyNrm(floor(vPIds.z + 0.5), duvB);',
        'if (pwB.a > 0.002 && vPIds.w > -0.5) nmA += pwB.a * polyNrm(floor(vPIds.w + 0.5), duvB);',
        'float nmCov = clamp(nmA.a, 0.0, 1.0);',
        // height-derived bump, faded out where a real normal map already supplies the detail
        'if (uBump > 0.0 && uDispScale > 0.0 && nmCov < 0.999) {',
        '  float hB = (vMat > -0.5 ? texture(uHeightArr, vec3(duvB, floor(vMat + 0.5))).r : 0.5) * (1.0 - wsB);',
        '  if (pwB.r > 0.002 && vPIds.x > -0.5) hB += pwB.r * texture(uHeightArr, vec3(duvB, floor(vPIds.x + 0.5))).r;',
        '  if (pwB.g > 0.002 && vPIds.y > -0.5) hB += pwB.g * texture(uHeightArr, vec3(duvB, floor(vPIds.y + 0.5))).r;',
        '  if (pwB.b > 0.002 && vPIds.z > -0.5) hB += pwB.b * texture(uHeightArr, vec3(duvB, floor(vPIds.z + 0.5))).r;',
        '  if (pwB.a > 0.002 && vPIds.w > -0.5) hB += pwB.a * texture(uHeightArr, vec3(duvB, floor(vPIds.w + 0.5))).r;',
        '  vec2 dH = vec2(dFdx(hB), dFdy(hB)) * uDispScale * uBump * (1.0 - nmCov);',
        '  vec3 sX = dFdx(-vViewPosition), sY = dFdy(-vViewPosition);',
        '  vec3 R1 = cross(sY, normal), R2 = cross(normal, sX);',
        '  float detB = dot(sX, R1) * faceDirection;',
        '  vec3 grad = sign(detB) * (dH.x * R1 + dH.y * R2);',
        '  normal = normalize(abs(detB) * normal - grad);',
        '}',
        // apply the blended tangent normal on top (world space, then back to view space)
        'if (nmCov > 0.002) {',
        '  vec3 tnB = nmA.xyz; float tl = length(tnB); tnB = tl > 1e-4 ? tnB / tl : vec3(0.0, 0.0, 1.0);',
        '  vec3 wnB = normalize(inverseTransformDirection(normal, viewMatrix));',
        '  normal = normalize(transformDirection(polyWorldNormal(tnB, wnB, anB), viewMatrix));',
        '}',
        '#endif'].join(NL))
      .replace('#include <roughnessmap_fragment>', ['float roughnessFactor = roughness;',
        '#ifdef HAS_LIB',
        'vec4 pwR = texture2D(uPaintW, vPUV);',
        'float pSumR = pwR.r + pwR.g + pwR.b + pwR.a;',
        'if (pSumR > 1.0) pwR /= pSumR;',
        'if (vMat > -0.5 || pSumR > 0.004) {',
        '  vec3 anN = abs(normalize(cross(dFdx(vWorldPos), dFdy(vWorldPos))));',
        '  vec2 duv = (anN.x >= anN.y && anN.x >= anN.z ? vWorldPos.zy : (anN.y >= anN.z ? vWorldPos.xz : vWorldPos.xy)) * uTile;',
        '  float rf = vMat > -0.5 ? texture(uRoughArr, vec3(duv, floor(vMat + 0.5))).r : 1.0;',
        '  if (pSumR > 0.004) {',
        '    float rp = rf * (1.0 - min(pSumR, 1.0));',
        '    if (pwR.r > 0.002 && vPIds.x > -0.5) rp += pwR.r * texture(uRoughArr, vec3(duv, floor(vPIds.x + 0.5))).r;',
        '    if (pwR.g > 0.002 && vPIds.y > -0.5) rp += pwR.g * texture(uRoughArr, vec3(duv, floor(vPIds.y + 0.5))).r;',
        '    if (pwR.b > 0.002 && vPIds.z > -0.5) rp += pwR.b * texture(uRoughArr, vec3(duv, floor(vPIds.z + 0.5))).r;',
        '    if (pwR.a > 0.002 && vPIds.w > -0.5) rp += pwR.a * texture(uRoughArr, vec3(duv, floor(vPIds.w + 0.5))).r;',
        '    rf = rp;',
        '  }',
        '  roughnessFactor *= rf;',
        '}',
        '#endif'].join(NL))
      .replace('gl_FragColor = vec4( outgoingLight, diffuseColor.a );', ['#ifdef POLY_UNLIT',
        '  gl_FragColor = vec4( diffuseColor.rgb, diffuseColor.a );',
        '#else',
        '  gl_FragColor = vec4( outgoingLight, diffuseColor.a );',
        '#endif'].join(NL))
    mat.userData.shader = shader
  }
}

/**
 * Scene-wide shading for a poly: wireframe, environment intensity and the
 * per-object shading mode (pbr / lambert / unlit) — same controls as imported models.
 *  pbr     full standard shading + environment reflections (env slider)
 *  lambert matte diffuse only: no environment, no specular
 *  unlit   albedo only, no lights, no tone mapping
 */
export function applyShading(root: any, mode: string, wire: boolean, env: number) {
  const u = root.userData
  const mat: any = root.children[0].children[0].material
  mat.wireframe = wire
  mat.envMapIntensity = mode === 'pbr' ? env : 0
  mat.roughness = mode === 'pbr' ? (u.rough ?? 0.8) : 1
  mat.metalness = 0
  mat.toneMapped = mode !== 'unlit'
  mat.defines = mat.defines || {}
  const unlit = mode === 'unlit'
  if (unlit && !mat.defines.POLY_UNLIT) { mat.defines.POLY_UNLIT = ' '; mat.needsUpdate = true }
  if (!unlit && mat.defines.POLY_UNLIT !== undefined) { delete mat.defines.POLY_UNLIT; mat.needsUpdate = true }
  const lib = matLib.count > 0
  if (lib && !mat.defines.HAS_LIB) { mat.defines.HAS_LIB = ' '; mat.needsUpdate = true }
  if (!lib && mat.defines.HAS_LIB !== undefined) { delete mat.defines.HAS_LIB; mat.needsUpdate = true }
  syncShadowDefines(root, lib)
  mat.flatShading = lib && matLib.hasH.some(Boolean)
  const sh = mat.userData.shader
  if (sh) bindLib(sh)
}

/** Live-update a triplanar uniform (tile / displacement scale / scale factor). */
export function setUniform(root: any, name: 'uTile' | 'uDispScale' | 'uScaleAvg' | 'uBump', v: number) {
  const sh: any = root.children[0].children[0].material.userData.shader
  if (sh && sh.uniforms[name]) sh.uniforms[name].value = v
}

/** Deep copy for undo history / project save. */
export function serializePoly(root: any) {
  const u = root.userData
  return {
    cells: Array.from(u.cells.values() as Iterable<number[]>).map(c => c.slice()),
    off: Array.from(u.off.entries() as Iterable<[string, number[]]>).map(([k, o]) => [k, o.slice()]),
    tess: u.tess, uvTile: u.uvTile, dispScale: u.dispScale, rough: u.rough, bump: u.bump, crease: u.crease,
    paint: Array.from(u.paint.entries() as Iterable<[string, string]>),
    // paint tiles are shared with the undo history, never copied: they are frozen here and cloned on the next edit
    tiles: Array.from(u.tiles.entries() as Iterable<[string, PTile]>).filter(([k]) => u.polyData.fmap.has(k)).map(([k, t]) => { frozenTiles.add(t); return [k, t] }),
    palette: (u.palette as string[]).slice(),
  }
}

const b64 = (a: Uint8Array) => { let s = ''; for (let i = 0; i < a.length; i += 8192) s += String.fromCharCode.apply(null, Array.from(a.subarray(i, i + 8192)) as any); return btoa(s) }
const unb64 = (t: string) => { const s = atob(t), a = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) a[i] = s.charCodeAt(i); return a }

/** serializePoly as a JSON string (paint tiles base64-encoded) — for project files. */
export function polyToJSON(root: any): string {
  const d: any = serializePoly(root)
  d.tiles = d.tiles.filter(([, t]: [string, PTile]) => t.w.some(v => v)).map(([k, t]: [string, PTile]) => [k, { w: b64(t.w), ids: b64(t.ids) }])
  return JSON.stringify(d)
}

/** Old saves stored a raw mesh: recover the blocks by ray-parity at every cell centre. */
function legacyCells(d: any): number[][] {
  const V = d.verts.map((q: number[]) => new THREE.Vector3(...q))
  const tris: THREE.Vector3[][] = []
  d.faces.forEach((f: number[]) => { const o = f.length >= 5 ? f.slice(0, 4) : f; for (let i = 1; i < o.length - 1; i++) tris.push([V[o[0]], V[o[i]], V[o[i + 1]]]) })
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity]
  V.forEach((v: THREE.Vector3) => v.toArray().forEach((x: number, i: number) => { mn[i] = Math.min(mn[i], x); mx[i] = Math.max(mx[i], x) }))
  const out: number[][] = []
  const dir = new THREE.Vector3(1, 0.00071, 0.00053), e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), pv = new THREE.Vector3(), tv = new THREE.Vector3(), qv = new THREE.Vector3()
  const lo = mn.map(Math.round), hi = mx.map(Math.round)
  if (!tris.length || hi.some((h, i) => h - lo[i] > 40)) return [[0, 0, 0]]
  for (let x = lo[0]; x <= hi[0]; x++) for (let y = lo[1]; y <= hi[1]; y++) for (let z = lo[2]; z <= hi[2]; z++) {
    const org = new THREE.Vector3(x + 0.0137, y + 0.0071, z + 0.0053)
    let hits = 0
    for (const [a, b, c] of tris) {
      e1.subVectors(b, a); e2.subVectors(c, a); pv.crossVectors(dir, e2)
      const det = e1.dot(pv)
      if (Math.abs(det) < 1e-12) continue
      tv.subVectors(org, a)
      const uu = tv.dot(pv) / det
      if (uu < 0 || uu > 1) continue
      qv.crossVectors(tv, e1)
      const vv = dir.dot(qv) / det
      if (vv < 0 || uu + vv > 1) continue
      if (e2.dot(qv) / det > 0) hits++
    }
    if (hits % 2) out.push([x, y, z])
  }
  return out.length ? out : [[0, 0, 0]]
}

/** Old single-layer tiles (coverage + one material id per texel) → 4-slot weights (the 4 most used materials survive). */
function legacyTile(c: Uint8Array, m: Uint8Array): PTile {
  const cnt = new Map<number, number>()
  for (let i = 0; i < c.length; i++) if (c[i] && m[i]) cnt.set(m[i], (cnt.get(m[i]) || 0) + c[i])
  const top = Array.from(cnt.entries()).sort((a, b) => b[1] - a[1]).slice(0, 4).map(e => e[0])
  const t = newTile()
  top.forEach((id, k) => { t.ids[k] = id })
  for (let i = 0; i < c.length; i++) { const k = top.indexOf(m[i]); if (c[i] && k >= 0) t.w[i * 4 + k] = c[i] }
  return t
}

/** Rebuild a poly object from serialized data (positions only — maps reloaded separately). */
export function deserializePoly(root: any, d: any) {
  const u = root.userData
  const cells: number[][] = d.cells || legacyCells(d)
  u.cells = new Map(cells.map(c => [ck(c[0], c[1], c[2]), c.slice()] as [string, number[]]))
  u.off = new Map((d.off || []).map(([k, o]: [string, number[]]) => [k, o.slice()] as [string, number[]]))
  u.paint = new Map((d.paint || []).map(([k, n]: [string, string]) => [k, n] as [string, string]))
  u.tiles = new Map((d.tiles || []).map(([k, t]: [string, any]) => {
    const tile: PTile = t.c !== undefined ? legacyTile(typeof t.c === 'string' ? unb64(t.c) : t.c, typeof t.m === 'string' ? unb64(t.m) : t.m)
      : (typeof t.w === 'string' ? { w: unb64(t.w), ids: unb64(t.ids) } : t)
    frozenTiles.add(tile) // history snapshots share these arrays, so they are copy-on-write from here on
    return [k, tile] as [string, PTile]
  }))
  u.palette = (d.palette || []).slice()
  u.paintVer = (u.paintVer || 0) + 1
  u.bump = d.bump ?? 1; u.crease = d.crease ?? 40
  u.tess = d.tess; u.uvTile = Math.min(2, Math.max(0.2, d.uvTile ?? 1)); u.dispScale = Math.min(d.dispScale ?? 0.03, 0.2)
  const mat: any = root.children[0].children[0].material
  if (d.rough != null) { u.rough = d.rough; mat.roughness = d.rough }
  polyShader(root, mat)
  { const SU = shared(root); SU.uTile.value = u.uvTile; SU.uDispScale.value = u.dispScale; SU.uVtxStep.value = 1 / ((u.tess || 1) * (u.lod || 1)) }
  rebuild(root)
}

/** Independent copy of a poly object (geometry + params + paint). */
export function clonePoly(src: any): any {
  const c = makeCube(new THREE.Vector3())
  const su = src.userData, cu = c.userData
  deserializePoly(c, serializePoly(src))
  cu.name = su.name; cu.cast = su.cast; cu.mode = su.mode
  cu.hidden = su.hidden; c.visible = !su.hidden // duplicates of hidden stay hidden
  return c
}

// ---------- bake (export) ----------

/** Bilinear weight (0..255) of paint slot `slot` of a tile at face-local (fu, fv). */
function tileW(t: PTile, slot: number, fu: number, fv: number): number {
  const x = Math.max(0, Math.min(PT - 1, fu * PS + PPAD - 0.5)), y = Math.max(0, Math.min(PT - 1, fv * PS + PPAD - 0.5))
  const x0 = Math.floor(x), y0 = Math.floor(y), x1 = Math.min(PT - 1, x0 + 1), y1 = Math.min(PT - 1, y0 + 1), ax = x - x0, ay = y - y0
  const g = (xx: number, yy: number) => t.w[(yy * PT + xx) * 4 + slot]
  return (g(x0, y0) * (1 - ax) + g(x1, y0) * ax) * (1 - ay) + (g(x0, y1) * (1 - ax) + g(x1, y1) * ax) * ay
}

const FLAT = [154, 160, 166]

/**
 * Bake a poly object for export: tessellated geometry with displacement applied,
 * a NEW per-face UV layout (one atlas tile per block face, no overlap) and the
 * painted materials baked into one albedo + one roughness image. The result
 * needs no shader and no library to look right in any glTF viewer.
 */
export function bakePoly(root: any): { geo: THREE.BufferGeometry; albedo: HTMLCanvasElement; rough: HTMLCanvasElement; normal: HTMLCanvasElement | null } {
  const u = root.userData, pd: PolyData = u.polyData
  const mesh: THREE.Mesh = root.children[0].children[0]
  root.updateMatrixWorld(true)
  const MW = mesh.matrixWorld
  const NM = new THREE.Matrix3().getNormalMatrix(MW)
  const tile: number = u.uvTile || 1
  const sc = root.scale
  const sAvg = (Math.abs(sc.x) + Math.abs(sc.y) + Math.abs(sc.z)) / 3 || 1
  const dScale = (u.dispScale ?? 0.03) / sAvg
  const LY = faceLayers(root)

  // pass 1 (welded): smooth normals + displacement owner per position
  noLod = true
  const b = build(root, true)
  // pass 2 (loose): one vertex per face corner, so every face can own its UV tile
  const L = build(root, false).w
  noLod = false
  const nv = L.kid.length
  const P = new Float32Array(L.pos)
  const V = new THREE.Vector3(), Wp = new THREE.Vector3(), N = new THREE.Vector3()
  const lmapD = libMap(u)
  for (let v = 0; v < nv; v++) {
    const k = L.kid[v], o = b.owner[k], fi = L.fid[v]
    if (!u.dispScale) continue
    const pt: PTile | undefined = u.tiles.get(ck(pd.meta[fi].c[0], pd.meta[fi].c[1], pd.meta[fi].c[2]) + '#' + pd.meta[fi].d)
    const fu = L.fuv[v * 2], fv = L.fuv[v * 2 + 1]
    const pws = [0, 0, 0, 0], pls = [-1, -1, -1, -1]
    let psum = 0
    const onEdge = fu < 1e-4 || fu > 1 - 1e-4 || fv < 1e-4 || fv > 1 - 1e-4 // seam vertices: base displacement only (matches the viewport)
    if (pt && !onEdge) for (let c = 0; c < 4; c++) { const l = pt.ids[c] ? lmapD[pt.ids[c]] - 1 : -1; if (l >= 0) { pws[c] = tileW(pt, c, fu, fv) / 255; pls[c] = l; psum += pws[c] } }
    if (psum > 1) for (let c = 0; c < 4; c++) pws[c] /= psum
    psum = Math.min(1, psum)
    if (o < 0 && psum < 0.004) continue
    N.set(b.nrm[k * 3], b.nrm[k * 3 + 1], b.nrm[k * 3 + 2])
    Wp.fromArray(L.pos, v * 3).applyMatrix4(MW)
    const ax = Math.abs(N.x), ay = Math.abs(N.y), az = Math.abs(N.z)
    const du = ax >= ay && ax >= az ? Wp.z : Wp.x
    const dv = ax >= ay && ax >= az ? Wp.y : (ay >= az ? Wp.z : Wp.y)
    let h = o >= 0 ? sample(matLib.cpuH[o], 1, 0, du * tile, dv * tile) / 255 : 0.5
    if (psum >= 0.004) { let hp = h * (1 - psum); for (let c = 0; c < 4; c++) if (pls[c] >= 0 && pws[c] > 0.002) hp += pws[c] * sample(matLib.cpuH[pls[c]], 1, 0, du * tile, dv * tile) / 255; h = hp }
    V.fromArray(P, v * 3).addScaledVector(N, (h - 0.5) * dScale)
    V.toArray(P, v * 3)
  }
  // normals from the displaced surface, shared per position
  const acc = new Float32Array(b.nrm.length)
  const A = new THREE.Vector3(), B = new THREE.Vector3(), C = new THREE.Vector3()
  for (let t = 0; t < L.idx.length; t += 3) {
    const a = L.idx[t], bb = L.idx[t + 1], c = L.idx[t + 2]
    A.fromArray(P, a * 3); B.fromArray(P, bb * 3); C.fromArray(P, c * 3)
    const n = B.sub(A).cross(C.sub(A))
    for (const v of [a, bb, c]) { const k = L.kid[v] * 3; acc[k] += n.x; acc[k + 1] += n.y; acc[k + 2] += n.z }
  }
  const nrm = new Float32Array(nv * 3)
  for (let v = 0; v < nv; v++) {
    const k = L.kid[v] * 3, l = Math.hypot(acc[k], acc[k + 1], acc[k + 2]) || 1
    nrm[v * 3] = acc[k] / l; nrm[v * 3 + 1] = acc[k + 1] / l; nrm[v * 3 + 2] = acc[k + 2] / l
  }

  // Viewport parity: applyShading() flat-shades a poly whenever the library has any height map, so
  // the viewport shows hard per-triangle facets. Exporting the smooth welded normals above would
  // soften every block edge and relief, so in that case write per-triangle normals instead.
  const flat = matLib.hasH.some(Boolean)

  // atlas layout
  const nf = pd.faces.length
  const MAXW = 4096
  const side = Math.ceil(Math.sqrt(nf))
  let T = 16
  while (T < 256 && T * 2 * side <= MAXW) T *= 2
  const cols = Math.max(1, Math.min(side, Math.floor(MAXW / T)))
  const rows = Math.ceil(nf / cols)
  const AW = cols * T, AH = rows * T
  const PAD = 2, S = T - 2 * PAD
  const uv = new Float32Array(nv * 2)
  const faceOfVert = new Int32Array(nv)
  for (let t = 0; t < L.triFace.length; t++) for (let q = 0; q < 3; q++) faceOfVert[L.idx[t * 3 + q]] = L.triFace[t]
  for (let v = 0; v < nv; v++) {
    const fi = faceOfVert[v], cx = (fi % cols) * T, cy = Math.floor(fi / cols) * T
    uv[v * 2] = (cx + PAD + L.fuv[v * 2] * S) / AW
    uv[v * 2 + 1] = (cy + PAD + L.fuv[v * 2 + 1] * S) / AH // glTF convention: v runs down the image
  }

  // flat: un-index so every triangle owns its three vertices (and its own normal)
  let outP = P, outUV = uv, outN = nrm, outIdx: number[] | null = L.idx
  if (flat) {
    const nt = L.idx.length / 3
    outP = new Float32Array(nt * 9); outUV = new Float32Array(nt * 6); outN = new Float32Array(nt * 9); outIdx = null
    const fa = new THREE.Vector3(), fb = new THREE.Vector3(), fc = new THREE.Vector3()
    for (let t = 0; t < nt; t++) {
      for (let q = 0; q < 3; q++) {
        const v = L.idx[t * 3 + q]
        outP.set(P.subarray(v * 3, v * 3 + 3), (t * 3 + q) * 3)
        outUV.set(uv.subarray(v * 2, v * 2 + 2), (t * 3 + q) * 2)
      }
      fa.fromArray(outP, t * 9); fb.fromArray(outP, t * 9 + 3); fc.fromArray(outP, t * 9 + 6)
      const n = fb.sub(fa).cross(fc.sub(fa))
      if (n.lengthSq() < 1e-20) n.set(0, 1, 0); else n.normalize()
      for (let q = 0; q < 3; q++) n.toArray(outN, (t * 3 + q) * 3)
    }
  }

  // texel baking: same world-space triplanar lookup the viewport shader does
  const ca = document.createElement('canvas'), cr = document.createElement('canvas')
  ca.width = cr.width = AW; ca.height = cr.height = AH
  const ga = ca.getContext('2d')!, gr = cr.getContext('2d')!
  const ia = ga.createImageData(AW, AH), ir = gr.createImageData(AW, AH)
  // normal atlas (glTF tangent space, +Y = image up): only written when some used material has a _n map
  const cn = document.createElement('canvas'); cn.width = AW; cn.height = AH
  const gn = cn.getContext('2d')!, inn = gn.createImageData(AW, AH)
  let anyN = false
  const baseRough = u.rough ?? 0.8
  const lmap = libMap(u)
  const Pw = new THREE.Vector3(), nW = new THREE.Vector3()
  for (let fi = 0; fi < nf; fi++) {
    const o = faceOutline(pd, pd.faces[fi]), m = LY.base[fi]
    const ptile: PTile | undefined = u.tiles.get(ck(pd.meta[fi].c[0], pd.meta[fi].c[1], pd.meta[fi].c[2]) + '#' + pd.meta[fi].d)
    nW.copy(faceNormal(pd, pd.faces[fi])).applyMatrix3(NM).normalize()
    const ax = Math.abs(nW.x), ay = Math.abs(nW.y), az = Math.abs(nW.z)
    const X = ax >= ay && ax >= az ? 0 : (ay >= az ? 1 : 2)
    const x0 = (fi % cols) * T, y0 = Math.floor(fi / cols) * T
    // tile tangent frame in world space: T = +u, B = image-up = decreasing atlas v, N = face normal
    const fP0 = quadPoint(pd, o, 0.5, 0.5).applyMatrix4(MW)
    const fT = quadPoint(pd, o, 1, 0.5).applyMatrix4(MW).sub(fP0)
    const fB = quadPoint(pd, o, 0.5, 1).applyMatrix4(MW).sub(fP0).negate()
    fT.addScaledVector(nW, -fT.dot(nW)).normalize()
    fB.addScaledVector(nW, -fB.dot(nW)).addScaledVector(fT, -fB.dot(fT)).normalize()
    for (let py = 0; py < T; py++) for (let px = 0; px < T; px++) {
      const fu = (px - PAD + 0.5) / S, fv = (py - PAD + 0.5) / S // outside [0,1] = padding (extrapolated)
      let r = FLAT[0], g = FLAT[1], bl = FLAT[2], ro = baseRough
      let nr = 128, ng = 128, nb = 255
      const pws = [0, 0, 0, 0], pls = [-1, -1, -1, -1]
      let psum = 0
      if (ptile) for (let c = 0; c < 4; c++) { const l = ptile.ids[c] ? lmap[ptile.ids[c]] - 1 : -1; if (l >= 0) { pws[c] = tileW(ptile, c, fu, fv) / 255; pls[c] = l; psum += pws[c] } }
      if (psum > 1) for (let c = 0; c < 4; c++) pws[c] /= psum
      psum = Math.min(1, psum)
      if (m >= 0 || psum > 0.004) {
        Pw.copy(quadPoint(pd, o, fu, fv)).applyMatrix4(MW)
        const tu = (X === 0 ? Pw.z : Pw.x) * tile, tv = (X === 1 ? Pw.z : Pw.y) * tile
        let rf = 1
        if (m >= 0) {
          r = sample(matLib.cpuA[m], 4, 0, tu, tv); g = sample(matLib.cpuA[m], 4, 1, tu, tv); bl = sample(matLib.cpuA[m], 4, 2, tu, tv)
          rf = sample(matLib.cpuR[m], 1, 0, tu, tv) / 255
        }
        if (psum > 0.004) { // weighted paint layers: same blend as the viewport shader (colour mixed in linear light)
          const lin = (c: number) => Math.pow(c / 255, 2.2), enc = (c: number) => 255 * Math.pow(c, 1 / 2.2)
          let lr = lin(r) * (1 - psum), lg = lin(g) * (1 - psum), lb = lin(bl) * (1 - psum), rr = rf * (1 - psum)
          for (let c = 0; c < 4; c++) {
            const k = pws[c], ov = pls[c]
            if (ov < 0 || k <= 0.002) continue
            lr += lin(sample(matLib.cpuA[ov], 4, 0, tu, tv)) * k; lg += lin(sample(matLib.cpuA[ov], 4, 1, tu, tv)) * k; lb += lin(sample(matLib.cpuA[ov], 4, 2, tu, tv)) * k
            rr += k * sample(matLib.cpuR[ov], 1, 0, tu, tv) / 255
          }
          r = enc(lr); g = enc(lg); bl = enc(lb); rf = rr
        }
        ro = baseRough * rf
        // normal map: same weighted blend of tangent normals as the viewport, whiteout-merged into the
        // face normal on the dominant triplanar axis, then re-expressed in this tile's tangent frame
        let tx = 0, ty = 0, tz = 0, cov = 0
        const addN = (l: number, k: number) => {
          const b = matLib.cpuN[l]
          tx += k * (sample(b, 4, 0, tu, tv) / 127.5 - 1); ty += k * (sample(b, 4, 1, tu, tv) / 127.5 - 1)
          tz += k * (sample(b, 4, 2, tu, tv) / 127.5 - 1); cov += k * sample(b, 4, 3, tu, tv) / 255
        }
        if (m >= 0) addN(m, 1 - psum)
        for (let c = 0; c < 4; c++) if (pls[c] >= 0 && pws[c] > 0.002) addN(pls[c], pws[c])
        if (cov > 0.002) {
          anyN = true
          const tl = Math.hypot(tx, ty, tz)
          if (tl > 1e-4) { tx /= tl; ty /= tl; tz /= tl } else { tx = 0; ty = 0; tz = 1 }
          let wx: number, wy: number, wz: number
          if (X === 0) { wx = Math.abs(tz) * nW.x; wy = ty + nW.y; wz = tx + nW.z }
          else if (X === 1) { wx = tx + nW.x; wy = Math.abs(tz) * nW.y; wz = ty + nW.z }
          else { wx = tx + nW.x; wy = ty + nW.y; wz = Math.abs(tz) * nW.z }
          const wl = Math.hypot(wx, wy, wz) || 1
          wx /= wl; wy /= wl; wz /= wl
          const ox = wx * fT.x + wy * fT.y + wz * fT.z
          const oy = wx * fB.x + wy * fB.y + wz * fB.z
          const oz = wx * nW.x + wy * nW.y + wz * nW.z
          nr = Math.round((ox * 0.5 + 0.5) * 255); ng = Math.round((oy * 0.5 + 0.5) * 255); nb = Math.round((oz * 0.5 + 0.5) * 255)
        }
      }
      const di = ((y0 + py) * AW + x0 + px) * 4
      inn.data[di] = nr; inn.data[di + 1] = ng; inn.data[di + 2] = nb; inn.data[di + 3] = 255
      ia.data[di] = r; ia.data[di + 1] = g; ia.data[di + 2] = bl; ia.data[di + 3] = 255
      ir.data[di] = 255; ir.data[di + 1] = Math.round(Math.min(1, ro) * 255); ir.data[di + 2] = 0; ir.data[di + 3] = 255 // glTF: G = roughness, B = metalness
    }
  }
  ga.putImageData(ia, 0, 0); gr.putImageData(ir, 0, 0); gn.putImageData(inn, 0, 0)

  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(outP, 3))
  geo.setAttribute('normal', new THREE.BufferAttribute(outN, 3))
  geo.setAttribute('uv', new THREE.BufferAttribute(outUV, 2))
  if (outIdx) geo.setIndex(outIdx)
  return { geo, albedo: ca, rough: cr, normal: anyN ? cn : null }
}
