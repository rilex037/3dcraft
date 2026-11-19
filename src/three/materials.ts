import * as THREE from 'three'

/**
 * Material conversion & per-object texture helpers.
 * Ported 1:1 from the original single-file app.
 */

export const mats = (m: any) => (Array.isArray(m) ? m : [m])

/** Triangles of a subtree, cached on the root's userData. */
export const countTris = (r: any): number =>
  r.userData.tris ??
  (r.userData.tris = (() => {
    let n = 0
    r.traverse((o: any) => {
      if (o.userData && o.userData.skipTri) return
      const g = o.isMesh && o.geometry
      if (g) n += g.index ? g.index.count / 3 : g.attributes.position ? g.attributes.position.count / 3 : 0
    })
    return Math.round(n)
  })())

/**
 * Per-object mipmaps: off = plain bilinear at every distance (sharp but
 * shimmery); on = three.js default.
 */
export const setMip = (r: any, on: boolean) =>
  r.traverse((o: any) => {
    if (o.isMesh && o.userData.orig)
      mats(o.userData.orig).forEach((x: any) => {
        for (const k in x) {
          const t = x[k]
          if (t && t.isTexture) {
            t.generateMipmaps = on
            t.minFilter = on ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter
            t.needsUpdate = true
          }
        }
      })
  })

/** Convert a PBR material to the old-school Lambert or flat Unlit variant. */
export function conv(m: any, o: any, kind: string) {
  const p: any = {
    color: m.color ? m.color.clone() : new THREE.Color(0xffffff),
    map: m.map,
    vertexColors: m.vertexColors,
    transparent: m.transparent,
    opacity: m.opacity,
    side: m.side,
    alphaTest: m.alphaTest,
    skinning: !!o.isSkinnedMesh,
    morphTargets: !!o.morphTargetInfluences,
  }
  if (kind === 'lambert') {
    if (m.emissive) {
      p.emissive = m.emissive.clone()
      p.emissiveMap = m.emissiveMap
      p.emissiveIntensity = m.emissiveIntensity
    }
    p.aoMap = m.aoMap
    p.specular = new THREE.Color(0x000000)
    p.shininess = 0
    return new THREE.MeshPhongMaterial(p)
  }
  const n = new THREE.MeshBasicMaterial(p)
  n.toneMapped = false
  return n
}
