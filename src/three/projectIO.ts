import * as THREE from 'three'
import JSZip from 'jszip'
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js'
import { setStatus, store } from '../state'
import { addImage, addModel } from './loaders'
import { capturePose, applyPose } from './boneEditor'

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
    const fn = saved[u.key] || (saved[u.key] = u.img ? 'models/' + i + '_' + u.img.name.replace(/[^\w.-]/g, '_') : 'models/' + i + '.glb')
    if (!z.file(fn)) z.file(fn, u.img || u.buf)
    P.models.push({
      file: fn, img: !!u.img, it: u.img ? u.img.type : '', name: u.name,
      p: r.position.toArray(), q: r.quaternion.toArray(), s: r.scale.toArray(),
      ip: m.position.toArray(), is: m.scale.toArray(),
      mode: u.mode || 'pbr', cast: u.cast, mip: u.mip,
      pose: capturePose(r),
    })
  })
  e.lgt.forEach(c => P.lights.push({
    t: c.userData.ltype, p: c.position.toArray(), q: c.quaternion.toArray(),
    c: c.color.getHex(), i: c.userData.off ? c.userData.I : c.intensity, d: c.distance || 0, a: c.angle || 0,
  }))
  if (e.envSrc) { z.file('env/' + e.envSrc.name, e.envSrc); P.env = 'env/' + e.envSrc.name }
  const g = store.global
  P.g = { mode: e.mode, wire: g.wire, grid: g.grid, shadow: g.shadow, am: g.am, en: g.en, ex: g.ex, bg: g.bg, bgenv: g.bgenv, tool: e.tool }
  P.cam = { p: (e.camMode ? e.viewCam.p : e.camera.position).toArray(), t: (e.camMode ? e.viewCam.t : e.controls.target).toArray() }
  const shc = e.camMode ? { p: e.camera.position, t: e.controls.target, f: e.fTarget, lens: +store.lens, blur: +store.blur } : e.shot
  P.shot = shc && { p: shc.p.toArray(), t: shc.t.toArray(), f: shc.f, lens: shc.lens, blur: shc.blur }
  z.file('project.json', JSON.stringify(P))
  await dl(await z.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 6 } }), 'project.zip')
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
    const u8 = await z.file(m.file).async('uint8array')
    await (m.img ? addImageIO : addModelIO)(e, m, u8)
  }
  P.lights.forEach((l: any) => {
    e.addLight(l.t, new THREE.Vector3(), true)
    const c = e.lgt[e.lgt.length - 1]
    c.position.fromArray(l.p)
    c.quaternion.fromArray(l.q)
    c.color.setHex(l.c)
    c.intensity = l.i
    c.distance = l.d
    if (l.t === 'spot') c.angle = l.a
  })
  const g = P.g
  e.mode = g.mode
  store.selMode = mode_ui(g.mode)
  store.global.wire = g.wire
  store.global.grid = g.grid
  e.grid.visible = g.grid
  if (g.shadow != null) store.global.shadow = g.shadow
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
function addModelIO(e: any, m: any, u8: Uint8Array) {
  return addModel(e, new File([u8 as any], m.name + '.glb'), new THREE.Vector3(), {
    p: m.p, q: m.q, s: m.s, ip: m.ip, is: m.is, name: m.name, mode: m.mode, cast: m.cast, mip: m.mip, key: m.file,
  })
}
function addImageIO(e: any, m: any, u8: Uint8Array) {
  return addImage(e, new File([u8 as any], m.file.split('/').pop().replace(/^\d+_/, ''), { type: m.it || 'image/png' }), new THREE.Vector3(), {
    p: m.p, q: m.q, s: m.s, ip: m.ip, is: m.is, name: m.name, mode: m.mode, cast: m.cast, mip: m.mip, key: m.file,
  })
}

export function exportGLB(e: any) {
  if (!e.objs.length && !e.lgt.length) return setStatus('Nothing to export')
  e.tc.detach()
  const s = e.sel
  e.meshes().forEach((o: any) => (o.material = o.userData.orig))
  const xl = e.lgt.map((c: any, i: number) => {
    const t = c.userData.ltype, I = c.userData.off ? c.userData.I : c.intensity
    const n: any = t === 'point' ? new THREE.PointLight(c.color, I, c.distance)
      : t === 'spot' ? new THREE.SpotLight(c.color, I, c.distance, c.angle, c.penumbra)
      : new THREE.DirectionalLight(c.color, I)
    n.name = t + ' light ' + (i + 1)
    n.decay = 2
    n.position.copy(c.position)
    n.quaternion.copy(c.quaternion)
    if (n.target) { n.add(n.target); n.target.position.set(0, 0, -1) }
    return n
  })
  new (GLTFExporter as any)().parse([...e.objs, ...xl], (res: any) => {
    e.applyAll()
    s && e.att()
    save(res, 'scene.glb')
  }, { binary: true, onlyVisible: true })
}

// store holds the display mode for the *selected* object; project mode is global
function mode_ui(m: string) { return m }
