import * as THREE from 'three'
import JSZip from 'jszip'
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js'
import { setStatus, store } from '../state'
import { addImage, addModel } from './loaders'
import { capturePose, applyPose } from './boneEditor'
import * as polyKit from './polyKit'

/**
 * Project save / load (.zip with project.json + models + env) and scene
 * export to .glb. Ported 1:1 from the original app.
 */

export interface IOCtx {
  objs: any[]
  lgt: any[]
  mode: string
  envSrc: File | null
  camera: any
  controls: any
  grid: any
  camMode: boolean
  viewCam: any
  shot: any
  fTarget: number
  tool: string
  meshes(): any[]
  applyAll(): void
  lights(): void
  select(r: any): void
  setTool(t: string): void
  remove(r: any): void
  addLight(type: string, pos: THREE.Vector3, quiet?: boolean): void
  setHidden(r: any, v: boolean): void
  setEnv(file: File): void
  toggleCam(): void
  setLights(v: boolean): void
  setShot(s: any): void
  resetHistory(): void
  camToggle?: undefined
}

/** Browser download; the claude.ai hook is preserved from the original. */
async function dl(data: any, filename: string) {
  const c = (window as any).claude && await (window as any).claude.use('downloads').catch(() => null)
  if (c) {
    try { await c.save({ filename, data }); setStatus('Saved ' + filename) }
    catch (e: any) { setStatus('Save: ' + (e.code || e)) }
  } else {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([data]))
    a.download = filename
    a.click()
    setStatus('Saved ' + filename)
  }
}

async function save(buf: any, name: string) {
  const c = (window as any).claude && await (window as any).claude.use('downloads').catch(() => null)
  if (c) {
    // claude.ai blocks .glb saves, so wrap in a zip
    const z = new JSZip()
    z.file(name, buf)
    const data = await z.generateAsync({ type: 'uint8array' })
    try { await c.save({ filename: name.replace('.glb', '.zip'), data }); setStatus('Saved zip with ' + name) }
    catch (e: any) { setStatus('Save: ' + (e.code || e)) }
  } else {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([buf]))
    a.download = name
    a.click()
    setStatus('Exported ' + name)
  }
}

export async function saveProject(e: IOCtx) {
  const z = new JSZip(), P: any = { v: 1, models: [], lights: [], env: null }, saved: any = {}
  e.objs.forEach((r: any, i) => {
    const u = r.userData, m = r.children[0]
    // poly objects: topology + params + painted material names as JSON (maps live in materials.3dmat)
    if (u.poly) {
      const fn = 'models/' + i + '.poly.json'
      z.file(fn, polyKit.polyToJSON(r))
      const entry: any = {
        file: fn, poly: true, name: u.name,
        p: r.position.toArray(), q: r.quaternion.toArray(), s: r.scale.toArray(),
        ip: [0, 0, 0], is: [1, 1, 1], mode: u.mode || 'pbr', cast: u.cast ?? true, mip: true,
        hidden: !!u.hidden,
      }
      P.models.push(entry)
      return
    }
    const fn = saved[u.key] || (saved[u.key] = u.img ? 'models/' + i + '_' + u.img.name.replace(/[^\w.-]/g, '_') : 'models/' + i + '.glb')
    if (!z.file(fn)) z.file(fn, u.img || u.buf)
    P.models.push({
      file: fn, img: !!u.img, it: u.img ? u.img.type : '', name: u.name,
      p: r.position.toArray(), q: r.quaternion.toArray(), s: r.scale.toArray(),
      ip: m.position.toArray(), is: m.scale.toArray(),
      mode: u.mode || 'pbr', cast: u.cast, mip: u.mip,
      hidden: !!u.hidden,
      mat: matOf(r), // PBR slider state (rough/metal/emission) lives on the orig materials
      pose: capturePose(r),
    })
  })
  e.lgt.forEach(c => P.lights.push({
    t: c.userData.ltype, p: c.position.toArray(), q: c.quaternion.toArray(),
    c: c.color.getHex(), i: c.userData.off ? c.userData.I : c.intensity, d: c.distance || 0, a: c.angle || 0,
    pn: c.penumbra || 0, cs: c.userData.cast !== false, h: !!c.userData.hidden,
  }))
  if (e.envSrc) { z.file('env/' + e.envSrc.name, e.envSrc); P.env = 'env/' + e.envSrc.name }
  const g = store.global
  P.g = { mode: e.mode, wire: g.wire, grid: g.grid, shadow: g.shadow, sd: g.shadowDist, am: g.am, en: g.en, ex: g.ex, bg: g.bg, bgenv: g.bgenv, tool: e.tool, snap: g.snap, tu: store.tu }
  P.cam = { p: (e.camMode ? e.viewCam.p : e.camera.position).toArray(), t: (e.camMode ? e.viewCam.t : e.controls.target).toArray() }
  const shc = e.camMode ? { p: e.camera.position, t: e.controls.target, f: e.fTarget, lens: +store.lens, blur: +store.blur } : e.shot
  P.shot = shc && { p: shc.p.toArray(), t: shc.t.toArray(), f: shc.f, lens: shc.lens, blur: shc.blur }
  z.file('project.json', JSON.stringify(P))
  await dl(await z.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 6 } }), '3dcraft.zip')
  ;(e as any).history.dirty = false
}

export async function loadProject(e: IOCtx, file: File) {
  const z = await JSZip.loadAsync(file)
  const j = z.file('project.json')
  if (!j) return setStatus('Not a project zip')
  const P = JSON.parse(await j.async('string'))
  if (e.camMode) e.toggleCam()
  e.setLights(true)
  ;[...e.objs].forEach(x => e.remove(x))
  ;[...e.lgt].forEach(x => e.remove(x))
  for (const m of P.models) {
    if (m.poly) { await addPolyIO(e, m, z); continue }
    const u8 = await z.file(m.file).async('uint8array')
    await (m.img ? addImageIO : addModelIO)(e, m, u8)
    if (m.mat) applyMat(e.objs[e.objs.length - 1], m.mat) // restore PBR slider state
  }
  P.lights.forEach((l: any) => {
    e.addLight(l.t, new THREE.Vector3(), true)
    const c = e.lgt[e.lgt.length - 1]
    c.position.fromArray(l.p)
    c.quaternion.fromArray(l.q)
    c.color.setHex(l.c)
    c.intensity = l.i
    c.distance = l.d
    if (l.t === 'spot') { c.angle = l.a; if (l.pn) c.penumbra = l.pn }
    c.userData.cast = l.cs ?? (l.t !== 'point') // e.lights() below derives castShadow from it
    if (l.h) e.setHidden(c, true) // gizmo-only: the light itself keeps illuminating
  })
  const g = P.g
  e.mode = g.mode
  store.selMode = mode_ui(g.mode)
  store.global.wire = g.wire
  store.global.grid = g.grid
  e.grid.visible = g.grid
  if (g.shadow != null) store.global.shadow = g.shadow
  if (g.snap != null) store.global.snap = g.snap
  store.global.shadowDist = +g.sd || 0
  if (g.tu) store.tu = g.tu
  store.global.am = g.am; store.global.en = g.en; store.global.ex = g.ex; store.global.bg = g.bg
  store.global.bgenv = g.bgenv
  if (P.env) {
    const b = await z.file(P.env).async('uint8array')
    e.setEnv(new File([b as any], P.env.split('/').pop()))
  }
  // restore bone poses (objs are pushed in P.models order during the load loop)
  P.models.forEach((m: any, i: number) => { if (m.pose && e.objs[i]) applyPose(e.objs[i], m.pose) })
  e.applyAll(); e.lights(); e.select(null); e.setTool(g.tool || 'translate')
  e.camera.position.fromArray(P.cam.p)
  e.controls.target.fromArray(P.cam.t)
  e.controls.update()
  e.setShot(P.shot ? { p: new THREE.Vector3().fromArray(P.shot.p), t: new THREE.Vector3().fromArray(P.shot.t), f: P.shot.f, lens: P.shot.lens, blur: P.shot.blur } : null)
  e.resetHistory()
  setStatus('Project loaded')
}

// restore helpers — feed the saved state back through the normal importers

/** Snapshot of the PBR slider state of one object (read from its first orig material). */
function matOf(r: any) {
  let f: any = null
  r.traverse((o: any) => { if (!f && o.isMesh && o.userData.orig) f = Array.isArray(o.userData.orig) ? o.userData.orig[0] : o.userData.orig })
  if (!f) return undefined
  return {
    r: +(f.roughness ?? 0.8).toFixed(3), m: +(f.metalness ?? 0).toFixed(3),
    ec: f.emissive ? '#' + f.emissive.getHexString() : '#000000', ei: +(f.emissiveIntensity ?? 1).toFixed(3),
  }
}

/** Reapply saved PBR slider values to every orig material of a restored object. */
function applyMat(r: any, d: any) {
  if (!r) return
  r.traverse((o: any) => {
    if (!o.isMesh || !o.userData.orig) return
    ;(Array.isArray(o.userData.orig) ? o.userData.orig : [o.userData.orig]).forEach((mt: any) => {
      if (d.r != null) mt.roughness = d.r
      if (d.m != null) mt.metalness = d.m
      if (d.ec != null && mt.emissive) mt.emissive.set(d.ec)
      if (d.ei != null && mt.emissive) mt.emissiveIntensity = d.ei
    })
  })
}

async function addPolyIO(e: any, m: any, z: any) {
  const d = JSON.parse(await z.file(m.file).async('string'))
  const root = polyKit.makeCube(new THREE.Vector3())
  root.userData.name = m.name
  root.userData.cast = m.cast ?? true
  root.userData.mode = m.mode || 'pbr'
  root.position.fromArray(m.p); root.quaternion.fromArray(m.q); root.scale.fromArray(m.s)
  polyKit.deserializePoly(root, d)
  if (m.hidden) { root.userData.hidden = true; root.visible = false }
  e.scene.add(root); e.objs.push(root)
  e.applyAll()
  store.hint = false
  if (e.objs.length === 1) e.frame(root)
}
function addModelIO(e: any, m: any, u8: Uint8Array) {
  return addModel(e, new File([u8 as any], m.name + '.glb'), new THREE.Vector3(), {
    p: m.p, q: m.q, s: m.s, ip: m.ip, is: m.is, name: m.name, mode: m.mode, cast: m.cast, mip: m.mip, key: m.file,
    hidden: m.hidden,
  })
}
function addImageIO(e: any, m: any, u8: Uint8Array) {
  return addImage(e, new File([u8 as any], m.file.split('/').pop().replace(/^\d+_/, ''), { type: m.it || 'image/png' }), new THREE.Vector3(), {
    p: m.p, q: m.q, s: m.s, ip: m.ip, is: m.is, name: m.name, mode: m.mode, cast: m.cast, mip: m.mip, key: m.file,
    hidden: m.hidden,
  })
}

const tick = () => new Promise<void>(r => setTimeout(r, 30))

/**
 * Export the SELECTED object only (nothing selected = whole scene).
 *  - poly objects are baked: displaced geometry, new per-face UVs, painted
 *    materials baked into one albedo + one roughness texture
 *  - imported models are written back at their ORIGINAL file size (the
 *    import-time fit-to-2-units scale is divided out)
 */
export async function exportGLB(e: any) {
  const sel = e.sel && !e.sel.isLight ? e.sel : null
  const targets: any[] = sel ? [sel] : e.objs
  if (!targets.length && !(sel === null && e.lgt.length)) return setStatus('Nothing to export')
  setStatus('Exporting…')
  await tick()
  e.tc.detach()
  const restore: (() => void)[] = []
  const nodes: any[] = []
  try {
    for (const r of targets) {
      // GLTFExporter skips invisible nodes: a hidden object explicitly selected
      // for export is shown to the exporter and re-hidden afterwards
      if (!r.visible) { r.visible = true; restore.push(() => { r.visible = false }) }
      if (r.userData.poly) {
        const { geo, albedo, rough, normal } = polyKit.bakePoly(r)
        const tex = (c: HTMLCanvasElement) => {
          const t = new THREE.CanvasTexture(c)
          t.flipY = false          // UVs are written in glTF convention (v runs down the image)
          t.format = THREE.RGBFormat // → exported as JPEG
          t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping
          return t
        }
        const ta = tex(albedo); ta.encoding = THREE.sRGBEncoding
        const mat = new THREE.MeshStandardMaterial({ map: ta, roughnessMap: tex(rough), roughness: 1, metalness: 0 })
        if (normal) {
          const tn = tex(normal)
          tn.format = THREE.RGBAFormat // PNG: JPEG artefacts would show in a normal map
          mat.normalMap = tn
        }
        const mesh = new THREE.Mesh(geo, mat)
        mesh.name = r.userData.name
        const g = new THREE.Group()
        g.name = r.userData.name
        g.add(mesh)
        g.position.copy(r.position); g.quaternion.copy(r.quaternion); g.scale.copy(r.scale)
        nodes.push(g)
        continue
      }
      // swap in the original PBR materials, restore afterwards
      const swapped: [any, any][] = []
      r.traverse((o: any) => { if (o.isMesh && o.userData.orig) { swapped.push([o, o.material]); o.material = o.userData.orig } })
      restore.push(() => swapped.forEach(([o, m]) => (o.material = m)))
      const k = r.userData.normK
      if (k && k !== 1) {
        const m = r.children[0], sc = m.scale.clone(), ps = m.position.clone()
        m.scale.multiplyScalar(1 / k); m.position.multiplyScalar(1 / k)
        restore.push(() => { m.scale.copy(sc); m.position.copy(ps) })
      }
      nodes.push(r)
    }
    if (!sel) {
      e.lgt.forEach((c: any, i: number) => {
        const t = c.userData.ltype, I = c.userData.off ? c.userData.I : c.intensity
        const n: any = t === 'point' ? new THREE.PointLight(c.color, I, c.distance)
          : t === 'spot' ? new THREE.SpotLight(c.color, I, c.distance, c.angle, c.penumbra)
          : new THREE.DirectionalLight(c.color, I)
        n.name = t + ' light ' + (i + 1)
        n.decay = 2
        n.position.copy(c.position)
        n.quaternion.copy(c.quaternion)
        if (n.target) { n.add(n.target); n.target.position.set(0, 0, -1) }
        nodes.push(n)
      })
    }
    const name = (sel ? String(sel.userData.name || 'model').replace(/[^\w.-]/g, '_') : '3dcraft_scene') + '.glb'
    await new Promise<void>((res, rej) =>
      new (GLTFExporter as any)().parse(nodes, (out: any) => { save(out, name).then(res, rej) }, { binary: true, onlyVisible: true }))
  } catch (err: any) {
    setStatus('Export failed: ' + (err && err.message || err))
  } finally {
    restore.forEach(f => f())
    e.applyAll()
    sel && e.att()
  }
}

// store holds the display mode for the *selected* object; project mode is global
function mode_ui(m: string) { return m }
