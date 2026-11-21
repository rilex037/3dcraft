import * as THREE from 'three'
import { watch } from 'vue'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js'
import { RGBELoader } from 'three/examples/jsm/loaders/RGBELoader.js'
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js'
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js'
import { BokehPass } from 'three/examples/jsm/postprocessing/BokehPass.js'
import { store, setStatus, Tool, LightType, OutlinerItem } from '../state'
import { conv, mats, setMip, countTris } from './materials'
import { addModel, addImage, makeGLTFLoader } from './loaders'
import { History } from './history'
import { BoneEditor } from './boneEditor'
import * as polyKit from './polyKit'
import { bakeLight, clearBake, bakeCfg } from './bake'
import { saveProject, loadProject, exportGLB } from './projectIO'
import { loadPack, loadDefaultPack, ensureMats, missingMats } from './matLib'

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
  private facePivot = new THREE.Object3D()
  faceEdit = false
  private stroke: any = null
  private pstroke: any = null
  private rstroke: any = null
  private gstart: any = null
  private sboxes: any[] = []
  /** every selected object / light; `sel` is the primary (last picked) */
  multi: any[] = []
  private fe: any = null
  private q0 = new THREE.Quaternion()
  private ray = new THREE.Raycaster()
  private ndc = new THREE.Vector2()
  private dn: number[] | null = null
  private lastAim: any = null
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
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 1.25))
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
    this.scene.add(this.facePivot)

    this.initComposer()
    this.initHelpers()
    this.initEnv()
    this.initEvents()
    this.flyInit()
    watch(() => store.poly.mat, () => this.ensureUsedMats())
    watch(() => store.poly.paint, v => { if (v) { this.cancelLoopCut(); if (this.faceEdit && store.poly.mode === 'object') this.exitFaceEdit() } })
    loadDefaultPack().then(() => this.refreshMats()).catch(err => setStatus('Materials: ' + err.message))
    this.bindTransformControls()
    this.boneEditor = new BoneEditor(this)

    this.setSnap(true)
    this.resize()
    this.lights()
    this.history.commit()

    const loop = () => {
      requestAnimationFrame(loop)
      this.boneEditor.update()
      this.updStats()
      if (this.sel && !this.camMode) this.refreshT()
      if (this.sel && !this.tc.dragging) {
        if (this.multi.length > 1) {
          this.pivot.position.set(0, 0, 0)
          this.multi.forEach(o => this.pivot.position.add(o.position))
          this.pivot.position.divideScalar(this.multi.length)
        } else this.pivot.position.copy(this.sel.position)
        this.pivot.quaternion.identity()
        this.pivot.scale.set(1, 1, 1)
      }
      if (this.sel && !this.sel.isLight && this.sel.visible) this.sbox.setFromObject(this.sel)
      this.sbox.visible = !!this.sel && !this.sel.isLight && this.sel.visible
      this.updBoxes()
      this.updCoords()
      this.flyStep()
      this.controls.update()
      if (!this.camMode) this.objs.forEach((r: any) => { if (r.userData.poly) { polyKit.autoLod(r, this.camera); const hl = r.userData.polyHighlight; if (hl) hl.visible = !!hl.userData.want && !store.poly.paint } })
      this.fitShadows()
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
      if (this.faceEdit && this.tc.object === this.facePivot) { e.value ? this.faceDragStart() : this.faceDragEnd(); return }
      if (e.value && this.sel) this.q0.copy(this.sel.quaternion)
      if (e.value && this.multi.length > 1) {
        this.gstart = { P: this.pivot.position.clone(), items: this.multi.map(o => ({ o, p: o.position.clone(), q: o.quaternion.clone(), s: o.scale.clone() })) }
      }
      if (!e.value) {
        this.gstart = null
        const c = this.cl
        this.cl = null
        this.commit()
        if (c && (!c.p.equals(c.r.position) || !c.q.equals(c.r.quaternion) || !c.s.equals(c.r.scale)))
          this.cloneObj(c.r, c).then(() => this.select(c.r))
      }
    })
    this.tc.addEventListener('objectChange', () => {
      if (this.faceEdit && this.tc.object === this.facePivot) { this.faceDragMove(); return }
      if (this.multi.length > 1 && this.tc.object === this.pivot && this.gstart) { this.groupDrag(); return }
      if (!this.sel || this.tc.object !== this.pivot) return
      if (this.tc.mode === 'translate') this.sel.position.copy(this.pivot.position)
      else if (this.tc.mode === 'rotate') this.sel.quaternion.copy(this.pivot.quaternion).multiply(this.q0)
    })
    this.scene.add(this.tc)
  }

  private initEvents() {
    // shift+drag on the gizmo = clone
    this.cv.addEventListener('pointerdown', e => {
      this.cl = (e.shiftKey && this.tc.axis && this.sel && !this.sel.isLight && this.multi.length < 2)
        ? { r: this.sel, p: this.sel.position.clone(), q: this.sel.quaternion.clone(), s: this.sel.scale.clone() }
        : null
    }, true)

    // aim raycast: live face highlight while hovering a poly object
    // brush cursor overlay (BrushCursor.vue)
    this.cv.addEventListener('pointermove', e => {
      const on = store.poly.paint && store.polyVisible && !this.camMode && !this.faceEdit && e.pointerType !== 'touch'
      store.brushCursor.show = !!on
      if (on) { store.brushCursor.x = e.clientX; store.brushCursor.y = e.clientY }
    })
    this.cv.addEventListener('pointerleave', () => { store.brushCursor.show = false })
    this.cv.addEventListener('pointermove', e => {
      if (e.pointerType === 'touch') return
      const hit = this.hit(e)
      this.updCursorCoords(hit)
      const r: any = hit && hit.object
      const root = r && r.userData.root
      const cur: any = this.lastAim
      if (cur && cur !== root) { this.clearAim(cur) }
      this.lastAim = root
      if (root && root.userData.poly && root.userData.polyData.faces.length && (root === this.sel || this.multi.includes(root))) {
        const fi = polyKit.triToFace(root, hit!.faceIndex)
        if (fi == null) return
        const u = root.userData, mode = store.poly.mode
        if (this.loopCut && root === this.sel) {
          const lc = polyKit.loopCutAt(root, fi, this.faceMesh(root).worldToLocal(hit!.point.clone()))
          const same = lc && this.loopHit && lc.axis === this.loopHit.axis && lc.k === this.loopHit.k
          if (!same) { this.loopHit = lc; u.polyCut = lc ? polyKit.loopCutLine(root, lc.axis, lc.k) : null; polyKit.updateHighlight(root) }
          return
        }
        if (mode === 'vertex' || mode === 'edge') {
          const c = polyKit.pickComponent(root, mode, fi, this.faceMesh(root).worldToLocal(hit!.point.clone()))
          const id = c ? c.id : null
          if (id !== u.polyAimId) {
            u.polyAimId = id; u.polyAimFor = u.polyData.keys
            u.polyAimV = c && c.v != null ? c.v : null; u.polyAimE = c && c.e ? c.e : null
            polyKit.updateHighlight(root)
          }
        } else if (fi !== u.polyAim) { u.polyAim = fi; polyKit.updateHighlight(root) }
      }
    })

    this.cv.addEventListener('pointerleave', () => {
      const cur: any = this.lastAim
      if (cur && cur.userData.poly) { this.clearAim(cur); if (this.loopCut) this.loopHit = null }
      this.lastAim = null
      store.coords.hasG = false
    })
    this.cv.addEventListener('pointerdown', e => { this.dn = [e.clientX, e.clientY]; this.gz = this.tc.axis != null }, true)

    // loop cut: LMB confirms the previewed cut (nothing else may react to this click)
    this.cv.addEventListener('pointerdown', e => {
      if (!this.loopCut || e.button !== 0 || e.altKey || this.gz) return
      e.stopImmediatePropagation()
      this.dn = null
      this.applyLoopCut()
    }, true)

    // material brush (screen space): LMB paints (Ctrl+LMB erases). The brush is a screen-sized stamp
    // dropped anywhere under the cursor and baked into the block mesh's paint layer.
    this.cv.addEventListener('pointerdown', e => {
      if (e.button !== 0 || e.altKey || e.shiftKey || this.gz || this.camMode || this.faceEdit || !store.poly.paint || this.loopCut) return
      if (this.boneEditor.active) return
      const r: any = this.sel
      if (!r || !r.userData.poly) return
      const rect = this.cv.getBoundingClientRect()
      this.pstroke = { r, erase: e.ctrlKey, acted: false, x: e.clientX - rect.left, y: e.clientY - rect.top, rem: 0 }
      this.dn = null
      try { this.cv.setPointerCapture(e.pointerId) } catch (_) {}
      if (this.stampAt(this.pstroke.x, this.pstroke.y)) this.pstroke.acted = true
    }, true)
    this.cv.addEventListener('pointermove', e => {
      const s = this.pstroke
      if (!s || !(e.buttons & 1)) return
      const rect = this.cv.getBoundingClientRect()
      const nx = e.clientX - rect.left, ny = e.clientY - rect.top
      const dx = nx - s.x, dy = ny - s.y, dist = Math.hypot(dx, dy)
      const spacing = Math.max(2, store.poly.brush * 0.25) // dabs overlap along the stroke
      let pos = spacing - s.rem
      while (pos <= dist) {
        const t = pos / dist
        if (this.stampAt(s.x + dx * t, s.y + dy * t)) s.acted = true
        pos += spacing
      }
      s.rem = dist - (pos - spacing)
      s.x = nx; s.y = ny
    })
    const paintEnd = () => {
      const s = this.pstroke
      if (!s) return
      this.pstroke = null
      if (s.acted) { this.syncPoly(); this.commit() }
    }
    addEventListener('pointerup', paintEnd)
    this.cv.addEventListener('pointercancel', paintEnd)
    addEventListener('blur', paintEnd)

    // face selection: RMB picks (replaces), Shift+RMB toggles, drag with RMB held sweeps more faces
    this.cv.addEventListener('pointerdown', e => {
      const comp = store.poly.mode !== 'object' && e.button === 0 && !store.poly.paint
      if ((e.button !== 2 && !comp) || e.altKey || this.gz || this.camMode || this.boneEditor.active || this.loopCut) return
      const r: any = this.sel
      if (!r || !r.userData.poly) return
      const h = this.hit(e)
      if (!h || h.object.userData.root !== r) return
      const fi = polyKit.triToFace(r, h.faceIndex)
      if (fi == null) return
      const mode = store.poly.mode
      const c = polyKit.pickComponent(r, mode, fi, this.faceMesh(r).worldToLocal(h.point.clone()))
      if (!c) return
      // double-click a component: select its whole loop (Shift = add to the selection)
      const now = performance.now(), lk = this.lastCk
      this.lastCk = { id: c.id, t: now, x: e.clientX, y: e.clientY }
      if (mode !== 'object' && e.button === 0 && lk && lk.id === c.id && now - lk.t < 400 && Math.hypot(e.clientX - lk.x, e.clientY - lk.y) < 6) {
        const cur = polyKit.getCompKeys(r, mode)
        const loop = polyKit.loopSelect(r, mode, fi, this.faceMesh(r).worldToLocal(h.point.clone()), cur.filter(k => k !== c.id).pop() || null)
        polyKit.setCompKeys(r, mode, e.shiftKey ? cur.concat(loop) : loop)
        r.userData.polyAimId = null; r.userData.polyAimV = null; r.userData.polyAimE = null; r.userData.polyAim = null
        r.userData.polyScaleSnap = null
        polyKit.updateHighlight(r); this.syncPoly()
        if (this.tool !== 'select') this.attachComp()
        this.dn = null; this.lastCk = null
        return
      }
      const had = polyKit.getCompKeys(r, mode === 'object' ? 'face' : mode).includes(c.id)
      this.rstroke = { r, mode: e.shiftKey && had ? 'remove' : 'add', acted: true, btn: e.button === 2 ? 2 : 1 }
      this.dn = null
      try { this.cv.setPointerCapture(e.pointerId) } catch (_) {}
      this.compSelect(r, c.id, this.rstroke.mode, !e.shiftKey)
    }, true)
    this.cv.addEventListener('pointermove', e => {
      const s = this.rstroke
      if (!s || !(e.buttons & s.btn)) return
      const h = this.hit(e)
      if (!h || h.object.userData.root !== s.r) return
      const fi = polyKit.triToFace(s.r, h.faceIndex)
      if (fi == null) return
      const mode = store.poly.mode
      const c = polyKit.pickComponent(s.r, mode, fi, this.faceMesh(s.r).worldToLocal(h.point.clone()))
      if (!c) return
      const has = polyKit.getCompKeys(s.r, mode === 'object' ? 'face' : mode).includes(c.id)
      if ((s.mode === 'add') !== has) this.compSelect(s.r, c.id, s.mode, false)
    })
    const rEnd = () => { if (!this.rstroke) return; this.rstroke = null; this.commit() }
    addEventListener('pointerup', rEnd)
    this.cv.addEventListener('pointercancel', rEnd)
    addEventListener('blur', rEnd)

    // add / carve fires on PRESS and keeps firing while the button is held:
    // dragging fills along the plane of the face the stroke started on
    this.cv.addEventListener('pointerdown', e => {
      if (e.button !== 0 || e.altKey || e.shiftKey || this.gz || this.camMode || this.faceEdit || store.poly.paint || store.poly.mode !== 'object' || this.loopCut) return
      if (this.boneEditor.active) return
      const r: any = this.sel
      if (!r || !r.userData.poly) return
      const h = this.hit(e)
      if (!h || h.object.userData.root !== r) return
      const fi = polyKit.triToFace(r, h.faceIndex)
      const pd = r.userData.polyData
      if (fi == null || !pd.meta[fi]) return
      this.stroke = { r, c: pd.meta[fi].c, d: pd.meta[fi].d, ctrl: e.ctrlKey, acted: false }
      this.dn = null // the release must not act again
      try { this.cv.setPointerCapture(e.pointerId) } catch (_) {}
      polyKit.setFaceSel(r, [fi])
      this.strokeAct(fi)
    }, true)
    this.cv.addEventListener('pointermove', e => {
      const s = this.stroke
      if (!s || !(e.buttons & 1)) return
      const mesh = s.r.children[0].children[0]
      s.r.updateMatrixWorld(true)
      const rect = this.cv.getBoundingClientRect()
      this.ndc.set((e.clientX - rect.left) / rect.width * 2 - 1, -(e.clientY - rect.top) / rect.height * 2 + 1)
      this.ray.setFromCamera(this.ndc, this.camera)
      const ray = this.ray.ray.clone().applyMatrix4(new THREE.Matrix4().copy(mesh.matrixWorld).invert())
      // the stroke walks the block layer it started on (nominal grid plane, so
      // blocks added during the stroke never get in the way)
      const nrm = polyKit.dirOf(s.d), ax = nrm[0] ? 0 : nrm[1] ? 1 : 2
      const pl = new THREE.Plane(new THREE.Vector3(Math.abs(nrm[0]), Math.abs(nrm[1]), Math.abs(nrm[2])), -(s.c[ax] + 0.5 * (nrm[0] + nrm[1] + nrm[2])))
      const pt = ray.intersectPlane(pl, new THREE.Vector3())
      if (!pt) return
      const cc = [Math.round(pt.x), Math.round(pt.y), Math.round(pt.z)]
      cc[ax] = s.c[ax]
      const fi = polyKit.faceAt(s.r, cc, s.d)
      if (fi != null) this.strokeAct(fi)
    })
    const strokeEnd = () => {
      const s = this.stroke
      if (!s) return
      this.stroke = null
      if (s.acted) { this.syncPoly(); this.commit() }
    }
    addEventListener('pointerup', strokeEnd)
    this.cv.addEventListener('pointercancel', strokeEnd)
    addEventListener('blur', strokeEnd)
    this.cv.addEventListener('pointerup', e => {
      // a bone drag owns this click — don't re-select the model under it
      if (this.boneEditor.active && (this.boneEditor.dragging || this.boneEditor.clicked)) { this.dn = null; return }
      if (!this.dn || e.altKey || Math.hypot(e.clientX - this.dn[0], e.clientY - this.dn[1]) > 4 || this.gz) return
      if (this.camMode) { this.focusAt(e); return }
      const h = this.hit(e)
      let r: any = h && h.object
      while (r && r.parent !== this.scene) r = r.parent

      // Shift+click: add / remove an object from the selection
      if (e.shiftKey) { if (r) this.toggleSelect(r); this.dn = null; return }

      // voxel-style: clicking an ALREADY-selected poly acts on the face
      if (r && r.userData.poly && r === this.sel && h && h.object.userData.root === r && store.poly.paint && e.button !== 2) { this.dn = null; return }
      if (r && r.userData.poly && r === this.sel && h && h.object.userData.root === r) {
        const fi = polyKit.triToFace(r, h.faceIndex)
        if (fi == null) return
        polyKit.setFaceSel(r, [fi])
        if (this.faceEdit) {
          // face edit mode: clicks only pick the face, never add / carve
          this.polySnapScale(r); this.placeFacePivot(); polyKit.updateHighlight(r); this.syncPoly(); this.commit()
          this.dn = null
          return
        }
        if (e.button === 2) {
          // RMB: just select the face (snapshot for the scale slider)
          this.polySnapScale(r)
        } else {
          // LMB pushes out 0.2, Ctrl+LMB pushes in (auto-merges when it
          // reaches an opposite face — true voxel behavior)
          polyKit.pushFace(r, fi, e.ctrlKey ? -1 : 1, store.poly.mat || null) // ±1 local = one cube, any scale
          r.userData.polyScaleSnap = null
        }
        r.userData.polyAim = null
        polyKit.rebuild(r); polyKit.updateHighlight(r); this.syncPoly(); this.commit()
        this.dn = null
        return
      }

      this.select(r || null)
      // poly objects: the same click also selects the face under the cursor
      if (r && r.userData.poly) {
        const onObj = h && h.object.userData.root === r
        const tf = onObj ? polyKit.triToFace(r, h.faceIndex) : null
        polyKit.setFaceSel(r, tf == null ? [] : [tf], tf)
        if (onObj) this.polySnapScale(r)
        polyKit.updateHighlight(r)
        this.syncPoly()
        this.commit()
      }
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
      if (z === 'd') { e.preventDefault(); this.duplicateSelection() }
      else if (z === 'a') { e.preventDefault(); this.multi = [...this.objs, ...this.lgt]; this.selectPrimary(this.multi[this.multi.length - 1] || null) }
      else if (z === 'z') { e.preventDefault(); e.shiftKey ? this.redo() : this.undo() }
      else if (z === 'y') { e.preventDefault(); this.redo() }
      return
    }
    const k = e.key.toLowerCase()
    if (this.camMode) { if (k === 'escape') this.toggleCam(); return }
    if (k === 'f8' || k === 'f9' || k === 'f10' || k === 'f11') {
      e.preventDefault()
      if (!this.sel || !this.sel.userData.poly) return
      if (k === 'f9') this.setPolyMode('vertex')
      else if (k === 'f10') this.setPolyMode('edge')
      else if (k === 'f11') this.setPolyMode('face')
      else this.setPolyMode(store.poly.mode === 'object' ? this.lastComp : 'object')
      return
    }
    if (k === 'q') { if (this.faceEdit && store.poly.mode === 'object') this.exitFaceEdit(); this.setTool('select') }
    else if (k === 'w') this.setTool('translate')
    else if (k === 'e') this.setTool('rotate')
    else if (k === 'r') this.setTool('scale')
    else if (k === 'f') { if (!this.frameFace()) this.frame(this.sel) }
    else if (k === 'delete' || k === 'backspace') this.deleteSelection()
    else if (k === 'h') this.hideSelection()
    else if (k === 'l' && this.sel && this.sel.userData.poly) this.polyLoopCut()
    else if (k === 'escape') { if (this.loopCut) this.cancelLoopCut(); else this.select(null) }
  }

  // ---------- helpers exposed to modules ----------

  get _wrap() { return this.wrap }
  selRevealHint() { store.hint = !this.objs.length }
  commit() { this.history.commit() }
  resetHistory() { this.history.reset() }

  // ---------- selection ----------

  att() {
    if (!this.sel || this.tool === 'select') return
    if (this.sel.userData.poly && store.poly.mode !== 'object') { this.attachComp(); return }
    if (this.faceEdit) { this.placeFacePivot(); this.tc.attach(this.facePivot); return }
    this.tc.attach(this.tool === 'scale' && this.multi.length < 2 ? this.sel : this.pivot)
  }

  select(r: any) {
    this.multi = r ? [r] : []
    this.selectPrimary(r)
  }

  /** Shift+click: add the object to the selection, or take it out if it is already in. */
  toggleSelect(r: any) {
    if (!r) return
    const i = this.multi.indexOf(r)
    if (i >= 0) this.multi.splice(i, 1)
    else this.multi.push(r)
    this.selectPrimary(i >= 0 ? this.multi[this.multi.length - 1] || null : r)
    setStatus(this.multi.length + ' selected')
  }

  /** Drop selected things that no longer exist (undo / delete). */
  pruneMulti() { this.multi = this.multi.filter(o => this.objs.includes(o) || this.lgt.includes(o)) }

  deleteSelection() {
    const items = [...this.multi]
    if (!items.length) return
    items.forEach(o => this.remove(o))
    this.multi = []
    this.commit()
  }

  async duplicateSelection() {
    const items = [...this.multi]
    if (!items.length) return
    if (items.length === 1) { const o = items[0]; o.isLight ? this.cloneLight(o) : await this.cloneObj(o); return }
    const made: any[] = []
    for (const o of items) {
      if (o.isLight) { this.cloneLight(o); made.push(this.lgt[this.lgt.length - 1]) }
      else {
        const c = await this.cloneObj(o, { p: o.position.clone(), q: o.quaternion.clone(), s: o.scale.clone() })
        made.push(c && (c as any).isObject3D ? c : this.objs[this.objs.length - 1])
      }
    }
    this.multi = made
    this.selectPrimary(made[made.length - 1] || null)
    this.commit()
    setStatus(made.length + ' duplicated')
  }

  /** Move / rotate / scale every selected item around the group pivot. */
  private groupDrag() {
    const g = this.gstart, mode = this.tc.mode
    const d = new THREE.Vector3().subVectors(this.pivot.position, g.P)
    const dq = this.pivot.quaternion, k = this.pivot.scale
    g.items.forEach(({ o, p, q, s }: any) => {
      if (mode === 'translate') o.position.copy(p).add(d)
      else if (mode === 'rotate') {
        o.position.copy(p).sub(g.P).applyQuaternion(dq).add(g.P)
        o.quaternion.copy(dq).multiply(q)
      } else {
        o.position.copy(p).sub(g.P).multiply(k).add(g.P)
        if (!o.isLight) o.scale.copy(s).multiply(k)
      }
    })
  }

  private updBoxes() {
    const others = this.multi.filter(o => o !== this.sel && !o.isLight && o.visible)
    while (this.sboxes.length < others.length) {
      const b = new THREE.BoxHelper(new THREE.Object3D(), 0xffcc66)
      this.scene.add(b)
      this.sboxes.push(b)
    }
    this.sboxes.forEach((b, i) => {
      if (i < others.length) { b.visible = true; b.setFromObject(others[i]) } else b.visible = false
    })
  }

  private selectPrimary(r: any) {
    if (this.faceEdit) { this.faceEdit = false; store.poly.editing = false }
    if (this.loopCut) this.cancelLoopCut()
    const prevPoly = this.sel && this.sel.userData && this.sel.userData.poly ? this.sel : null
    this.sel = r
    store.tboxVisible = !!r
    store.tfRev++; store.tfForce = true
    if (r) {
      store.trsVisible = store.trzVisible = !r.isLight
    }
    r ? this.att() : this.tc.detach()
    if (r && (this.tool === 'select' || r.userData.hidden)) this.tc.visible = false
    const L = !!r && r.isLight
    this.sbox.visible = !!r && !L
    store.selboxVisible = !!r && !L
    // bone posing is only offered for skinned models; deactivate on deselect
    store.boneEdit.available = !!r && !L && BoneEditor.hasSkin(r)
    if (!store.boneEdit.available && store.boneEdit.active) this.boneEditor.setActive(false)
    if (prevPoly && prevPoly !== r) {
      polyKit.setFaceSel(prevPoly, [])
      polyKit.updateHighlight(prevPoly)
    }
    if (r && r.userData.poly) polyKit.updateHighlight(r)
    this.syncPoly()
    this.syncL()
    this.syncItemProps()
    this.syncOutliner()
    if (!r || L) { if (r) store.selName = r.userData.name || 'light'; return }
    const u = r.userData
    store.selName = u.name
    store.selCast = u.cast ?? !u.img
    store.selMip = u.mip ?? true
  }

  remove(r: any) {
    if (r.isLight) {
      const j = this.lgt.indexOf(r)
      if (j >= 0) {
        if (r === this.sel) this.select(null)
        this.multi = this.multi.filter(o => o !== r)
        this.scene.remove(r)
        this.lgt.splice(j, 1)
        this.syncOutliner()
      }
      return
    }
    const i = this.objs.indexOf(r)
    if (i < 0) return
    if (r === this.sel) this.select(null)
    this.multi = this.multi.filter(o => o !== r)
    this.scene.remove(r)
    this.objs.splice(i, 1)
    store.hint = !this.objs.length
    this.syncOutliner()
  }

  // ---------- outliner ----------

  /** Rebuild the outliner list in the store (every scene / selection change lands here). */
  syncOutliner() {
    const mk = (r: any, kind: OutlinerItem['kind'], typeLabel: string): OutlinerItem => ({
      id: r.id,
      name: r.userData.name || typeLabel,
      kind, typeLabel,
      hidden: !!r.userData.hidden,
      selected: this.multi.includes(r),
      primary: r === this.sel,
    })
    store.outliner = [
      ...this.objs.map((r: any) => mk(r, r.userData.poly ? 'poly' : r.userData.img ? 'image' : 'model', r.userData.poly ? 'Block mesh' : r.userData.img ? 'Image' : 'Mesh')),
      ...this.lgt.map((c: any) => mk(c, 'light', c.userData.ltype === 'directional' ? 'Sun' : c.userData.ltype === 'spot' ? 'Spot' : 'Point')),
    ]
  }

  private byId(id: number) {
    return this.objs.find(o => o.id === id) || this.lgt.find(c => c.id === id) || null
  }

  /** Outliner row click: select (shift = add to / remove from the multi-selection). */
  selectById(id: number, additive: boolean) {
    const r = this.byId(id)
    if (!r) return
    additive ? this.toggleSelect(r) : this.select(r)
  }

  /** Outliner double-click: frame the object. */
  frameById(id: number) {
    const r = this.byId(id)
    if (r && !r.isLight) this.frame(r)
  }

  /** Eye icon: toggle one object's visibility without touching the selection. */
  toggleHiddenById(id: number) {
    const r = this.byId(id)
    if (r) this.setHidden(r, !r.userData.hidden)
  }

  /** H key / View menu: toggle hidden on the whole selection. */
  hideSelection() {
    if (!this.multi.length) return
    const hide = this.multi.some(o => !o.userData.hidden) // anything visible → hide all, else show all
    this.multi.forEach(o => this.setHidden(o, hide))
    setStatus(hide ? 'Hidden ' + this.multi.length + ' — H to show' : 'Shown')
  }

  /** View menu: unhide everything. */
  showAll() {
    let n = 0
    ;[...this.objs, ...this.lgt].forEach(o => { if (o.userData.hidden) { this.setHidden(o, false); n++ } })
    setStatus(n ? 'Shown all (' + n + ')' : 'Nothing is hidden')
  }

  setHidden(r: any, v: boolean) {
    r.userData.hidden = v
    if (r.isLight) {
      // hiding a light only hides its gizmo — the light itself keeps illuminating
      r.children.forEach((o: any) => { if (o !== r.target) o.visible = !v })
    } else {
      r.visible = !v // invisible subtrees are skipped by the renderer
    }
    if (r === this.sel && this.tool !== 'select' && !this.camMode) this.tc.visible = !v
    this.syncOutliner()
  }

  // ---------- item properties ----------

  /** First original PBR material of a subtree — where the slider values are read from. */
  private firstMat(r: any): any {
    let m: any = null
    r.traverse((o: any) => {
      if (!m && o.isMesh && o.userData.orig) m = Array.isArray(o.userData.orig) ? o.userData.orig[0] : o.userData.orig
    })
    return m
  }

  /** Fill the properties-panel state (material sliders) from the primary selection. */
  syncItemProps() {
    const r = this.sel
    store.item.kind = !r ? null : r.isLight ? 'light' : r.userData.poly ? 'poly' : r.userData.img ? 'image' : 'model'
    const blank = () => { store.item.rough = ''; store.item.metal = ''; store.item.emc = '#000000'; store.item.emiI = '1' }
    if (!r || r.isLight) { blank(); return }
    store.selMode = r.userData.mode || 'pbr' // shading selector (PBR / Lambert / Unlit)
    if (r.userData.poly) { // block meshes own a single triplanar material — roughness only
      store.item.rough = String(r.userData.rough ?? 0.8)
      store.item.metal = ''
      store.item.emc = '#000000'; store.item.emiI = '1'
      return
    }
    const m = this.firstMat(r)
    store.item.rough = m && m.roughness != null ? String(+(m.roughness).toFixed(2)) : '0.8'
    store.item.metal = m && m.metalness != null ? String(+(m.metalness).toFixed(2)) : '0'
    store.item.emc = m && m.emissive ? '#' + m.emissive.getHexString() : '#000000'
    store.item.emiI = m && m.emissiveIntensity != null ? String(+(m.emissiveIntensity).toFixed(2)) : '1'
  }

  /** Roughness / metalness / emission — applied to every selected object's PBR materials. */
  setMatProp(k: 'rough' | 'metal' | 'emc' | 'emi', v: number | string) {
    const t = this.multi.filter((o: any) => !o.isLight)
    if (!t.length) return
    t.forEach((r: any) => {
      if (r.userData.poly) { if (k === 'rough') r.userData.rough = v; return } // flows through applyShading below
      r.userData.mode = 'pbr' // the sliders are PBR-only: touching one switches the object to PBR
    })
    this.applyAll() // (re)assign the pbr variants + refresh poly shading with the new roughness
    t.forEach((r: any) => {
      if (r.userData.poly) return
      r.traverse((o: any) => {
        if (o.isMesh && o.userData.orig)
          mats(o.material).forEach((m: any) => {
            if (k === 'rough') m.roughness = v
            else if (k === 'metal') m.metalness = v
            else if (k === 'emc' && m.emissive) m.emissive.set(v as string)
            else if (k === 'emi' && m.emissive) {
              m.emissiveIntensity = v as number
              // dragging intensity on a black emission does nothing — seed it with white so the glow shows
              if (+v > 0 && m.emissive.getHex() === 0) m.emissive.set(0xffffff)
            }
          })
      })
    })
    this.syncItemProps()
  }

  // ---------- coords gizmo ----------

  private static GROUND = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0)
  private coS = ''

  /** Cursor world point (object hit, else the y=0 ground plane) — driven from pointermove. */
  private updCursorCoords(hit: any) {
    const c = store.coords
    let p: THREE.Vector3 | null = hit ? hit.point : null
    if (!p) p = this.ray.ray.intersectPlane(SceneEngine.GROUND, new THREE.Vector3())
    if (!p) { c.hasG = false; return }
    const U = +store.tu, d = { 1: 2, 100: 1, 1000: 0 }[U] ?? 2
    c.gx = (p.x * U).toFixed(d); c.gy = (p.y * U).toFixed(d); c.gz = (p.z * U).toFixed(d)
    c.hasG = true
  }

  /** Selected object's world position, in the transform panel's units. */
  private updCoords() {
    const s = this.sel, c = store.coords
    if (!s) { if (c.hasS) { c.hasS = false; this.coS = '' } return }
    const U = +store.tu, d = { 1: 2, 100: 1, 1000: 0 }[U] ?? 2
    const k = s.id + ':' + U + ':' + Math.round(s.position.x * 200) + ',' + Math.round(s.position.y * 200) + ',' + Math.round(s.position.z * 200)
    if (k === this.coS) return
    this.coS = k
    c.hasS = true
    c.sx = (s.position.x * U).toFixed(d); c.sy = (s.position.y * U).toFixed(d); c.sz = (s.position.z * U).toFixed(d)
  }

  // ---------- scene-wide apply ----------

  meshes() {
    const a: any[] = []
    this.objs.forEach(r => r.traverse((o: any) => o.isMesh && o.userData.root && a.push(o)))
    return a
  }

  applyAll() {
    const wire = store.global.wire, en = +store.global.en
    this.meshes().forEach(o => {
      o.castShadow = o.userData.root.userData.cast ?? !o.userData.root.userData.img
      o.receiveShadow = true
      // poly objects own their material (triplanar maps) but follow the same shading controls
      if (o.userData.root.userData.poly) { polyKit.applyShading(o.userData.root, o.userData.root.userData.mode || 'pbr', wire, en); return }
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
    this.lgt.forEach(c => (c.castShadow = sOn && c.userData.cast !== false))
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

  private _fb = new THREE.Box3()
  private _fo = new THREE.Box3()
  private _fv = new THREE.Vector3()
  private _fm = new THREE.Matrix4()
  private _fo2 = new THREE.Vector3()

  /** Fit each sun's shadow frustum tightly around the scene so texels are as small as possible (less acne, smaller bias needed). */
  fitShadows() {
    if (!store.global.shadow) return
    const B = this._fb.makeEmpty()
    this.objs.forEach((r: any) => { if (r.visible) B.union(this._fo.setFromObject(r)) })
    if (B.isEmpty()) return
    this.lgt.forEach((c: any) => {
      if (!c.isDirectionalLight || !c.castShadow) return
      c.updateWorldMatrix(true, false); c.target.updateWorldMatrix(true, false)
      const eye = new THREE.Vector3().setFromMatrixPosition(c.matrixWorld)
      const tgt = new THREE.Vector3().setFromMatrixPosition(c.target.matrixWorld)
      if (eye.distanceToSquared(tgt) < 1e-8) return
      const view = this._fm.lookAt(eye, tgt, c.up).setPosition(eye).invert()
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity
      for (let i = 0; i < 8; i++) {
        const v = this._fv.set(i & 1 ? B.max.x : B.min.x, i & 2 ? B.max.y : B.min.y, i & 4 ? B.max.z : B.min.z).applyMatrix4(view)
        x0 = Math.min(x0, v.x); x1 = Math.max(x1, v.x); y0 = Math.min(y0, v.y); y1 = Math.max(y1, v.y); z0 = Math.min(z0, v.z); z1 = Math.max(z1, v.z)
      }
      const pad = .5, cam = c.shadow.camera, shd = c.shadow
      let l = x0 - pad, r = x1 + pad, bo = y0 - pad, tp = y1 + pad
      let n = -z1 - pad, f = -z0 + pad, span = Math.max(x1 - x0, y1 - y0) + 2 * pad
      const sd = +store.global.shadowDist
      if (sd > 0) {
        // Shadow distance mode (huge scenes): one map follows the camera and covers only the first `sd` metres, like a Godot "max distance".
        // Bounding sphere of the view-frustum slice [near, sd] -> rotation-stable, texel-snapped box -> no shimmering; beyond it surfaces are simply lit.
        const cm = this.camera, dn = cm.near, df = Math.min(sd, cm.far)
        const th = Math.tan(cm.fov * Math.PI / 360), tw = th * cm.aspect, k = tw * tw + th * th
        const zc = Math.min(df, (1 + k) * (df + dn) / 2)
        const rad = Math.sqrt((df - zc) * (df - zc) + k * df * df)
        const cen = cm.getWorldDirection(this._fv).multiplyScalar(zc).add(cm.getWorldPosition(this._fo2)).applyMatrix4(view)
        const texel = 2 * rad / shd.mapSize.x
        const cx = Math.round(cen.x / texel) * texel, cy = Math.round(cen.y / texel) * texel
        l = cx - rad; r = cx + rad; bo = cy - rad; tp = cy + rad
        n = Math.max(-z1 - pad, -cen.z - 4 * rad); f = Math.min(-z0 + pad, -cen.z + rad + pad)
        if (f <= n) f = n + 1
        span = 2 * rad
      }
      if (!(cam.left === l && cam.right === r && cam.bottom === bo && cam.top === tp && cam.near === n && cam.far === f)) {
        Object.assign(cam, { left: l, right: r, bottom: bo, top: tp, near: n, far: f })
        cam.updateProjectionMatrix()
      }
      // big scenes: keep texel size ~2.5 cm or smaller (step the map up to 4096, with hysteresis); bias values are left as authored
      const cur = shd.mapSize.x
      let want = cur
      if (span / cur > .025 && cur < 4096) want = cur * 2
      else if (cur > 2048 && span / (cur / 2) < .018) want = cur / 2
      if (want !== cur) { shd.mapSize.set(want, want); if (shd.map) { shd.map.dispose(); shd.map = null } }
      // bias is authored for ~60 m depth range / ~2.5 cm texels. Only in shadow-distance mode keep the same world-space bias for the other range / texel size.
      const nb = sd > 0 ? Math.min(.3, Math.max(.01, span / shd.mapSize.x * 1.5)) : .01
      const bb = sd > 0 ? .0002 * Math.min(1, 60 / Math.max(1, f - n)) : .0002
      if (shd.normalBias !== nb) shd.normalBias = nb
      if (shd.bias !== bb) shd.bias = bb
    })
  }

  addLight(type: LightType, pos: THREE.Vector3, quiet?: boolean) {
    if (!this.lightsOn) this.setLights(true)
    const c: any = type === 'point' ? new THREE.PointLight(0xffffff, 1.5, 0)
      : type === 'spot' ? new THREE.SpotLight(0xffffff, 2, 0, Math.PI / 5, .3)
      : new THREE.DirectionalLight(0xffffff, 1.5)
    c.userData.ltype = type
    c.userData.name = type === 'directional' ? 'Sun' : type === 'spot' ? 'Spot light' : 'Point light'
    c.userData.cast = type !== 'point' // point-light shadows (6-pass cube) stay opt-in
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
    c.castShadow = store.global.shadow && c.userData.cast
    const shd = c.shadow
    shd.bias = .0002
    shd.normalBias = .01
    if (type === 'directional') {
      shd.mapSize.set(2048, 2048)
      Object.assign(shd.camera, { left: -15, right: 15, top: 15, bottom: -15, near: 1, far: 50 })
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
    else if (k === 'cast') { c.userData.cast = !!v; c.castShadow = !!v && store.global.shadow }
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
          cast: c.userData.cast !== false,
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
      else if (/\.3dmat$/i.test(f.name)) f.arrayBuffer().then(b => loadPack(b)).then(() => { this.refreshMats(); setStatus('Materials loaded: ' + store.mats.join(', ')) }).catch(err => setStatus('Material pack failed: ' + err.message))
      else if (/\.(jpe?g|png|webp|gif|bmp|avif)$/i.test(f.name) || /^image\//.test(f.type)) { const q = p.clone(); q.x += i++ * 2.2; addImage(ctx, f, q) }
    })
  }

  cloneObj(r: any, t?: any) {
    if (r.userData.poly) {
      const c = polyKit.clonePoly(r)
      const tt = t || { p: r.position, q: r.quaternion, s: r.scale }
      c.position.copy(tt.p); c.quaternion.copy(tt.q); c.scale.copy(tt.s)
      this.scene.add(c); this.objs.push(c)
      this.applyAll()
      if (!t) this.select(c)
      this.commit()
      return Promise.resolve(c)
    }
    t = t || { p: r.position, q: r.quaternion, s: r.scale }
    const u = r.userData, m = r.children[0], z = new THREE.Vector3()
    const sv = {
      p: t.p.toArray(), q: t.q.toArray(), s: t.s.toArray(),
      ip: m.position.toArray(), is: m.scale.toArray(),
      name: u.name, mode: u.mode || 'pbr', cast: u.cast, mip: u.mip, key: u.key, hidden: u.hidden,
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
    n.userData.cast = c.userData.cast !== false
    n.castShadow = n.userData.cast && store.global.shadow
    if (c.userData.hidden) this.setHidden(n, true) // duplicates of hidden stay hidden (gizmo only — the light keeps lighting)
    this.select(n)
    this.commit()
  }

  // ---------- picking / framing ----------

  hit(e: PointerEvent, l?: any[]) {
    const r = this.cv.getBoundingClientRect()
    this.ndc.set((e.clientX - r.left) / r.width * 2 - 1, -(e.clientY - r.top) / r.height * 2 + 1)
    this.ray.setFromCamera(this.ndc, this.camera)
    // hidden objects / lights are not pickable — the outliner is the way back in
    // (hidden lights stay visible=true so they keep lighting, hence the flag check)
    const list = (l || [...this.objs, ...this.lgt]).filter((o: any) => o.visible && !o.userData.hidden)
    return this.ray.intersectObjects(list, true)[0] || null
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
    if (m === 'select') { this.tc.enabled = false; this.tc.visible = false; if (this.faceEdit && store.poly.mode !== 'object') { this.faceEdit = false; store.poly.editing = false } }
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

  // ---------- poly toolkit ----------

  /** Materials referenced by any block mesh (paint, palette) + the selected brush material. */
  private usedMatNames(): Set<string> {
    const out = new Set<string>()
    if (store.poly.mat) out.add(store.poly.mat)
    this.objs.forEach(o => {
      const u = o.userData
      if (!u.poly) return
      if (u.paint) for (const n of u.paint.values()) if (n) out.add(n)
      if (u.palette) for (const n of u.palette) if (n) out.add(n)
    })
    return out
  }

  private matBusy = false
  /** Materials are decoded on demand (see matLib): load whatever the scene/brush needs, then rebuild. */
  ensureUsedMats() {
    if (this.matBusy) return
    const used = this.usedMatNames()
    if (!missingMats(used).length) return
    this.matBusy = true
    ensureMats([...used]).then(ch => { this.matBusy = false; if (ch) this.refreshMats(); else this.ensureUsedMats() })
      .catch(err => { this.matBusy = false; setStatus('Material load failed: ' + err.message) })
  }

  syncPoly() {
    this.ensureUsedMats()
    const r = this.sel, u = r && r.userData
    store.polyVisible = !!u && !!u.poly
    if (!store.polyVisible) return
    store.poly.face = u.polyFace ?? null
    store.poly.faceCount = polyKit.getFaceSel(r).length
    store.poly.vertCount = polyKit.getCompKeys(r, 'vertex').length
    store.poly.edgeCount = polyKit.getCompKeys(r, 'edge').length
    store.poly.tess = u.tess
    store.poly.uvTile = String(u.uvTile)
    store.poly.dispScale = String(u.dispScale)
    store.poly.rough = String(u.rough ?? 0.8)
    store.poly.bump = String(u.bump ?? 1)
    store.poly.crease = String(u.crease ?? 40)
    store.poly.scale = String(u.polyScaleS || 0)
    this.sh = 0 // poly edits change tri counts without changing the object set
    polyKit.setUniform(r, 'uScaleAvg', (Math.abs(r.scale.x) + Math.abs(r.scale.y) + Math.abs(r.scale.z)) / 3 || 1)
  }

  createCube() {
    const r = polyKit.makeCube(this.controls.target.clone(), store.poly.mat || null) // starts with the selected material
    this.scene.add(r); this.objs.push(r)
    this.applyAll()
    this.select(r)
    store.hint = false
    if (this.objs.length === 1) this.frame(r)
    this.commit()
    setStatus('Block mesh created — click a face, then use the Block mesh panel')
  }

  // ---------- face edit mode ----------

  private faceMesh(r: any) { return r.children[0].children[0] }

  private faceCenterWorld(r: any, fi: number): THREE.Vector3 | null {
    const pd = r.userData.polyData, f = pd.faces[fi]
    if (!f) return null
    const c = new THREE.Vector3()
    const o = f.length >= 5 ? f.slice(0, 4) : f
    o.forEach((vi: number) => c.add(pd.verts[vi]))
    c.divideScalar(o.length)
    r.updateMatrixWorld(true)
    return this.faceMesh(r).localToWorld(c)
  }

  private placeFacePivot() {
    const r = this.sel
    if (!r || !r.userData.poly) return
    const vs = polyKit.selectedVerts(r, store.poly.mode)
    if (!vs.length) return
    const pd = r.userData.polyData, mesh = this.faceMesh(r), box = new THREE.Box3()
    r.updateMatrixWorld(true)
    vs.forEach(vi => box.expandByPoint(mesh.localToWorld(pd.verts[vi].clone())))
    box.getCenter(this.facePivot.position)
    this.facePivot.quaternion.identity()
    this.facePivot.scale.set(1, 1, 1)
    this.facePivot.updateMatrixWorld(true)
  }

  /** Component modes: the gizmo follows the vertex / edge / face selection (and hides when it is empty). */
  private attachComp() {
    const r = this.sel
    if (!r || !r.userData.poly) return
    if (polyKit.selectedVerts(r, store.poly.mode).length && this.tool !== 'select') {
      this.faceEdit = true; store.poly.editing = true
      this.placeFacePivot(); this.tc.attach(this.facePivot); this.tc.visible = true
    } else {
      this.faceEdit = false; store.poly.editing = false
      this.tc.detach()
    }
  }

  lastComp: 'vertex' | 'edge' | 'face' = 'face'
  private lastCk: { id: string; t: number; x: number; y: number } | null = null
  loopCut = false
  private loopHit: { axis: number; k: number } | null = null

  clearAim(r: any) {
    const u = r.userData
    if (!u.poly) return
    u.polyAim = null; u.polyAimId = null; u.polyAimV = null; u.polyAimE = null
    polyKit.updateHighlight(r)
  }

  /** Object / Vertex / Edge / Face (Maya: F8 toggles object↔component, F9 vertex, F10 edge, F11 face). */
  setPolyMode(m: 'object' | 'vertex' | 'edge' | 'face') {
    const r = this.sel
    if (!r || !r.userData.poly) return
    const from = store.poly.mode
    if (from === m) return
    this.cancelLoopCut()
    if (this.faceEdit && from === 'object') { this.faceEdit = false; store.poly.editing = false }
    polyKit.convertSel(r, from, m)
    store.poly.mode = m
    if (m !== 'object') store.poly.paint = false
    if (m !== 'object') this.lastComp = m
    this.objs.forEach(o => { if (o.userData.poly) { o.userData.polyAim = null; o.userData.polyAimV = null; o.userData.polyAimE = null; o.userData.polyAimId = null; polyKit.updateHighlight(o) } })
    this.syncPoly()
    this.tc.detach()
    if (this.tool !== 'select') this.att()
    setStatus(m === 'object' ? 'Object mode' : m[0].toUpperCase() + m.slice(1) + ' mode — click to select, Shift add/remove, drag to sweep · W/E/R transform')
  }

  /** Click / sweep selection of one vertex, edge or face (by id). */
  private compSelect(r: any, id: string, how: 'add' | 'remove', replace: boolean) {
    const mode = store.poly.mode
    if (mode === 'object' || mode === 'face') {
      const fi = polyKit.faceOfKey(r, id)
      if (fi != null) this.faceSelAt(r, fi, how, replace)
      return
    }
    let ks = replace ? [] : polyKit.getCompKeys(r, mode)
    if (how === 'add') { if (!ks.includes(id)) ks.push(id) } else ks = ks.filter(k => k !== id)
    polyKit.setCompKeys(r, mode, ks)
    r.userData.polyAimId = null; r.userData.polyAimV = null; r.userData.polyAimE = null
    polyKit.updateHighlight(r)
    this.syncPoly()
    if (this.tool !== 'select') this.attachComp()
  }

  // ---------- loop cut ----------

  polyLoopCut() {
    const r = this.sel
    if (!r || !r.userData.poly) return
    if (this.loopCut) { this.cancelLoopCut(); return }
    this.loopCut = true; this.loopHit = null
    store.poly.loopCut = true
    store.poly.paint = false // editing and painting never run together
    this.tc.detach(); this.faceEdit = false; store.poly.editing = false
    setStatus('Loop cut: move over an edge to preview the cut, click to apply · Esc cancels')
  }

  cancelLoopCut() {
    if (!this.loopCut) return
    this.loopCut = false; this.loopHit = null
    store.poly.loopCut = false
    this.objs.forEach(o => { if (o.userData.poly) { o.userData.polyCut = null; polyKit.updateHighlight(o) } })
    if (this.sel && this.tool !== 'select') this.att()
  }

  private applyLoopCut() {
    const r = this.sel, lc = this.loopHit
    if (!r || !r.userData.poly || !lc) return
    if (!polyKit.loopCut(r, lc.axis, lc.k)) { setStatus('Nothing to cut here'); return }
    r.userData.polyScaleSnap = null; r.userData.polyAim = null
    this.loopCut = false; this.loopHit = null
    store.poly.loopCut = false
    polyKit.rebuild(r); polyKit.updateHighlight(r); this.syncPoly(); this.commit()
    if (this.tool !== 'select') this.att()
    setStatus('Loop cut applied')
  }

  /** Add / remove one face in the selection (replace = start a new selection with it). */
  private faceSelAt(r: any, fi: number, mode: 'add' | 'remove', replace: boolean) {
    let a = replace ? [] : polyKit.getFaceSel(r)
    let primary: number | null
    if (mode === 'add') { if (!a.includes(fi)) a.push(fi); primary = fi }
    else { a = a.filter(x => x !== fi); primary = a.length ? a[a.length - 1] : null }
    polyKit.setFaceSel(r, a, primary)
    r.userData.polyAim = null
    if (a.length === 1) this.polySnapScale(r); else r.userData.polyScaleSnap = null
    polyKit.updateHighlight(r)
    this.syncPoly()
    if (store.poly.mode !== 'object') { if (this.tool !== 'select') this.attachComp(); return }
    if (this.faceEdit) { a.length ? this.placeFacePivot() : this.exitFaceEdit() }
  }

  /** Give every selected face the dropdown material. */
  paintSelected() {
    const r = this.sel
    if (!r || !r.userData.poly) return
    const fs = polyKit.getFaceSel(r)
    if (!fs.length) { setStatus('Select faces first'); return }
    if (!store.poly.mat) { setStatus('No material selected'); return }
    const pd = r.userData.polyData
    fs.forEach(fi => { const k = pd.meta[fi] && polyKit.faceKey(r, fi); if (k) polyKit.setFacePaint(r, k, store.poly.mat) })
    polyKit.rebuild(r); polyKit.updateHighlight(r); this.syncPoly(); this.commit()
  }

  exitFaceEdit() {
    if (!this.faceEdit) return
    this.faceEdit = false
    store.poly.editing = false
    this.tc.detach()
    this.setTool(this.tool)
  }

  private faceDragStart() {
    const r = this.sel
    const pd = r.userData.polyData
    const set = new Set<number>(polyKit.selectedVerts(r, store.poly.mode))
    this.facePivot.updateMatrixWorld(true)
    this.fe = {
      inv: this.facePivot.matrixWorld.clone().invert(),
      verts: Array.from(set).map((vi: number) => [vi, pd.verts[vi].clone()]),
    }
    r.userData.polyScaleSnap = null
  }

  private faceDragMove() {
    const r = this.sel, fe = this.fe
    if (!r || !fe) return
    const mesh = this.faceMesh(r), pd = r.userData.polyData
    this.facePivot.updateMatrixWorld(true)
    r.updateMatrixWorld(true)
    const D = new THREE.Matrix4().multiplyMatrices(this.facePivot.matrixWorld, fe.inv)
    fe.verts.forEach(([vi, p0]: [number, THREE.Vector3]) => {
      const w = mesh.localToWorld(p0.clone()).applyMatrix4(D)
      pd.verts[vi].copy(mesh.worldToLocal(w))
    })
    polyKit.storeOffsets(r, fe.verts.map((v: any) => v[0]))
    r.userData.polyAim = null
    polyKit.rebuild(r); polyKit.updateHighlight(r)
  }

  private faceDragEnd() {
    const r = this.sel, fe = this.fe
    this.fe = null
    if (!r || !fe) return
    r.userData.polyAim = null
    polyKit.rebuild(r); polyKit.updateHighlight(r); this.syncPoly(); this.commit()
    if (store.poly.mode !== 'object') { this.attachComp(); return }
    if (!polyKit.getFaceSel(r).length) { this.exitFaceEdit(); return }
    this.placeFacePivot()
  }

  /** F on a poly: focus the aimed face (else the selected one). false = nothing to focus. */
  frameFace(): boolean {
    const aim: any = this.lastAim
    let r: any = null, fi: number | null = null
    if (aim && aim.userData.poly && aim.userData.polyAim != null) { r = aim; fi = aim.userData.polyAim }
    else if (this.sel && this.sel.userData.poly && this.sel.userData.polyFace != null) { r = this.sel; fi = this.sel.userData.polyFace }
    if (!r || fi == null) return false
    const pd = r.userData.polyData, f = pd.faces[fi]
    if (!f) return false
    const mesh = this.faceMesh(r)
    r.updateMatrixWorld(true)
    const b = new THREE.Box3()
    ;(f.length >= 5 ? f.slice(0, 4) : f).forEach((vi: number) => b.expandByPoint(mesh.localToWorld(pd.verts[vi].clone())))
    const c = b.getCenter(new THREE.Vector3())
    const d = Math.max(b.getSize(new THREE.Vector3()).length(), .05) * 2.2
    const v = this.camera.position.clone().sub(this.controls.target).normalize()
    this.controls.target.copy(c)
    this.camera.position.copy(c).addScaledVector(v, d)
    this.controls.update()
    return true
  }

  private strokeAct(fi: number) {
    const s = this.stroke, r = s.r
    if (!polyKit.pushFace(r, fi, s.ctrl ? -1 : 1, store.poly.mat || null)) { setStatus('Edit rejected — it would break the mesh'); return } // ±1 local = one cube, any scale
    s.acted = true
    r.userData.polyScaleSnap = null; r.userData.polyAim = null
    polyKit.rebuild(r); polyKit.updateHighlight(r)
  }

  /**
   * Which edge of the face sits in the given SCREEN direction, as the camera sees
   * it right now. The four edges are matched one-to-one to up / right / down / left,
   * so the arrows always mean what they show, from any side.
   */
  private screenEdge(r: any, fi: number, dir: 'up' | 'down' | 'left' | 'right'): number {
    const pd = r.userData.polyData, o = pd.faces[fi].slice(0, 4), mesh = this.faceMesh(r)
    r.updateMatrixWorld(true)
    this.camera.updateMatrixWorld(true)
    const sp = o.map((vi: number) => { const v = mesh.localToWorld(pd.verts[vi].clone()).project(this.camera); return [v.x * this.camera.aspect, v.y] })
    const cx = sp.reduce((a: number, v: number[]) => a + v[0], 0) / 4, cy = sp.reduce((a: number, v: number[]) => a + v[1], 0) / 4
    const ang = [0, 1, 2, 3].map(k => Math.atan2((sp[k][1] + sp[(k + 1) % 4][1]) / 2 - cy, (sp[k][0] + sp[(k + 1) % 4][0]) / 2 - cx))
    const order = [0, 1, 2, 3].sort((a, b) => ang[a] - ang[b])
    const dirs = [-Math.PI / 2, 0, Math.PI / 2, Math.PI] // down, right, up, left (ascending)
    const diff = (a: number, b: number) => { const d = Math.abs(a - b) % (2 * Math.PI); return d > Math.PI ? 2 * Math.PI - d : d }
    let best = 0, bc = Infinity
    for (let sft = 0; sft < 4; sft++) {
      let c = 0
      for (let i = 0; i < 4; i++) c += diff(ang[order[(i + sft) % 4]], dirs[i])
      if (c < bc) { bc = c; best = sft }
    }
    return order[(['down', 'right', 'up', 'left'].indexOf(dir) + best) % 4]
  }

  polyOp(op: 'push' | 'scaleUp' | 'scaleDown' | 'collapseCenter' | 'collapseUp' | 'collapseDown' | 'collapseLeft' | 'collapseRight') {
    const r = this.sel
    if (!r || !r.userData.poly) return
    const sel = polyKit.getFaceSel(r)
    if (!sel.length) { setStatus('Select a face first (right-click one)'); return }
    const keys = sel.map(fi => polyKit.faceKey(r, fi)!)
    let nextKeys: string[] = keys
    if (op === 'push') {
      nextKeys = []
      keys.forEach(k => {
        const fi = polyKit.faceOfKey(r, k)
        if (fi != null && polyKit.pushFace(r, fi, 1, store.poly.mat || null)) { const nk = polyKit.faceKey(r, r.userData.polyFace); nk && nextKeys.push(nk) }
      })
      if (!nextKeys.length) setStatus('Edit rejected — it would break the mesh')
    }
    if (op === 'scaleUp') sel.forEach(fi => polyKit.scaleFace(r, fi, 1.2))
    if (op === 'scaleDown') sel.forEach(fi => polyKit.scaleFace(r, fi, 1 / 1.2))
    if (op.startsWith('collapse')) {
      const d = op.slice(8).toLowerCase() as 'center' | 'up' | 'down' | 'left' | 'right'
      sel.forEach(fi => polyKit.collapse(r, fi, d === 'center' ? 'center' : this.screenEdge(r, fi, d)))
    }
    r.userData.polyScaleSnap = null; r.userData.polyAim = null
    polyKit.rebuild(r)
    polyKit.setFaceSel(r, polyKit.facesFromKeys(r, nextKeys))
    polyKit.updateHighlight(r); this.syncPoly(); this.commit()
    if (store.poly.mode !== 'object') { if (this.tool !== 'select') this.attachComp(); return }
    if (this.faceEdit) { polyKit.getFaceSel(r).length ? this.placeFacePivot() : this.exitFaceEdit() }
  }

  /** Snapshot the selected face's verts so the scale slider is reversible. */
  private polySnapScale(r: any) {
    const fi = r.userData.polyFace
    if (fi == null) { r.userData.polyScaleSnap = null; return }
    r.userData.polyScaleSnap = { fi, s: r.userData.polyScaleS || 0, verts: r.userData.polyData.faces[fi].map(vi => [vi, r.userData.polyData.verts[vi].clone()]) }
    r.userData.polyScaleS = 0
  }

  /** Face-scale slider: 1 step = 0.2, snapped, reversible (slide back to 0). */
  polySet(field: 'tess' | 'uvTile' | 'dispScale' | 'rough' | 'bump' | 'crease', v: number) {
    const r = this.sel
    if (!r || !r.userData.poly) return
    r.userData[field] = v
    if (field === 'tess') { if (!polyKit.autoLod(r, this.camera, true)) polyKit.rebuild(r) } // density changed: re-decide the view level right away
    if (field === 'uvTile') polyKit.setUniform(r, 'uTile', v)
    if (field === 'dispScale') polyKit.setUniform(r, 'uDispScale', v)
    if (field === 'rough') { r.userData.rough = v; this.applyAll() }
    if (field === 'bump') polyKit.setUniform(r, 'uBump', v)
    if (field === 'crease') polyKit.rebuild(r)
    polyKit.updateHighlight(r); this.syncPoly(); this.commit()
  }

  /** Library (re)loaded: rebuild every poly so it picks up the material layers. */
  refreshMats() {
    this.objs.forEach(r => r.userData.poly && polyKit.refreshLib(r))
    this.applyAll(); this.syncPoly()
  }

  /** One brush dab at canvas pixel (x, y) on the selected block mesh. Ctrl-stroke = erase. */
  private stampAt(x: number, y: number): boolean {
    const s = this.pstroke
    if (!s) return false
    const name = s.erase ? null : store.poly.mat
    if (!s.erase && !name) { setStatus('No material selected'); return false }
    const rect = this.cv.getBoundingClientRect()
    return polyKit.paintStamp(s.r, this.camera, rect.width, rect.height, x, y, store.poly.brush, s.erase, name || null, s.erase ? null : (store.poly.mask || null))
  }

  /** Remove all brush paint from the selected block mesh. */
  clearPaint() {
    const r: any = this.sel
    if (!r || !r.userData.poly) return
    if (!polyKit.clearPaint(r)) { setStatus('Nothing painted'); return }
    polyKit.rebuild(r); this.syncPoly(); this.commit()
  }

  // ---------- snapping ----------

  setSnap(on: boolean) {
    this.tc.setTranslationSnap(on ? 0.2 : null)
    this.tc.setRotationSnap(on ? THREE.MathUtils.degToRad(5) : null)
    this.tc.setScaleSnap(on ? 0.2 : null)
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

  async bakeLight() {
    // lights are zeroed (userData.off / userData.I) while "Lights" is off or after a previous bake, so read the stored intensity.
    // Hiding a light in the outliner only hides its gizmo (it still lights the scene), so hidden lights are baked too.
    // The global Shadows toggle is ignored on purpose; the per-light "Cast shadows" flag, colour, intensity, range and cone are used.
    const lights = this.lgt.filter((c: any) => (c.userData.off ? c.userData.I : c.intensity) > 0).map((c: any) => {
      c.updateMatrixWorld(true)
      const pos = c.getWorldPosition(new THREE.Vector3())
      const tp = c.target ? c.target.getWorldPosition(new THREE.Vector3()) : pos.clone()
      const t = c.userData.ltype
      const ang = c.angle ?? 0.5, pen = c.penumbra ?? 0
      const I = c.userData.off ? c.userData.I : c.intensity
      return {
        type: t, pos, color: c.color.clone(), shadow: c.userData.cast !== false,
        dir: t === 'directional' ? pos.clone().sub(tp).normalize() : tp.clone().sub(pos).normalize(),
        k: I * bakeCfg.light,
        dist: c.distance || 0, decay: c.decay ?? 1,
        cosOuter: Math.cos(ang), cosInner: Math.cos(ang * (1 - pen)),
      } as any
    })
    const occ = this.meshes().filter((o: any) => !o.userData.root.userData.poly && !o.userData.root.userData.img && o.visible && !o.userData.root.userData.hidden && (o.userData.root.userData.mode !== 'unlit' || o.userData.root.userData.baked) && o.userData.root.userData.cast !== false)
    this.objs.forEach((r: any) => r.updateMatrixWorld(true))
    await bakeLight(this.objs, lights, occ)
    this.applyAll()
    // props: converted (unlit) materials are per mesh, so vertex colors can be switched on safely
    this.meshes().forEach((o: any) => {
      if (!o.userData.baked || o.userData.root.userData.poly) return
      const src = mats(o.userData.orig), dst = mats(o.material)
      dst.forEach((m: any, i: number) => { m.vertexColors = true; m.needsUpdate = true; this.bakeMetal(m, src[i]) })
    })
    // everything is baked: real lights + shadow maps are dead weight
    const g = store.global
    if (!this.preBakeG) this.preBakeG = { lightsOn: g.lightsOn, shadow: g.shadow }
    g.lightsOn = false; g.shadow = false
    this.setLights(false); this.lights(); this.applyAll()
    setStatus('Bake done — lights and shadows disabled for speed')
  }
  private preBakeG: any = null
  /** Metals have no diffuse and rely on reflections, which a baked unlit material can't do: darken them by metalness (per pixel via metalnessMap) so they don't turn white. */
  private bakeMetal(m: any, src: any) {
    if (!src || !(src.metalness > 0)) return
    const useMap = !!(src.metalnessMap && m.map)
    m.onBeforeCompile = (sh: any) => {
      sh.uniforms.uMetal = { value: src.metalness }
      sh.uniforms.uMetalMap = { value: useMap ? src.metalnessMap : null }
      sh.fragmentShader = 'uniform float uMetal;\nuniform sampler2D uMetalMap;\n' + sh.fragmentShader.replace('#include <map_fragment>',
        '#include <map_fragment>\n float mtl = uMetal' + (useMap ? ' * texture2D(uMetalMap, vUv).b' : '') + ';\n diffuseColor.rgb *= 1.0 - 0.8 * mtl;')
    }
    m.customProgramCacheKey = () => 'bakeMetal' + (useMap ? 'M' : '')
    m.userData.bakeMetal = true
    m.needsUpdate = true
  }
  clearBake() {
    clearBake(this.objs)
    this.meshes().forEach((o: any) => { const u = o.userData.c && o.userData.c.unlit; if (u) mats(u).forEach((m: any) => { m.vertexColors = false; if (m.userData.bakeMetal) { m.onBeforeCompile = () => {}; m.customProgramCacheKey = () => 'plain'; m.userData.bakeMetal = false } m.needsUpdate = true }) })
    if (this.preBakeG) {
      const g = store.global
      g.lightsOn = this.preBakeG.lightsOn; g.shadow = this.preBakeG.shadow; this.preBakeG = null
      this.setLights(g.lightsOn); this.lights()
    }
    this.applyAll()
  }

  // ---- camera mode fly controls: WASD move, right mouse look ----
  private keys = new Set<string>()
  private lastT = performance.now()
  private flyInit() {
    const typing = (e: Event) => { const t = e.target as HTMLElement; return !!(t && t.matches && t.matches('input,textarea,select')) }
    addEventListener('keydown', e => { if (!this.camMode || typing(e) || e.ctrlKey || e.metaKey || e.altKey) return; if (/^(Key[WASDQE])$/.test(e.code)) { this.keys.add(e.code); e.preventDefault(); e.stopImmediatePropagation() } }, true)
    addEventListener('keyup', e => this.keys.delete(e.code))
    addEventListener('blur', () => this.keys.clear())
    this.cv.addEventListener('contextmenu', e => e.preventDefault())
    let look = false
    this.cv.addEventListener('pointerdown', e => { if (this.camMode && e.button === 2) { look = true; try { this.cv.setPointerCapture(e.pointerId) } catch (_) {} } })
    this.cv.addEventListener('pointermove', e => {
      if (!look || !this.camMode) return
      const off = this.controls.target.clone().sub(this.camera.position)
      const len = off.length() || 1
      const sp = new THREE.Spherical().setFromVector3(off)
      sp.theta -= e.movementX * 0.003
      sp.phi = Math.min(Math.PI - 0.05, Math.max(0.05, sp.phi + e.movementY * 0.003))
      sp.radius = len
      this.controls.target.copy(this.camera.position).add(off.setFromSpherical(sp))
    })
    const up = (e: PointerEvent) => { if (e.button === 2) look = false }
    addEventListener('pointerup', up)
    this.cv.addEventListener('pointercancel', () => { look = false })
  }
  private flyStep() {
    const now = performance.now(), dt = Math.min(0.1, (now - this.lastT) / 1000)
    this.lastT = now
    if (!this.camMode || !this.keys.size) return
    const f = this.camera.getWorldDirection(new THREE.Vector3())
    const r = new THREE.Vector3().crossVectors(f, this.camera.up).normalize()
    const mv = new THREE.Vector3()
    if (this.keys.has('KeyW')) mv.add(f)
    if (this.keys.has('KeyS')) mv.sub(f)
    if (this.keys.has('KeyD')) mv.add(r)
    if (this.keys.has('KeyA')) mv.sub(r)
    if (this.keys.has('KeyE')) mv.y += 1
    if (this.keys.has('KeyQ')) mv.y -= 1
    if (!mv.lengthSq()) return
    mv.normalize().multiplyScalar(3 * dt)
    this.camera.position.add(mv)
    this.controls.target.add(mv)
  }

  toggleCam() {
    const showHelpers = (v: boolean) => this.lgt.forEach(c => c.children.forEach((o: any) => { if (o !== c.target) o.visible = v && !c.userData.hidden }))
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
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 1.25))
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

  undo() { this.exitFaceEdit(); if (this.history.undo()) setStatus('Undo') }
  redo() { this.exitFaceEdit(); if (this.history.redo()) setStatus('Redo') }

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
