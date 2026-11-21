// Packs the asset folders into one file the app reads: public/materials.3dmat
//
//   assets/mats/<material>_<map>.<ext>   _a albedo   _h height   _r roughness   _n normal (OpenGL, +Y up)
//       prefix = material name (ground1, wall1, ...); a material may have any
//       subset of maps (missing ones fall back to defaults)
//   assets/masks/<name>.<ext>            blend masks (mask_dirt_splatter.png -> "dirt_splatter")
//       value = alpha channel when the image has transparency, else the red channel
//
// Every material and mask also gets a 64x64 thumbnail generated here (needs `sharp`;
// without it the pack is still written, the app just falls back / shows names only).
//
// File layout:  "3DMT" | u32 version(2) | u32 jsonLen | json | blob data
import { readdirSync, readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const matDir = join(root, 'assets', 'mats')
const maskDir = join(root, 'assets', 'masks')
const out = join(root, 'public', 'materials.3dmat')
const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' }
const THUMB = 64

let sharp = null
try { sharp = (await import('sharp')).default } catch { console.warn('sharp not installed — run `npm install`; packing WITHOUT thumbnails') }

const list = d => (existsSync(d) ? readdirSync(d).sort() : [])

// ---------- thumbnails ----------

/** Material thumbnail: albedo (or flat grey when the material has none), JPEG. */
async function matThumb(file) {
  if (!sharp) return null
  const buf = file
    ? await sharp(file).resize(THUMB, THUMB, { fit: 'cover' }).flatten({ background: '#000' }).jpeg({ quality: 88 }).toBuffer()
    : await sharp({ create: { width: THUMB, height: THUMB, channels: 3, background: { r: 154, g: 160, b: 166 } } }).jpeg({ quality: 88 }).toBuffer()
  return { buf, t: 'image/jpeg' }
}

/** Mask thumbnail: the mask VALUE as greyscale (white = fully applied). Same value rule as the app. */
async function maskThumb(file) {
  if (!sharp) return null
  const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const n = info.width * info.height
  let useAlpha = false
  for (let i = 0; i < n; i++) if (data[i * 4 + 3] < 255) { useAlpha = true; break }
  const g = Buffer.alloc(n)
  for (let i = 0; i < n; i++) g[i] = data[i * 4 + (useAlpha ? 3 : 0)]
  const buf = await sharp(g, { raw: { width: info.width, height: info.height, channels: 1 } })
    .resize(THUMB, THUMB, { fit: 'cover' }).png({ compressionLevel: 9 }).toBuffer()
  return { buf, t: 'image/png' }
}

// ---------- gather ----------

const groups = new Map()
for (const f of list(matDir)) {
  const m = /^(.+)_([ahrn])\.(png|jpe?g|webp)$/i.exec(f)
  if (!m) { console.warn('skip (name must be <material>_<a|h|r|n>.<ext>):', f); continue }
  const name = m[1], kind = m[2].toLowerCase(), ext = m[3].toLowerCase()
  if (!groups.has(name)) groups.set(name, {})
  groups.get(name)[kind] = { file: f, mime: MIME[ext] }
}

const maskFiles = []
for (const f of list(maskDir)) {
  const m = /^(.+)\.(png|jpe?g|webp)$/i.exec(f)
  if (!m) { console.warn('skip (mask must be an image):', f); continue }
  maskFiles.push({ name: m[1].replace(/^mask_/i, ''), file: f, mime: MIME[m[2].toLowerCase()] })
}

// ---------- pack ----------

const blobs = []
let off = 0
const put = (buf, t) => { const e = { o: off, l: buf.length, t }; blobs.push(buf); off += buf.length; return e }

const materials = []
for (const [name, maps] of groups) {
  const e = { name }
  for (const k of ['a', 'h', 'r', 'n']) if (maps[k]) e[k] = put(readFileSync(join(matDir, maps[k].file)), maps[k].mime)
  const th = await matThumb(maps.a ? join(matDir, maps.a.file) : null)
  if (th) e.th = put(th.buf, th.t)
  materials.push(e)
}

const masks = []
for (const mk of maskFiles) {
  const e = { name: mk.name, m: put(readFileSync(join(maskDir, mk.file)), mk.mime) }
  const th = await maskThumb(join(maskDir, mk.file))
  if (th) e.th = put(th.buf, th.t)
  masks.push(e)
}

const json = Buffer.from(JSON.stringify({ v: 2, thumb: THUMB, materials, masks }))
const head = Buffer.alloc(12)
head.write('3DMT', 0, 'ascii')
head.writeUInt32LE(2, 4)
head.writeUInt32LE(json.length, 8)
mkdirSync(dirname(out), { recursive: true })
writeFileSync(out, Buffer.concat([head, json, ...blobs]))
console.log(`packed ${materials.length} materials, ${masks.length} masks -> public/materials.3dmat (${(off / 1048576).toFixed(1)} MB)`,
  '\n  materials:', materials.map(m => m.name + ':' + ['a', 'h', 'r', 'n'].filter(k => m[k]).join('') + (m.th ? '+thumb' : '')).join('  '),
  '\n  masks:    ', masks.map(m => m.name + (m.th ? '+thumb' : '')).join('  ') || '(none)')
