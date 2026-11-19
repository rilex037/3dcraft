/**
 * Undo / redo stack for the scene.
 * Snapshots hold live object references + transforms, so adding / removing
 * objects is undoable without duplicating geometry or re-parsing GLBs.
 * Ported 1:1 from the original app (100-step limit, id-based change keys).
 */

import { applyPose, capturePose } from './boneEditor'

export interface EngineLike {
  objs: any[]
  lgt: any[]
  scene: any
  sel: any
  lightsOn: boolean
  select(r: any): void
  selRevealHint(): void
  syncL(): void
  dirty: boolean
}

interface Snap {
  o: Array<[any, any, any, any, any]> // root, position, quaternion, scale, bone pose
  l: Array<[any, any, any, number, number, number, number]> // light, pos, quat, color, intensity, distance, angle
}

const snap = (e: EngineLike): Snap => ({
  o: e.objs.map(r => [r, r.position.clone(), r.quaternion.clone(), r.scale.clone(), capturePose(r)]),
  l: e.lgt.map(c => [c, c.position.clone(), c.quaternion.clone(), c.color.getHex(), c.userData.off ? c.userData.I : c.intensity, c.distance || 0, c.angle || 0]),
})

const skey = (s: Snap) =>
  JSON.stringify([s.o.map(el => [el[0].id, el[1], el[2], el[3], el[4]]), s.l.map(el => [el[0].id, ...el.slice(1)])])

export class History {
  hist: Snap[] = []
  hi = -1
  dirty = false

  constructor(private e: EngineLike) {}

  commit() {
    const s = snap(this.e)
    if (this.hist[this.hi] && skey(this.hist[this.hi]) === skey(s)) return
    this.hist.length = this.hi + 1
    this.hist.push(s)
    if (this.hist.length > 1) this.dirty = true
    if (this.hist.length > 100) this.hist.shift()
    this.hi = this.hist.length - 1
  }

  restore(s: Snap) {
    const e = this.e
    ;[...e.objs].forEach(r => {
      if (!s.o.some(el => el[0] === r)) {
        e.scene.remove(r)
        e.objs.splice(e.objs.indexOf(r), 1)
      }
    })
    ;[...e.lgt].forEach(c => {
      if (!s.l.some(el => el[0] === c)) {
        e.scene.remove(c)
        e.lgt.splice(e.lgt.indexOf(c), 1)
      }
    })
    s.o.forEach(([r, p, q, sc, pose]) => {
      if (!e.objs.includes(r)) {
        e.scene.add(r)
        e.objs.push(r)
      }
      r.position.copy(p)
      r.quaternion.copy(q)
      r.scale.copy(sc)
      applyPose(r, pose)
    })
    s.l.forEach(([c, p, q, col, i, d, a]) => {
      if (!e.lgt.includes(c)) {
        e.scene.add(c)
        e.lgt.push(c)
      }
      c.position.copy(p)
      c.quaternion.copy(q)
      c.color.setHex(col)
      c.intensity = i
      c.distance = d
      if (c.userData.ltype === 'spot') c.angle = a
    })
    if (!e.lightsOn) e.lgt.forEach(c => { c.userData.I = c.intensity; c.intensity = 0; c.userData.off = true })
    if (e.sel && !e.objs.includes(e.sel) && !e.lgt.includes(e.sel)) e.select(null)
    else e.syncL()
    e.selRevealHint()
  }

  undo() {
    if (this.hi > 0) {
      this.hi--
      this.restore(this.hist[this.hi])
      return true
    }
    return false
  }

  redo() {
    if (this.hi < this.hist.length - 1) {
      this.hi++
      this.restore(this.hist[this.hi])
      return true
    }
    return false
  }

  /** Reset the stack after loading a project. */
  reset() {
    this.hist = [snap(this.e)]
    this.hi = 0
    this.dirty = false
  }
}
