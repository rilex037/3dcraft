import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { MeshoptDecoder } from 'meshoptimizer/meshopt_decoder.module.js'
import { setMip } from './materials'
import { setStatus, store } from '../state'

/**
 * GLB / image importers.
 * Ported 1:1 from the original app — models are normalised to a 2-unit box
 * (unless the file ends in `_real.glb`), images become alpha-masked double
 * sided planes that cast shaped shadows.
 */

export interface LoaderCtx {
  scene: any
  renderer: any
  objs: any[]
  loader: any
  applyAll(): void
  select(r: any): void
  frame(r?: any): void
  commit(): void
}

export const makeGLTFLoader = () =>
  new GLTFLoader().setMeshoptDecoder(MeshoptDecoder)

export function addModel(ctx: LoaderCtx, file: File, pos: THREE.Vector3, sv?: any) {
  return file.arrayBuffer().then(buf => new Promise<void>(res =>
    ctx.loader.parse(buf, '', (g: any) => {
      const m = g.scene, root = new THREE.Group()
      root.add(m)
      root.userData = { name: file.name.replace(/\.glb$/i, ''), buf, key: (sv && sv.key) || Math.random().toString(36).slice(2) }
      m.traverse((o: any) => { if (o.isMesh) { o.userData.orig = o.material; o.userData.root = root } })
      const b = new THREE.Box3().setFromObject(m), s = b.getSize(new THREE.Vector3()), c = b.getCenter(new THREE.Vector3())
      const k = /_real\.glb$/i.test(file.name) ? 1 : 2 / Math.max(s.x, s.y, s.z, 1e-6)
      m.scale.multiplyScalar(k)
      root.userData.normK = k // import scale-to-fit factor; export divides it out so files keep their original size
      m.position.set(-c.x * k, -b.min.y * k, -c.z * k)
      root.position.copy(pos)
      if (sv) {
        m.scale.fromArray(sv.is)
        m.position.fromArray(sv.ip)
        root.position.fromArray(sv.p)
        root.quaternion.fromArray(sv.q)
        root.scale.fromArray(sv.s)
        Object.assign(root.userData, { name: sv.name, mode: sv.mode, cast: sv.cast, mip: sv.mip, hidden: sv.hidden })
        if (sv.hidden) root.visible = false // duplicates / project loads of hidden objects stay hidden
      }
      if (root.userData.mip === false) setMip(root, false)
      ctx.scene.add(root)
      ctx.objs.push(root)
      ctx.applyAll()
      ctx.select(root)
      store.hint = false
      if (ctx.objs.length === 1) ctx.frame(root)
      setStatus('Imported ' + file.name)
      ctx.commit()
      res()
    }, (e: any) => { setStatus('Failed: ' + ((e && e.message) || e)); res() })
  ))
}

export function addImage(ctx: LoaderCtx, file: File, pos: THREE.Vector3, sv?: any) {
  return new Promise<void>(res => {
    const url = URL.createObjectURL(file)
    new THREE.TextureLoader().load(url, t => {
      URL.revokeObjectURL(url)
      t.encoding = THREE.sRGBEncoding
      t.anisotropy = ctx.renderer.capabilities.getMaxAnisotropy()
      const iw = t.image.naturalWidth || t.image.width
      const ih = t.image.naturalHeight || t.image.height
      const k = 2 / Math.max(iw, ih), pw = iw * k, ph = ih * k
      const mat = new THREE.MeshStandardMaterial({ map: t, transparent: true, side: THREE.DoubleSide, alphaTest: .01, roughness: 1, metalness: 0 })
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(pw, ph), mat)
      const m = new THREE.Group(), root = new THREE.Group()
      m.add(mesh); root.add(m)
      root.userData = { name: file.name.replace(/\.[^.]+$/, ''), img: file, key: (sv && sv.key) || Math.random().toString(36).slice(2) }
      mesh.userData.orig = mat
      mesh.userData.root = root
      // shadow pass ignores the colour map's alpha by default; these discard
      // transparent texels so the shadow follows the PNG's shape
      mesh.customDepthMaterial = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: t, alphaTest: .5 })
      mesh.customDistanceMaterial = new THREE.MeshDistanceMaterial({ map: t, alphaTest: .5 })
      m.position.set(0, ph / 2, 0)
      root.position.copy(pos)
      if (sv) {
        m.scale.fromArray(sv.is)
        m.position.fromArray(sv.ip)
        root.position.fromArray(sv.p)
        root.quaternion.fromArray(sv.q)
        root.scale.fromArray(sv.s)
        Object.assign(root.userData, { name: sv.name, mode: sv.mode, cast: sv.cast, mip: sv.mip, hidden: sv.hidden })
        if (sv.hidden) root.visible = false
        if (sv.mip === false) setMip(root, false)
      }
      ctx.scene.add(root)
      ctx.objs.push(root)
      ctx.applyAll()
      ctx.select(root)
      store.hint = false
      if (ctx.objs.length === 1) ctx.frame(root)
      setStatus('Imported ' + file.name)
      ctx.commit()
      res()
    }, undefined, () => { URL.revokeObjectURL(url); setStatus('Image failed'); res() })
  })
}
