import * as THREE from 'three'
import type { SceneEngine } from './SceneEngine'
import { store } from '../state'

/**
 * Quick posing tool for skinned models.
 *
 * When activated for a selection that contains a SkinnedMesh it shows a
 * skeleton helper plus a clickable handle on every bone. Dragging a handle
 * rotates that bone in all directions mapped to camera axes (horizontal drag
 * = rotate around the camera's up axis, vertical drag = around the camera's
 * right axis) — it feels like a move tool, but applies rotations, so joints
 * never stretch. "Reset pose" restores the bind pose captured at activation.
 *
 * Self-contained on purpose: it owns its own raycasting, pointer handling and
 * helpers; the engine only creates it, calls update() per frame, and gates
 * its own picking while a bone drag is in progress.
 */

const ROT_SPEED = 0.01 // radians per pixel

export class BoneEditor {
  active = false
  dragging = false
  /** true between a pointerdown on a handle and pointerup — the engine uses
   *  it to suppress its own click-select */
  clicked = false
  /** armed by a pointerdown that hit a handle; the ONLY way onMove rotates.
   *  Prevents stale drag state from hijacking later drags (e.g. alt+orbit). */
  private pending = false

  private root: any = null
  private helper: any = null
  private markers: any[] = []
  private bones: any[] = []
  private bind: Array<[any, THREE.Quaternion, THREE.Vector3]> = []
  private bone: any = null
  private marker: any = null

  // drag state
  private px = 0
  private py = 0
  private tx = 0
  private ty = 0
  private startQ = new THREE.Quaternion()
  private parentQ = new THREE.Quaternion()

  private ray = new THREE.Raycaster()
  private ndc = new THREE.Vector2()
  private _v1 = new THREE.Vector3()
  private _v2 = new THREE.Vector3()
  private _q1 = new THREE.Quaternion()
  private _q2 = new THREE.Quaternion()
  private _q3 = new THREE.Quaternion()

  private geo = new THREE.SphereGeometry(0.035, 8, 6)
  private mat = new THREE.MeshBasicMaterial({ color: 0xffcc00, depthTest: false, transparent: true, opacity: 0.85, toneMapped: false })
  private matSel = new THREE.MeshBasicMaterial({ color: 0xff4400, depthTest: false, toneMapped: false })

  constructor(private e: SceneEngine) {
    const cv = (e as any).cv as HTMLCanvasElement
    cv.addEventListener('pointerdown', ev => this.onDown(ev), true)
    addEventListener('pointermove', ev => this.onMove(ev), true)
    addEventListener('pointerup', ev => this.onUp(ev), true)
    addEventListener('blur', () => { this.dragging = false })
  }

  /** Pointer world ray against the bone handles. */
  private pick(ev: PointerEvent) {
    const cv = (this.e as any).cv as HTMLCanvasElement
    const r = cv.getBoundingClientRect()
    this.ndc.set((ev.clientX - r.left) / r.width * 2 - 1, -(ev.clientY - r.top) / r.height * 2 + 1)
    this.ray.setFromCamera(this.ndc, (this.e as any).camera)
    return this.ray.intersectObjects(this.markers, false)[0] || null
  }

  private onDown(ev: PointerEvent) {
    this.pending = false
    if (!this.active || ev.button !== 0 || ev.altKey) return
    const hit = this.pick(ev)
    if (!hit) { this.marker = null; this.bone = null; this.clicked = false; this.moved = false; return }
    this.pending = true
    this.marker = hit.object
    this.bone = this.marker.userData.bone
    this.clicked = true
    store.boneEdit.selBone = this.bone.name || '(bone)'
    this.dragging = false // becomes a drag only once the pointer moves
    this.px = ev.clientX
    this.py = ev.clientY
    this.tx = 0
    this.ty = 0
    this.startQ.copy(this.bone.quaternion)
    this.bone.parent.getWorldQuaternion(this.parentQ)
    this.moved = false
  }
  private moved = false

  private onMove(ev: PointerEvent) {
    if (!this.pending || !this.bone || ev.buttons !== 1) return
    const dx = ev.clientX - this.px, dy = ev.clientY - this.py
    if (!this.moved && Math.hypot(dx, dy) < 3) return
    if (!this.moved) { this.moved = true; this.dragging = true }
    this.px = ev.clientX
    this.py = ev.clientY
    this.tx += dx
    this.ty += dy

    // screen-space rotation delta from drag start: yaw around camera up,
    // pitch around camera right — applied onto the pose the drag started from
    const cam = (this.e as any).camera
    this._v1.setFromMatrixColumn(cam.matrixWorld, 0) // camera right
    this._v2.setFromMatrixColumn(cam.matrixWorld, 1) // camera up
    this._q1.setFromAxisAngle(this._v2, this.tx * ROT_SPEED)
    this._q2.setFromAxisAngle(this._v1, this.ty * ROT_SPEED)
    const dq = this._q1.multiply(this._q2)

    // apply in world space, convert back to the bone's parent space
    const worldStart = this._q3.copy(this.parentQ).multiply(this.startQ)
    const worldNew = dq.multiply(worldStart)
    this.bone.quaternion.copy(this.parentQ).invert().multiply(worldNew)
  }

  private onUp(_ev: PointerEvent) {
    this.pending = false
    if (!this.active) { this.dragging = false; this.clicked = false; return }
    if (this.moved && this.dragging) (this.e as any).commit()
    this.dragging = false
    this.moved = false
    this.clicked = false
  }

  /** Enable / disable the editor for the current selection. */
  setActive(v: boolean) {
    if (v === this.active) return
    if (v) {
      const root = (this.e as any).sel
      if (!root) return
      let sk: any = null
      root.traverse((o: any) => { if (o.isSkinnedMesh && !sk) sk = o })
      if (!sk) { store.boneEdit.available = false; return }
      this.root = root
      this.bones = sk.skeleton.bones
      this.bind = this.bones.map((b: any) => [b, b.quaternion.clone(), b.position.clone()])
      this.helper = new THREE.SkeletonHelper(root)
      this.helper.material.depthTest = false
      this.helper.material.transparent = true
      this.helper.renderOrder = 999
      ;(this.e as any).scene.add(this.helper)
      this.markers = this.bones.map((b: any) => {
        const m = new THREE.Mesh(this.geo, this.mat)
        m.renderOrder = 1000
        m.userData.bone = b
        ;(this.e as any).scene.add(m)
        return m
      })
      // gizmo and bone handles fight for clicks — hide the gizmo while posing
      ;(this.e as any).tc.enabled = false
      ;(this.e as any).tc.visible = false
      this.bone = null
      this.marker = null
      store.boneEdit.selBone = null
    } else {
      if (this.helper) (this.e as any).scene.remove(this.helper)
      this.helper = null
      this.markers.forEach((m: any) => (this.e as any).scene.remove(m))
      this.markers = []
      this.bones = []
      this.bind = []
      this.bone = this.marker = null
      ;(this.e as any).tc.enabled = (this.e as any).tool !== 'select'
      ;(this.e as any).att()
    }
    this.active = v
    store.boneEdit.active = v
  }

  /** Called once per frame from the engine loop. */
  update() {
    if (!this.active) return
    this.markers.forEach((m: any, i: number) => {
      m.position.setFromMatrixPosition(this.bones[i].matrixWorld)
      m.material = this.bones[i] === this.bone ? this.matSel : this.mat
    })
  }

  /** Restore the bind pose captured when the editor was activated. */
  reset() {
    if (!this.active) return
    this.bind.forEach(([b, q, p]) => {
      b.quaternion.copy(q)
      b.position.copy(p)
    })
    this.bone = null
    store.boneEdit.selBone = null
  }

  /** True when the current selection contains a skinned mesh. */
  static hasSkin(root: any): boolean {
    let s = false
    root && root.traverse((o: any) => { if (o.isSkinnedMesh) s = true })
    return s
  }
}

// ---------- pose serialization (shared by undo history and project save/load) ----------

/** First SkinnedMesh under `root`, or null. */
export function skinnedOf(root: any): any {
  let sk: any = null
  root && root.traverse((o: any) => { if (o.isSkinnedMesh && !sk) sk = o })
  return sk
}

/**
 * Capture the current pose of a model as `{ [boneName]: [qx,qy,qz,qw,px,py,pz] }`
 * (local-space bone quaternions + positions). Returns null for non-skinned roots.
 */
export function capturePose(root: any): any {
  const sk = skinnedOf(root)
  if (!sk) return null
  const pose: any = {}
  sk.skeleton.bones.forEach((b: any, i: number) => {
    pose[b.name || 'bone' + i] = [...b.quaternion.toArray(), ...b.position.toArray()]
  })
  return pose
}

/** Apply a pose captured by capturePose() (bones matched by name; missing bones untouched). */
export function applyPose(root: any, pose: any) {
  if (!pose) return
  const sk = skinnedOf(root)
  if (!sk) return
  sk.skeleton.bones.forEach((b: any, i: number) => {
    const d = pose[b.name || 'bone' + i]
    if (d) {
      b.quaternion.fromArray(d.slice(0, 4))
      b.position.fromArray(d.slice(4))
    }
  })
}
