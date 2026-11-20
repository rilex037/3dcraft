import * as THREE from 'three'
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
const MAX_SUB = 12 // hard cap per axis, keeps the density slider safe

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
    tess: 2, uvTile: 1, dispScale: 0.03, rough: 0.8,
    paint: new Map<string, string>(),          // face key ("x|y|z#d") -> base material name
    tiles: new Map<string, PTile>(),           // face key -> screen-painted layer (coverage + material id)
    palette: [] as string[],                   // material names referenced by the tiles (id - 1)
    paintVer: 0,
  }
  root.position.copy(pos)
  root.scale.setScalar(0.2) // 0.2 m voxel; pushes are local so chunks always match cube size
  polyShader(root, mat)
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

const clampSub = (x: number) => Math.max(1, Math.min(MAX_SUB, Math.round(x)))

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
  const N = clampSub(1 / cell)

  if (f.length >= 5) {
    const c = pd.verts[f[4]]
    let count = 0
    for (let k = 0; k < 4; k++) count += baryFan(w, pd.verts[o[k]], pd.verts[o[(k + 1) % 4]], c, N, P2)
    return count
  }

  if (o.length === 4) {
    let count = 0
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
      const fu: [number, number][] = [[i / N, j / N], [(i + 1) / N, j / N], [(i + 1) / N, (j + 1) / N], [i / N, (j + 1) / N]]
      const ids = fu.map(([a, b]) => { const p = quadPoint(pd, o, a, b); return addV(w, p, P2(p), [a, b]) })
      tri(w, ids[0], ids[1], ids[2])
      tri(w, ids[0], ids[2], ids[3])
      count += 2
    }
    return count
  }

  const [a, b, c] = o.map(i => pd.verts[i])
  return baryFan(w, a, b, c, N, P2)
}

/** Base material layer of every face of the current topology. */
function faceLayers(root: any): { base: number[] } {
  const u = root.userData, pd: PolyData = u.polyData
  const base: number[] = []
  pd.meta.forEach(m => base.push(matLib.index(u.paint.get(ck(m.c[0], m.c[1], m.c[2]) + '#' + m.d))))
  return { base }
}

interface Built { w: GeoSink; nrm: Float32Array; owner: Int32Array; faces: number[] }

/**
 * Build the render buffers. Vertices are welded per (position, material) so the
 * fragment stage knows the face's material, while normals and the displacement
 * material ("owner") are resolved per POSITION: every duplicate of a shared
 * point is pushed the same way → no cracks at material borders.
 */
function build(root: any, weld: boolean): Built {
  regen(root)
  const pd: PolyData = root.userData.polyData
  const cell = 1 / (root.userData.tess || 1)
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
  return { w, nrm: acc, owner, faces: pd.faces.map((_, i) => i) }
}

/**
 * Rebuild the render geometry of a poly root from its topology.
 * Vertices are position-welded (stitched displacement), tessellation is
 * adaptive to a uniform world-space cell size = 1 / density.
 */
export function rebuild(root: any) {
  const mesh: THREE.Mesh = root.children[0].children[0]
  const { w, nrm, owner } = build(root, true)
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
  g.setAttribute('normal', new THREE.BufferAttribute(normal, 3))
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

// ---------- face picking ----------

/** Map a raycast triangle index to a topology face index (null if none). */
export function triToFace(root: any, triIdx: number): number | null {
  const mesh: any = root.children[0].children[0]
  const tf: number[] = mesh.userData.triFace || []
  const f = tf[triIdx]
  return f == null ? null : f
}

/** Highlight overlay: orange wireframe shell around every selected face + the aimed one. */
export function updateHighlight(root: any) {
  const pd: PolyData = root.userData.polyData
  const cell = 1 / (root.userData.tess || 1)
  const aim = root.userData.polyAim
  const list = new Set<number>(getFaceSel(root))
  if (aim != null) list.add(aim)
  let hl: any = root.userData.polyHighlight

  const valid = Array.from(list).filter(i => i < pd.faces.length)
  if (!valid.length) {
    if (hl) hl.visible = false
    return
  }
  if (!hl) {
    hl = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ color: 0xff6a00, wireframe: true, depthTest: false, transparent: true, opacity: 0.9, toneMapped: false }))
    hl.renderOrder = 998
    hl.raycast = () => {}
    hl.userData.skipTri = true
    root.userData.polyHighlight = hl
    root.children[0].add(hl)
  }
  const w = newSink(false)
  valid.forEach(i => tessFace(w, pd, pd.faces[i], cell))
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(w.pos, 3))
  g.setIndex(w.idx)
  hl.geometry.dispose()
  hl.geometry = g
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
export interface PTile { c: Uint8Array; m: Uint8Array }
const frozenTiles = new WeakSet<object>()

interface PaintLayer {
  keys: string[]; T: number; pad: number; cols: number; AW: number; AH: number
  cov: Uint8Array; mat: Uint8Array
  covTex: THREE.DataTexture; matTex: THREE.DataTexture
  ver: number; lib: number
}

function atlasLayout(n: number) {
  for (const T of [64, 32, 16]) {
    const cols = Math.max(1, Math.min(n, Math.floor(4096 / T))), rows = Math.max(1, Math.ceil(n / cols))
    if (rows * T <= 4096 || T === 16) return { T, pad: T >= 64 ? 2 : 1, cols, AW: cols * T, AH: rows * T }
  }
  return { T: 16, pad: 1, cols: 1, AW: 16, AH: 16 }
}

function makeAtlasTex(data: Uint8Array, w: number, h: number, smooth: boolean): THREE.DataTexture {
  const t = new THREE.DataTexture(data as any, w, h, THREE.RedFormat, THREE.UnsignedByteType)
  t.magFilter = smooth ? THREE.LinearFilter : THREE.NearestFilter
  t.minFilter = smooth ? THREE.LinearMipmapLinearFilter : THREE.NearestFilter
  t.generateMipmaps = smooth
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping
  t.unpackAlignment = 1
  t.needsUpdate = true
  return t
}

/** Palette id (1-based) → material-library layer + 1 (0 = none / material gone). */
function libMap(u: any): number[] {
  return [0].concat((u.palette as string[]).map(n => { const i = matLib.index(n); return i >= 0 ? i + 1 : 0 }))
}

function blitTile(L: PaintLayer, fi: number, tile: PTile | undefined, lm: number[]) {
  const { T, pad, cols, AW } = L, S = T - 2 * pad, x0 = (fi % cols) * T, y0 = Math.floor(fi / cols) * T
  for (let py = 0; py < T; py++) {
    const ty = Math.max(0, Math.min(PT - 1, Math.round(((py - pad + 0.5) / S) * PS + PPAD - 0.5)))
    for (let px = 0; px < T; px++) {
      const di = (y0 + py) * AW + x0 + px
      if (!tile) { L.cov[di] = 0; L.mat[di] = 0; continue }
      const tx = Math.max(0, Math.min(PT - 1, Math.round(((px - pad + 0.5) / S) * PS + PPAD - 0.5)))
      L.cov[di] = tile.c[ty * PT + tx]
      L.mat[di] = lm[tile.m[ty * PT + tx]] || 0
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
    if (L) { L.covTex.dispose(); L.matTex.dispose() }
    const cov = new Uint8Array(lay.AW * lay.AH), mat = new Uint8Array(lay.AW * lay.AH)
    L = { keys, ...lay, cov, mat, covTex: makeAtlasTex(cov, lay.AW, lay.AH, true), matTex: makeAtlasTex(mat, lay.AW, lay.AH, false), ver: -1, lib: -1 }
  }
  L.keys = keys; L.T = lay.T; L.pad = lay.pad; L.cols = lay.cols
  const lm = libMap(u)
  for (let fi = 0; fi < keys.length; fi++) blitTile(L, fi, u.tiles.get(keys[fi]), lm)
  L.ver = u.paintVer; L.lib = matLib.version
  L.covTex.needsUpdate = true; L.matTex.needsUpdate = true
  u.pl = L
  bindPaint(root)
  return L
}

function bindPaint(root: any) {
  const L: PaintLayer | undefined = root.userData.pl
  const sh: any = root.children[0].children[0].material.userData.shader
  if (!L || !sh) return
  sh.uniforms.uPaintCov.value = L.covTex
  sh.uniforms.uPaintMat.value = L.matTex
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
      if (!tile) { tile = { c: new Uint8Array(PT * PT), m: new Uint8Array(PT * PT) }; u.tiles.set(key, tile) }
      else if (frozenTiles.has(tile)) { tile = { c: tile.c.slice(), m: tile.m.slice() }; u.tiles.set(key, tile) }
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
        const idx = py * PT + px
        if (erase) {
          if (!tile) continue
          const cur = tile.c[idx]
          if (!cur) continue
          const t = edit(), nv = Math.round(cur * (1 - k / 255))
          t.c[idx] = nv < 4 ? 0 : nv
          if (!t.c[idx]) t.m[idx] = 0
          faceChanged = true
        } else {
          const cur = tile ? tile.c[idx] : 0
          const same = !cur || tile!.m[idx] === pid
          if (same && k <= cur) continue
          const t = edit()
          // same material: coverage only grows. Different material: the new paint goes ON TOP of the old (over-composite)
          t.c[idx] = same ? k : Math.min(255, Math.round(k + cur * (1 - k / 255)))
          t.m[idx] = pid
          faceChanged = true
        }
      }
    }
    if (faceChanged) { touched.push(fi); changed = true }
  }
  if (!changed) return false
  u.paintVer++
  touched.forEach(fi => blitTile(L, fi, u.tiles.get(L.keys[fi]), lm))
  L.ver = u.paintVer; L.lib = matLib.version
  L.covTex.needsUpdate = true; L.matTex.needsUpdate = true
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

/** Flatten distortion: one face's corners (faceIdx) or the whole object (null). */
export function flatten(root: any, faceIdx: number | null) {
  const u = root.userData, pd: PolyData = u.polyData
  if (faceIdx == null) { u.off.clear(); return }
  const f = pd.faces[faceIdx]
  if (f) f.forEach(vi => u.off.delete(pd.keys[vi]))
}

/** World-space step converted to local units for this root's scale. */
export function worldStep(root: any, step = EXTRUDE_STEP): number {
  const s = root.scale
  const avg = (Math.abs(s.x) + Math.abs(s.y) + Math.abs(s.z)) / 3 || 1
  return step / avg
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
    shader.uniforms.uHeightArr = { value: matLib.height }
    shader.uniforms.uRoughArr = { value: matLib.rough }
    shader.uniforms.uPaintCov = { value: u.pl ? u.pl.covTex : null }
    shader.uniforms.uPaintMat = { value: u.pl ? u.pl.matTex : null }
    shader.uniforms.uTile = { value: u.uvTile || 1 }
    shader.uniforms.uDispScale = { value: u.dispScale ?? 0.03 }
    const sc = root.scale || new THREE.Vector3(1, 1, 1)
    shader.uniforms.uScaleAvg = { value: (Math.abs(sc.x) + Math.abs(sc.y) + Math.abs(sc.z)) / 3 || 1 }
    shader.vertexShader = [
      'precision highp sampler2DArray;',
      'uniform sampler2DArray uHeightArr;',
      'uniform sampler2D uPaintCov;',
      'uniform sampler2D uPaintMat;',
      'uniform float uDispScale;',
      'uniform float uTile;',
      'uniform float uScaleAvg;',
      'attribute float aMat;',
      'attribute vec2 aPUV;',
      'attribute float aDMat;',
      'varying float vMat;',
      'varying vec2 vPUV;',
      'varying vec3 vWorldPos;',
    ].join(NL) + NL + shader.vertexShader
      .replace('#include <uv_vertex>', '#include <uv_vertex>' + NL + TB + 'vWorldPos = (modelMatrix * vec4(position, 1.0)).xyz;' + NL + TB + 'vMat = aMat;' + NL + TB + 'vPUV = aPUV;')
      .replace('#include <begin_vertex>', ['#include <begin_vertex>',
        '  #ifdef HAS_LIB',
        '  float pCovV = texture2D(uPaintCov, aPUV).r;',
        '  float pMatV = floor(texture2D(uPaintMat, aPUV).r * 255.0 + 0.5) - 1.0;',
        '  bool pOnV = pCovV > 0.004 && pMatV > -0.5;',
        '  if (aDMat > -0.5 || pOnV) {',
        '    vec3 wP = (modelMatrix * vec4(position, 1.0)).xyz;',
        '    vec3 anN = abs(normal);',
        '    vec2 duv = (anN.x >= anN.y && anN.x >= anN.z ? wP.zy : (anN.y >= anN.z ? wP.xz : wP.xy)) * uTile;',
        '    float hh = aDMat > -0.5 ? texture(uHeightArr, vec3(duv, floor(aDMat + 0.5))).r : 0.5;',
        '    if (pOnV) hh = mix(hh, texture(uHeightArr, vec3(duv, pMatV)).r, pCovV);',
        '    transformed += normal * (hh - 0.5) * uDispScale / uScaleAvg;',
        '  }',
        '  #endif'].join(NL))
    shader.fragmentShader = [
      'precision highp sampler2DArray;',
      'uniform sampler2DArray uAlbedoArr;',
      'uniform sampler2DArray uRoughArr;',
      'uniform sampler2D uPaintCov;',
      'uniform sampler2D uPaintMat;',
      'uniform float uTile;',
      'varying float vMat;',
      'varying vec2 vPUV;',
      'varying vec3 vWorldPos;',
    ].join(NL) + NL + shader.fragmentShader
      .replace('#include <map_fragment>', ['{',
        '  vec3 base = vec3(0.604, 0.627, 0.651);',
        '  #ifdef HAS_LIB',
        '  float pCov = texture2D(uPaintCov, vPUV).r;',
        '  float pMat = floor(texture2D(uPaintMat, vPUV).r * 255.0 + 0.5) - 1.0;',
        '  bool pOn = pCov > 0.004 && pMat > -0.5;',
        '  if (vMat > -0.5 || pOn) {',
        '    vec3 anN = abs(normalize(cross(dFdx(vWorldPos), dFdy(vWorldPos))));',
        '    vec2 duv = (anN.x >= anN.y && anN.x >= anN.z ? vWorldPos.zy : (anN.y >= anN.z ? vWorldPos.xz : vWorldPos.xy)) * uTile;',
        '    if (vMat > -0.5) base = pow(texture(uAlbedoArr, vec3(duv, floor(vMat + 0.5))).rgb, vec3(2.2));',
        '    if (pOn) base = mix(base, pow(texture(uAlbedoArr, vec3(duv, pMat)).rgb, vec3(2.2)), pCov);',
        '  }',
        '  #endif',
        '  diffuseColor.rgb *= base;',
        '}'].join(NL))
      .replace('#include <roughnessmap_fragment>', ['float roughnessFactor = roughness;',
        '#ifdef HAS_LIB',
        'float pCovR = texture2D(uPaintCov, vPUV).r;',
        'float pMatR = floor(texture2D(uPaintMat, vPUV).r * 255.0 + 0.5) - 1.0;',
        'bool pOnR = pCovR > 0.004 && pMatR > -0.5;',
        'if (vMat > -0.5 || pOnR) {',
        '  vec3 anN = abs(normalize(cross(dFdx(vWorldPos), dFdy(vWorldPos))));',
        '  vec2 duv = (anN.x >= anN.y && anN.x >= anN.z ? vWorldPos.zy : (anN.y >= anN.z ? vWorldPos.xz : vWorldPos.xy)) * uTile;',
        '  float rf = vMat > -0.5 ? texture(uRoughArr, vec3(duv, floor(vMat + 0.5))).r : 1.0;',
        '  if (pOnR) rf = mix(rf, texture(uRoughArr, vec3(duv, pMatR)).r, pCovR);',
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
  mat.flatShading = lib && matLib.hasH.some(Boolean)
  const sh = mat.userData.shader
  if (sh) bindLib(sh)
}

/** Live-update a triplanar uniform (tile / displacement scale / scale factor). */
export function setUniform(root: any, name: 'uTile' | 'uDispScale' | 'uScaleAvg', v: number) {
  const sh: any = root.children[0].children[0].material.userData.shader
  if (sh && sh.uniforms[name]) sh.uniforms[name].value = v
}

/** Deep copy for undo history / project save. */
export function serializePoly(root: any) {
  const u = root.userData
  return {
    cells: Array.from(u.cells.values() as Iterable<number[]>).map(c => c.slice()),
    off: Array.from(u.off.entries() as Iterable<[string, number[]]>).map(([k, o]) => [k, o.slice()]),
    tess: u.tess, uvTile: u.uvTile, dispScale: u.dispScale, rough: u.rough,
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
  d.tiles = d.tiles.filter(([, t]: [string, PTile]) => t.c.some(v => v)).map(([k, t]: [string, PTile]) => [k, { c: b64(t.c), m: b64(t.m) }])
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

/** Rebuild a poly object from serialized data (positions only — maps reloaded separately). */
export function deserializePoly(root: any, d: any) {
  const u = root.userData
  const cells: number[][] = d.cells || legacyCells(d)
  u.cells = new Map(cells.map(c => [ck(c[0], c[1], c[2]), c.slice()] as [string, number[]]))
  u.off = new Map((d.off || []).map(([k, o]: [string, number[]]) => [k, o.slice()] as [string, number[]]))
  u.paint = new Map((d.paint || []).map(([k, n]: [string, string]) => [k, n] as [string, string]))
  u.tiles = new Map((d.tiles || []).map(([k, t]: [string, any]) => {
    const tile: PTile = typeof t.c === 'string' ? { c: unb64(t.c), m: unb64(t.m) } : t
    frozenTiles.add(tile) // history snapshots share these arrays, so they are copy-on-write from here on
    return [k, tile] as [string, PTile]
  }))
  u.palette = (d.palette || []).slice()
  u.paintVer = (u.paintVer || 0) + 1
  u.tess = d.tess; u.uvTile = Math.min(2, Math.max(0.2, d.uvTile ?? 1)); u.dispScale = Math.min(d.dispScale ?? 0.03, 0.2)
  const mat: any = root.children[0].children[0].material
  if (d.rough != null) { u.rough = d.rough; mat.roughness = d.rough }
  polyShader(root, mat)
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

const tileIdx = (fu: number, fv: number) => Math.max(0, Math.min(PT - 1, Math.round(fv * PS + PPAD - 0.5))) * PT + Math.max(0, Math.min(PT - 1, Math.round(fu * PS + PPAD - 0.5)))
/** Bilinear paint coverage (0..255) of a tile at face-local (fu, fv). */
function tileCov(t: PTile, fu: number, fv: number): number {
  const x = Math.max(0, Math.min(PT - 1, fu * PS + PPAD - 0.5)), y = Math.max(0, Math.min(PT - 1, fv * PS + PPAD - 0.5))
  const x0 = Math.floor(x), y0 = Math.floor(y), x1 = Math.min(PT - 1, x0 + 1), y1 = Math.min(PT - 1, y0 + 1), ax = x - x0, ay = y - y0
  return (t.c[y0 * PT + x0] * (1 - ax) + t.c[y0 * PT + x1] * ax) * (1 - ay) + (t.c[y1 * PT + x0] * (1 - ax) + t.c[y1 * PT + x1] * ax) * ay
}

const FLAT = [154, 160, 166]

/**
 * Bake a poly object for export: tessellated geometry with displacement applied,
 * a NEW per-face UV layout (one atlas tile per block face, no overlap) and the
 * painted materials baked into one albedo + one roughness image. The result
 * needs no shader and no library to look right in any glTF viewer.
 */
export function bakePoly(root: any): { geo: THREE.BufferGeometry; albedo: HTMLCanvasElement; rough: HTMLCanvasElement } {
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
  const b = build(root, true)
  // pass 2 (loose): one vertex per face corner, so every face can own its UV tile
  const L = build(root, false).w
  const nv = L.kid.length
  const P = new Float32Array(L.pos)
  const V = new THREE.Vector3(), Wp = new THREE.Vector3(), N = new THREE.Vector3()
  const lmapD = libMap(u)
  for (let v = 0; v < nv; v++) {
    const k = L.kid[v], o = b.owner[k], fi = L.fid[v]
    if (!u.dispScale) continue
    const pt: PTile | undefined = u.tiles.get(ck(pd.meta[fi].c[0], pd.meta[fi].c[1], pd.meta[fi].c[2]) + '#' + pd.meta[fi].d)
    const fu = L.fuv[v * 2], fv = L.fuv[v * 2 + 1]
    const pk = pt ? tileCov(pt, fu, fv) / 255 : 0, pmi = pk > 0.004 ? lmapD[pt!.m[tileIdx(fu, fv)]] - 1 : -1
    if (o < 0 && pmi < 0) continue
    N.set(b.nrm[k * 3], b.nrm[k * 3 + 1], b.nrm[k * 3 + 2])
    Wp.fromArray(L.pos, v * 3).applyMatrix4(MW)
    const ax = Math.abs(N.x), ay = Math.abs(N.y), az = Math.abs(N.z)
    const du = ax >= ay && ax >= az ? Wp.z : Wp.x
    const dv = ax >= ay && ax >= az ? Wp.y : (ay >= az ? Wp.z : Wp.y)
    let h = o >= 0 ? sample(matLib.cpuH[o], 1, 0, du * tile, dv * tile) / 255 : 0.5
    if (pmi >= 0) h = h * (1 - pk) + pk * sample(matLib.cpuH[pmi], 1, 0, du * tile, dv * tile) / 255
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
    for (let py = 0; py < T; py++) for (let px = 0; px < T; px++) {
      const fu = (px - PAD + 0.5) / S, fv = (py - PAD + 0.5) / S // outside [0,1] = padding (extrapolated)
      let r = FLAT[0], g = FLAT[1], bl = FLAT[2], ro = baseRough
      const pk = ptile ? tileCov(ptile, fu, fv) : 0, ov = pk > 0 ? lmap[ptile!.m[tileIdx(fu, fv)]] - 1 : -1
      if (m >= 0 || ov >= 0) {
        Pw.copy(quadPoint(pd, o, fu, fv)).applyMatrix4(MW)
        const tu = (X === 0 ? Pw.z : Pw.x) * tile, tv = (X === 1 ? Pw.z : Pw.y) * tile
        let rf = 1
        if (m >= 0) {
          r = sample(matLib.cpuA[m], 4, 0, tu, tv); g = sample(matLib.cpuA[m], 4, 1, tu, tv); bl = sample(matLib.cpuA[m], 4, 2, tu, tv)
          rf = sample(matLib.cpuR[m], 1, 0, tu, tv) / 255
        }
        if (ov >= 0) { // masked overlay: same blend as the viewport shader (colour mixed in linear light)
          const k = pk / 255
          if (k > 0) {
            const lin = (c: number) => Math.pow(c / 255, 2.2), enc = (c: number) => 255 * Math.pow(c, 1 / 2.2)
            const r2 = sample(matLib.cpuA[ov], 4, 0, tu, tv), g2 = sample(matLib.cpuA[ov], 4, 1, tu, tv), b2 = sample(matLib.cpuA[ov], 4, 2, tu, tv)
            r = enc(lin(r) * (1 - k) + lin(r2) * k); g = enc(lin(g) * (1 - k) + lin(g2) * k); bl = enc(lin(bl) * (1 - k) + lin(b2) * k)
            rf = rf * (1 - k) + k * sample(matLib.cpuR[ov], 1, 0, tu, tv) / 255
          }
        }
        ro = baseRough * rf
      }
      const di = ((y0 + py) * AW + x0 + px) * 4
      ia.data[di] = r; ia.data[di + 1] = g; ia.data[di + 2] = bl; ia.data[di + 3] = 255
      ir.data[di] = 255; ir.data[di + 1] = Math.round(Math.min(1, ro) * 255); ir.data[di + 2] = 0; ir.data[di + 3] = 255 // glTF: G = roughness, B = metalness
    }
  }
  ga.putImageData(ia, 0, 0); gr.putImageData(ir, 0, 0)

  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(outP, 3))
  geo.setAttribute('normal', new THREE.BufferAttribute(outN, 3))
  geo.setAttribute('uv', new THREE.BufferAttribute(outUV, 2))
  if (outIdx) geo.setIndex(outIdx)
  return { geo, albedo: ca, rough: cr }
}
