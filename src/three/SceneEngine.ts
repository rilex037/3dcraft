import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js'
import { RGBELoader } from 'three/examples/jsm/loaders/RGBELoader.js'
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js'
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js'
import { BokehPass } from 'three/examples/jsm/postprocessing/BokehPass.js'
import { store, setStatus, Tool, LightType } from '../state'
import { conv, mats, setMip, countTris } from './materials'
import { addModel, addImage, makeGLTFLoader } from './loaders'
import { History } from './history'
import { BoneEditor } from './boneEditor'
import { saveProject, loadProject, exportGLB } from './projectIO'

/**
 * The three.js engine. Owns the renderer, scene graph, gizmos, picking,
 * undo/redo wiring, camera mode and the render loop. The Vue components talk
 * to it through the exported engine singleton; it writes UI state back into
 * the reactive store.
 */
export class SceneEngine {
  renderer: any
  cv!: HTMLCanvasElement
  scene: any
  camera: any
  controls: any
  tc: any
  composer: any
  bokeh: any
  grid: any
  sbox: any
  amb: any
  pm: any
  envTex: any = null
  loader: any

  objs: any[] = []
  lgt: any[] = []
  sel: any = null
  mode = 'pbr'
  envSrc: File | null = null

  tool: Tool = 'translate'
  camMode = false
  shot: any = null
  viewCam: any = null
  fTarget = 5
  fCur = 5
  lightsOn = true

  history!: History
  boneEditor!: BoneEditor
  dirty = false

  private pivot = new THREE.Object3D()
  private q0 = new THREE.Quaternion()
  private ray = new THREE.Raycaster()
  private ndc = new THREE.Vector2()
  private dn: number[] | null = null
  private gz = false
  private cl: any = null
  private tcur: any = null
  private tsz = new THREE.Vector3()
  private sh: any = null // stats cache
  private wrap: HTMLElement

  constructor(wrap: HTMLElement) {
    this.wrap = wrap
    this.history = new History(this as any)

    this.renderer = new THREE.WebGLRenderer({ antialias: true })
    this.renderer.outputEncoding = THREE.sRGBEncoding
    this.renderer.shadowMap.enabled = true
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
    wrap.appendChild(this.renderer.domElement)
    this.cv = this.renderer.domElement

    this.scene = new THREE.Scene()
    this.camera = new THREE.PerspectiveCamera(45, 1, 0.05, 2000)
    this.camera.position.set(4, 3, 6)

    this.controls = new OrbitControls(this.camera, this.cv)
    this.controls.enableDamping = false
    this.controls.zoomSpeed = 1.5

    // Maya style: camera only moves with Alt held
    this.cv.addEventListener('pointerdown', e => {
      const o = e.altKey, M = THREE.MOUSE
      this.controls.mouseButtons = { LEFT: o ? M.ROTATE : -1, MIDDLE: o ? M.PAN : -1, RIGHT: o ? M.DOLLY : -1 }
    }, true)

    this.tc = new TransformControls(this.camera, this.cv)
    this.tc.setSize(1.3)
    this.tc.setSpace('world')

    // r128 draws move/rotate gizmos in local orientation; drive an unrotated
    // pivot instead so they stay world-aligned
    this.scene.add(this.pivot)

    this.initComposer()
    this.initHelpers()
    this.initEnv()
    this.initEvents()
    this.bindTransformControls()
    this.boneEditor = new BoneEditor(this)

    this.resize()
    this.lights()
    this.history.commit()

    const loop = () => {
      requestAnimationFrame(loop)
      this.boneEditor.update()
      this.updStats()
      if (this.sel && !this.camMode) this.refreshT()
      if (this.sel && !this.tc.dragging) {
        this.pivot.position.copy(this.sel.position)
        this.pivot.quaternion.identity()
        this.pivot.scale.set(1, 1, 1)
      }
      if (this.sel && !this.sel.isLight) this.sbox.setFromObject(this.sel)
      this.controls.update()
      if (this.camMode) { this.dofStep(); this.composer.render() } else this.renderer.render(this.scene, this.camera)
    }
    loop()
  }

  // ---------- setup ----------

  private initComposer() {
    // camera mode: depth of field via bokeh pass, tone mapping and sRGB in a final pass
    this.composer = new EffectComposer(this.renderer, new THREE.WebGLRenderTarget(2, 2, { type: THREE.HalfFloatType, encoding: THREE.sRGBEncoding }))
    this.composer.setPixelRatio(this.renderer.getPixelRatio())
    this.composer.addPass(new RenderPass(this.scene, this.camera))
    this.bokeh = new BokehPass(this.scene, this.camera, { focus: 5, aperture: 0.003, maxblur: 0.02 })
    const br = this.bokeh.render.bind(this.bokeh)
    this.bokeh.render = (...a: any[]) => { const b = this.scene.background; this.scene.background = null; br(...a); this.scene.background = b }
    this.composer.addPass(this.bokeh)
  }

  private initHelpers() {
    this.grid = new THREE.GridHelper(20, 20, 0x888888, 0x555555)
    this.scene.add(this.grid)
    this.sbox = new THREE.BoxHelper(new THREE.Object3D(), 0xffaa00)
    this.sbox.visible = false
    this.scene.add(this.sbox)

    // NOTE: no invisible ShadowMaterial catcher floor here. The original app
    // had a 200×200 catcher 2 mm above the ground, which (a) drew a duplicate
    // offset shadow on top of the one real geometry already receives, and
    // (b) drew shadow blobs on the void beyond the ground's edge. Imported
    // meshes all get receiveShadow=true in applyAll(), so shadows land on
    // actual geometry only.
    this.amb = new THREE.AmbientLight(0xffffff, 0.4)
    this.scene.add(this.amb)
  }

  private initEnv() {
    this.pm = new THREE.PMREMGenerator(this.renderer)
    // default studio-ish gradient environment
    const c = document.createElement('canvas')
    c.width = 512; c.height = 256
    const g = c.getContext('2d')!
    const gr = g.createLinearGradient(0, 0, 0, 256)
    gr.addColorStop(0, '#fff'); gr.addColorStop(.5, '#b8bcc4'); gr.addColorStop(1, '#50525a')
    g.fillStyle = gr; g.fillRect(0, 0, 512, 256)
    g.fillStyle = '#fff'; g.fillRect(60, 30, 80, 50); g.fillRect(330, 40, 100, 40)
    const t = new THREE.CanvasTexture(c)
    t.encoding = THREE.sRGBEncoding
    t.mapping = THREE.EquirectangularReflectionMapping
    this.scene.environment = this.pm.fromEquirectangular(t).texture

    this.loader = makeGLTFLoader()
  }

  private bindTransformControls() {
    this.tc.addEventListener('dragging-changed', (e: any) => {
      this.controls.enabled = !e.value
      if (e.value && this.sel) this.q0.copy(this.sel.quaternion)
      if (!e.value) {
        const c = this.cl
        this.cl = null
        this.commit()
        if (c && (!c.p.equals(c.r.position) || !c.q.equals(c.r.quaternion) || !c.s.equals(c.r.scale)))
          this.cloneObj(c.r, c).then(() => this.select(c.r))
      }
    })
    this.tc.addEventListener('objectChange', () => {
      if (!this.sel || this.tc.object !== this.pivot) return
      if (this.tc.mode === 'translate') this.sel.position.copy(this.pivot.position)
      else if (this.tc.mode === 'rotate') this.sel.quaternion.copy(this.pivot.quaternion).multiply(this.q0)
    })
    this.scene.add(this.tc)
  }

  private initEvents() {
    // shift+drag on the gizmo = clone
    this.cv.addEventListener('pointerdown', e => {
      this.cl = (e.shiftKey && this.tc.axis && this.sel && !this.sel.isLight)
        ? { r: this.sel, p: this.sel.position.clone(), q: this.sel.quaternion.clone(), s: this.sel.scale.clone() }
        : null
    }, true)

    this.cv.addEventListener('pointerdown', e => { this.dn = [e.clientX, e.clientY]; this.gz = this.tc.axis != null }, true)
    this.cv.addEventListener('pointerup', e => {
      // a bone drag owns this click — don't re-select the model under it
      if (this.boneEditor.active && (this.boneEditor.dragging || this.boneEditor.clicked)) { this.dn = null; return }
      if (!this.dn || e.altKey || Math.hypot(e.clientX - this.dn[0], e.clientY - this.dn[1]) > 4 || this.gz) return
      if (this.camMode) { this.focusAt(e); return }
      const h = this.hit(e)
      let r: any = h && h.object
      while (r && r.parent !== this.scene) r = r.parent
      this.select(r || null)
    })

    addEventListener('dragover', e => { e.preventDefault(); document.body.classList.add('drag') })
    addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('drag') })
    addEventListener('drop', e => {
      e.preventDefault()
      document.body.classList.remove('drag')
      this.importFiles(e.dataTransfer!.files, this.dropPoint(e as unknown as PointerEvent))
    })

    this.cv.addEventListener('pointerdown', () => { window.focus(); document.activeElement && (document.activeElement as HTMLElement).blur() })
    const unstick = () => { this.dn = null; this.gz = false; if (this.tc.dragging) this.tc.dragging = false; this.tc.axis = null; this.controls.enabled = true; this.att() }
    addEventListener('blur', unstick)
    document.addEventListener('visibilitychange', unstick)
    this.cv.addEventListener('pointercancel', unstick)

    addEventListener('keyup', e => { if (e.key === 'Alt') e.preventDefault() })
    addEventListener('keydown', e => this.onKeyDown(e))
    // X = snapping while held
    const snapOn = (v: boolean) => {
      this.tc.setTranslationSnap(v ? 5 : null)
      this.tc.setRotationSnap(v ? THREE.MathUtils.degToRad(5) : null)
      this.tc.setScaleSnap(v ? .5 : null)
    }
    addEventListener('keydown', e => {
      if ((e.target as HTMLElement).matches && (e.target as HTMLElement).matches('input[type=number],input[type=text]')) return
      if (e.key.toLowerCase() === 'x' && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey) { snapOn(true); setStatus('Snap: move 5, rotate 5°, scale 0.5') }
    })
    addEventListener('keyup', e => { if (e.key.toLowerCase() === 'x') snapOn(false) })
    addEventListener('blur', () => snapOn(false))

    addEventListener('beforeunload', e => {
      if (this.history.dirty && (this.objs.length || this.lgt.length)) { e.preventDefault(); e.returnValue = '' }
    })

    new ResizeObserver(() => this.resize()).observe(this.wrap)
  }

  private onKeyDown(e: KeyboardEvent) {
    if ((e.target as HTMLElement).matches && (e.target as HTMLElement).matches('input[type=number],input[type=text]')) return
    if (e.ctrlKey || e.metaKey) {
      const z = e.key.toLowerCase()
      if (z === 'd') { e.preventDefault(); if (this.sel) this.sel.isLight ? this.cloneLight(this.sel) : this.cloneObj(this.sel) }
      else if (z === 'z') { e.preventDefault(); e.shiftKey ? this.redo() : this.undo() }
      else if (z === 'y') { e.preventDefault(); this.redo() }
      return
    }
    const k = e.key.toLowerCase()
    if (this.camMode) { if (k === 'escape') this.toggleCam(); return }
    if (k === 'q') this.setTool('select')
    else if (k === 'w') this.setTool('translate')
    else if (k === 'e') this.setTool('rotate')
    else if (k === 'r') this.setTool('scale')
    else if (k === 'f') this.frame(this.sel)
    else if (k === 'delete' || k === 'backspace') { if (this.sel) { this.remove(this.sel); this.commit() } }
    else if (k === 'escape') this.select(null)
  }

  // ---------- helpers exposed to modules ----------

  get _wrap() { return this.wrap }
  selRevealHint() { store.hint = !this.objs.length }
  commit() { this.history.commit() }
  resetHistory() { this.history.reset() }

  // ---------- selection ----------

  att() {
    if (!this.sel || this.tool === 'select') return
    this.tc.attach(this.tool === 'scale' ? this.sel : this.pivot)
  }

  select(r: any) {
    this.sel = r
    store.tboxVisible = !!r
    store.tfRev++; store.tfForce = true
    if (r) {
      store.trsVisible = store.trzVisible = !r.isLight
    }
    r ? this.att() : this.tc.detach()
    if (r && this.tool === 'select') this.tc.visible = false
    const L = !!r && r.isLight
    this.sbox.visible = !!r && !L
    store.selboxVisible = !!r && !L
    // bone posing is only offered for skinned models; deactivate on deselect
    store.boneEdit.available = !!r && !L && BoneEditor.hasSkin(r)
    if (!store.boneEdit.available && store.boneEdit.active) this.boneEditor.setActive(false)
    this.syncL()
    if (!r || L) return
    const u = r.userData
    store.selName = u.name
    store.selCast = u.cast ?? !u.img
    store.selMip = u.mip ?? true
    store.selMode = u.mode || 'pbr'
  }

  remove(r: any) {
    if (r.isLight) {
      const j = this.lgt.indexOf(r)
      if (j >= 0) {
        if (r === this.sel) this.select(null)
        this.scene.remove(r)
        this.lgt.splice(j, 1)
      }
      return
    }
    const i = this.objs.indexOf(r)
    if (i < 0) return
    if (r === this.sel) this.select(null)
    this.scene.remove(r)
    this.objs.splice(i, 1)
    store.hint = !this.objs.length
  }

  // ---------- scene-wide apply ----------

  meshes() {
    const a: any[] = []
    this.objs.forEach(r => r.traverse((o: any) => o.isMesh && a.push(o)))
    return a
  }

  applyAll() {
    const wire = store.global.wire, en = +store.global.en
    this.meshes().forEach(o => {
      o.castShadow = o.userData.root.userData.cast ?? !o.userData.root.userData.img
      o.receiveShadow = true
      const md = o.userData.root.userData.mode || 'pbr', c = o.userData.c || (o.userData.c = { pbr: o.userData.orig })
      if (!c[md]) c[md] = Array.isArray(c.pbr) ? c.pbr.map((m: any) => conv(m, o, md)) : conv(c.pbr, o, md)
      o.material = c[md]
      mats(o.material).forEach((m: any) => { m.wireframe = wire; if (md === 'pbr') m.envMapIntensity = en; m.needsUpdate = true })
    })
  }

  lights() {
    const g = store.global
    const sOn = g.shadow
    this.renderer.shadowMap.enabled = sOn
    this.lgt.forEach(c => (c.castShadow = sOn))
    this.amb.intensity = +g.am
    this.renderer.toneMappingExposure = +g.ex
    this.renderer.setClearColor(g.bg)
    this.scene.background = g.bgenv && this.envTex ? this.envTex : null
  }

  // ---------- lights ----------

  setLights(v: boolean) {
    this.lightsOn = v
    this.lgt.forEach(c => {
      if (v) { if (c.userData.off) { c.intensity = c.userData.I; c.userData.off = false } }
      else if (!c.userData.off) { c.userData.I = c.intensity; c.intensity = 0; c.userData.off = true }
    })
    store.global.lightsOn = v
  }

  addLight(type: LightType, pos: THREE.Vector3, quiet?: boolean) {
    if (!this.lightsOn) this.setLights(true)
    const c: any = type === 'point' ? new THREE.PointLight(0xffffff, 1.5, 0)
      : type === 'spot' ? new THREE.SpotLight(0xffffff, 2, 0, Math.PI / 5, .3)
      : new THREE.DirectionalLight(0xffffff, 1.5)
    c.userData.ltype = type
    c.position.copy(pos)
    c.lookAt(0, 0, 0)
    const s = new THREE.Mesh(new THREE.SphereGeometry(.12, 12, 8), new THREE.MeshBasicMaterial({ color: 0xffdd55, toneMapped: false }))
    c.add(s)
    if (c.target) {
      c.add(c.target)
      c.target.position.set(0, 0, -1)
      const l = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 0, -1.5)]), new THREE.LineBasicMaterial({ color: 0xffdd55 }))
      l.raycast = () => {}
      c.add(l)
    }
    c.castShadow = store.global.shadow
    const shd = c.shadow
    shd.bias = -.0005
    shd.normalBias = .02
    if (type === 'directional') {
      shd.mapSize.set(2048, 2048)
      Object.assign(shd.camera, { left: -15, right: 15, top: 15, bottom: -15, near: .5, far: 100 })
      shd.camera.updateProjectionMatrix()
    } else shd.mapSize.set(1024, 1024)
    this.scene.add(c)
    this.lgt.push(c)
    if (!quiet) { this.select(c); this.commit() }
  }

  setLightProp(k: string, v: any) {
    const c = this.sel
    if (!c || !c.isLight) return
    if (!this.lightsOn) this.setLights(true)
    if (k === 'color') c.color.set(v)
    else if (k === 'intensity') c.intensity = +v
    else if (k === 'dist' && c.userData.ltype !== 'directional') c.distance = +v
    else if (k === 'angle' && c.userData.ltype === 'spot') c.angle = +v * Math.PI / 180
    this.syncL()
  }

  syncL() {
    const c = this.sel && this.sel.isLight ? this.sel : null
    store.light = c
      ? {
          type: c.userData.ltype,
          color: '#' + c.color.getHexString(),
          intensity: String(c.intensity),
          dist: String(c.distance || 0),
          angle: String(Math.round((c.angle || 0) * 180 / Math.PI)),
        }
      : null
  }

  // ---------- environment ----------

  setEnv(file: File) {
    this.envSrc = file
    const rd = new FileReader()
    const done = (t: THREE.Texture) => {
      t.mapping = THREE.EquirectangularReflectionMapping
      this.envTex = t
      this.scene.environment = this.pm.fromEquirectangular(t).texture
      this.lights()
      setStatus('Environment: ' + file.name)
    }
    if (/\.hdr$/i.test(file.name)) {
      rd.onload = () => {
        try {
          const d: any = new RGBELoader().setDataType(THREE.FloatType).parse(rd.result as ArrayBuffer)
          const t = new THREE.DataTexture(d.data, d.width, d.height, d.format, d.type)
          t.flipY = !!d.flipY
          t.minFilter = t.magFilter = THREE.LinearFilter
          t.needsUpdate = true
          done(t)
        } catch (e) { setStatus('HDR failed') }
      }
      rd.readAsArrayBuffer(file)
    } else {
      rd.onload = () => new THREE.TextureLoader().load(rd.result as string, t => { t.encoding = THREE.sRGBEncoding; done(t) })
      rd.readAsDataURL(file)
    }
  }

  // ---------- import / duplicates ----------

  importFiles(fs: FileList, p: THREE.Vector3) {
    let i = 0
    const ctx = this as any
    ;[...fs].forEach(f => {
      if (/\.glb$/i.test(f.name)) { const q = p.clone(); q.x += i++ * 2.2; addModel(ctx, f, q) }
      else if (/\.zip$/i.test(f.name)) loadProject(this as any, f)
      else if (/\.hdr$/i.test(f.name)) this.setEnv(f)
      else if (/\.(jpe?g|png|webp|gif|bmp|avif)$/i.test(f.name) || /^image\//.test(f.type)) { const q = p.clone(); q.x += i++ * 2.2; addImage(ctx, f, q) }
    })
  }

  cloneObj(r: any, t?: any) {
    t = t || { p: r.position, q: r.quaternion, s: r.scale }
    const u = r.userData, m = r.children[0], z = new THREE.Vector3()
    const sv = {
      p: t.p.toArray(), q: t.q.toArray(), s: t.s.toArray(),
      ip: m.position.toArray(), is: m.scale.toArray(),
      name: u.name, mode: u.mode || 'pbr', cast: u.cast, mip: u.mip, key: u.key,
    }
    return u.img ? addImage(this as any, u.img, z, sv) : addModel(this as any, new File([u.buf], u.name + '.glb'), z, sv)
  }

  cloneLight(c: any) {
    const t = c.userData.ltype, p = c.position.clone()
    p.x += .5
    this.addLight(t, p, true)
    const n = this.lgt[this.lgt.length - 1]
    n.quaternion.copy(c.quaternion)
    n.color.copy(c.color)
    n.intensity = c.intensity
    if (t !== 'directional') n.distance = c.distance
    if (t === 'spot') { n.angle = c.angle; n.penumbra = c.penumbra }
    this.select(n)
    this.commit()
  }

  // ---------- picking / framing ----------

  hit(e: PointerEvent, l?: any[]) {
    const r = this.cv.getBoundingClientRect()
    this.ndc.set((e.clientX - r.left) / r.width * 2 - 1, -(e.clientY - r.top) / r.height * 2 + 1)
    this.ray.setFromCamera(this.ndc, this.camera)
    return this.ray.intersectObjects(l || [...this.objs, ...this.lgt], true)[0] || null
  }

  dropPoint(e: PointerEvent) {
    const h = this.hit(e, this.objs)
    if (h) return h.point.clone()
    const p = new THREE.Vector3()
    return this.ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), p) || new THREE.Vector3()
  }

  frame(t?: any) {
    const b = new THREE.Box3()
    ;(t ? [t] : this.objs).forEach(o => b.expandByObject(o))
    if (b.isEmpty()) return
    const c = b.getCenter(new THREE.Vector3()), d = Math.max(b.getSize(new THREE.Vector3()).length(), .5)
    const v = this.camera.position.clone().sub(this.controls.target).normalize()
    this.controls.target.copy(c)
    this.camera.position.copy(c).addScaledVector(v, d * 1.3)
    this.controls.update()
  }

  // ---------- transform panel ----------

  private localSize(r: any) {
    const _sb = new THREE.Box3()
    const e = r.rotation.clone()
    r.rotation.set(0, 0, 0)
    r.updateMatrixWorld(true)
    _sb.makeEmpty()
    _sb.setFromObject(r)
    r.rotation.copy(e)
    r.updateMatrixWorld(true)
    return _sb.getSize(new THREE.Vector3())
  }

  /** Nothing here runs heavy work per frame: counts are cached, fields refresh
   *  only when values change. */
  refreshT(force = false) {
    const r = this.sel
    if (!r) return
    const U = +store.tu, p = r.position, e = r.rotation, sc = r.scale
    const cur = [r.id, U, p.x, p.y, p.z, e.x, e.y, e.z, sc.x, sc.y, sc.z]
    if (!force && this.tcur && cur.every((v, i) => v === this.tcur[i])) return
    const rescale = force || !this.tcur || cur[0] !== this.tcur[0] || cur[8] !== this.tcur[8] || cur[9] !== this.tcur[9] || cur[10] !== this.tcur[10]
    this.tcur = cur
    if (!r.isLight && rescale) this.tsz = this.localSize(r)
    const d = { 1: 3, 100: 1, 1000: 0 }[U] ?? 1
    const fix = (v: number, n: number) => (+v.toFixed(n)).toString()
    const AX = ['x', 'y', 'z']
    store.tf.isLight = !!r.isLight
    AX.forEach((a, i) => {
      store.tf.p[i] = fix(p[a] * U, d)
      store.tf.r[i] = fix(e[a] * 180 / Math.PI, 2)
      if (!r.isLight) {
        store.tf.s[i] = fix(sc[a], 3)
        store.tf.z[i] = fix(this.tsz.getComponent(i) * U, d)
      }
    })
    store.tfForce = force
    store.tfRev++
  }

  tEdit(kind: string, i: number, raw: string) {
    const r = this.sel
    if (!r) return
    const v = parseFloat(raw)
    if (!isFinite(v)) { this.refreshT(true); return }
    const U = +store.tu, lock = store.tlock
    if (kind === 'p') r.position[['x', 'y', 'z'][i]] = v / U
    else if (kind === 'r') r.rotation[['x', 'y', 'z'][i]] = v * Math.PI / 180
    else if (!r.isLight) {
      const s = r.scale
      let k: number | null = null
      if (kind === 's') {
        const o = s[['x', 'y', 'z'][i]]
        if (o !== 0 && isFinite(v / o)) k = v / o
        else s[['x', 'y', 'z'][i]] = v
      } else {
        const c = this.tsz.getComponent(i)
        if (v <= 0 || c < 1e-9) { this.refreshT(true); return }
        k = (v / U) / c
      }
      if (k !== null) { if (lock) s.multiplyScalar(k); else s[['x', 'y', 'z'][i]] *= k }
    }
    this.commit()
    this.refreshT(true)
  }

  // ---------- stats ----------

  updStats() {
    let h = this.sel ? this.sel.id : 0
    for (const o of this.objs) h = (h * 31 + o.id) | 0
    if (h === this.sh) return
    this.sh = h
    let t = 0
    for (const o of this.objs) t += countTris(o)
    store.tris = t.toLocaleString()
    const m = !!this.sel && !this.sel.isLight
    store.selTris = m ? countTris(this.sel).toLocaleString() : null
  }

  // ---------- tools ----------

  setTool(m: Tool) {
    this.tool = m
    if (m === 'select') { this.tc.enabled = false; this.tc.visible = false }
    else { this.tc.enabled = true; this.tc.visible = !!this.sel; this.tc.setMode(m); this.tc.setSpace(m === 'scale' ? 'local' : 'world'); this.att() }
    // bone handles own the pointer while posing — keep the gizmo out of the way
    if (this.boneEditor && this.boneEditor.active) { this.tc.enabled = false; this.tc.visible = false }
    store.tool = m
  }

  // ---------- bone posing ----------

  toggleBoneEdit() { this.boneEditor.setActive(!store.boneEdit.active) }

  resetPose() {
    if (this.boneEditor.active) { this.boneEditor.reset(); this.commit() }
  }

  // ---------- camera mode / DOF ----------

  applyLens() { this.camera.setFocalLength(+store.lens) }

  dofStep() {
    this.fCur += (this.fTarget - this.fCur) * .35
    this.bokeh.uniforms.focus.value = this.fCur
    this.bokeh.uniforms.aspect.value = this.camera.aspect
    this.bokeh.uniforms.aperture.value = +store.blur * 0.001
  }

  focusAt(e: PointerEvent) {
    const h = this.hit(e, this.objs)
    if (!h) return
    const d = h.point.clone().sub(this.camera.position).dot(this.camera.getWorldDirection(new THREE.Vector3()))
    if (d > 0) { this.fTarget = d; setStatus('Focus ' + d.toFixed(2)) }
  }

  toggleCam() {
    const showHelpers = (v: boolean) => this.lgt.forEach(c => c.children.forEach((o: any) => { if (o !== c.target) o.visible = v }))
    if (!this.camMode) {
      this.viewCam = { p: this.camera.position.clone(), t: this.controls.target.clone(), n: this.camera.near, f: this.camera.far, fov: this.camera.fov }
      this.select(null)
      this.camMode = true
      if (this.shot) {
        this.camera.position.copy(this.shot.p)
        this.controls.target.copy(this.shot.t)
        this.fTarget = this.fCur = this.shot.f
        store.lens = String(this.shot.lens)
        store.blur = String(this.shot.blur)
      } else this.fTarget = this.fCur = this.camera.position.distanceTo(this.controls.target)
      this.camera.near = .1
      this.camera.far = 300
      this.applyLens()
      this.controls.update()
      this.grid.visible = false
      this.sbox.visible = false
      this.tc.visible = false
      this.tc.enabled = false
      showHelpers(false)
      store.camMode = true
      store.panelVisible = false
      store.dockVisible = false
      store.shotBtnVisible = true
      this.updFrame()
      setStatus('Camera mode')
    } else {
      this.shot = { p: this.camera.position.clone(), t: this.controls.target.clone(), f: this.fTarget, lens: +store.lens, blur: +store.blur }
      this.camMode = false
      this.camera.position.copy(this.viewCam.p)
      this.controls.target.copy(this.viewCam.t)
      this.camera.near = this.viewCam.n
      this.camera.far = this.viewCam.f
      this.camera.fov = this.viewCam.fov
      this.camera.updateProjectionMatrix()
      this.controls.update()
      this.grid.visible = store.global.grid
      showHelpers(true)
      this.setTool(this.tool)
      store.camMode = false
      store.panelVisible = true
      store.dockVisible = true
      store.shotBtnVisible = false
      this.updFrame()
      setStatus('Camera saved')
    }
  }

  /** The dashed 16:9 frame shows exactly what the screenshot contains. */
  updFrame() {
    store.sframe.visible = this.camMode
    if (!this.camMode) return
    const W = this.wrap.clientWidth, H = this.wrap.clientHeight
    const fw = Math.min(W, H * 16 / 9)
    store.sframe.w = fw
    store.sframe.h = (fw * 9) / 16
  }

  grabShot() {
    if (!this.camMode) return
    const W = 1920, H = 1080, vw = this.wrap.clientWidth, vh = this.wrap.clientHeight
    const fh = Math.min(vw, vh * 16 / 9) * 9 / 16, f0 = this.camera.fov
    this.renderer.setPixelRatio(1)
    this.renderer.setSize(W, H, false)
    this.composer.setPixelRatio(1)
    this.composer.setSize(W, H)
    this.camera.aspect = W / H
    this.camera.fov = (2 * Math.atan(Math.tan((f0 * Math.PI) / 360) * fh / vh) * 180) / Math.PI
    this.camera.updateProjectionMatrix()
    this.bokeh.uniforms.aspect.value = this.camera.aspect
    this.bokeh.uniforms.focus.value = this.fCur
    this.bokeh.uniforms.aperture.value = +store.blur * 0.001
    this.composer.render()
    this.cv.toBlob(async b => {
      try {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': b! })])
        setStatus('Screenshot copied to clipboard (1920×1080)')
      } catch (e) {
        const u = URL.createObjectURL(b!), a = document.createElement('a')
        a.href = u
        a.download = 'screenshot.png'
        a.click()
        setTimeout(() => URL.revokeObjectURL(u), 1000)
        setStatus('Clipboard blocked, downloaded PNG instead')
      }
    }, 'image/png')
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
    this.composer.setPixelRatio(this.renderer.getPixelRatio())
    this.resize()
  }

  // ---------- io (called from components) ----------

  ioSaveProject() { return saveProject(this as any) }
  ioLoadProject(f: File) { return loadProject(this as any, f) }
  ioExportGLB() { exportGLB(this as any) }
  setShot(s: any) { this.shot = s }

  importFromPicker(files: FileList) {
    this.importFiles(files, new THREE.Vector3(this.objs.length * 2.5, 0, 0))
  }

  undo() { if (this.history.undo()) setStatus('Undo') }
  redo() { if (this.history.redo()) setStatus('Redo') }

  // ---------- resize ----------

  resize() {
    const w = this.wrap.clientWidth, h = this.wrap.clientHeight
    this.renderer.setSize(w, h, false)
    this.camera.aspect = w / h
    if (this.camMode) this.applyLens()
    else this.camera.updateProjectionMatrix()
    this.composer.setSize(w, h)
    this.updFrame()
  }
}
