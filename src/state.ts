import { reactive } from 'vue'

/**
 * Reactive UI state shared between the three.js engine and the Vue components.
 * The engine writes; the components read and call engine methods.
 * All transform / light / slider values are kept as strings, exactly like the
 * original DOM-based implementation, so formatting behaviour is identical.
 */

export type Tool = 'select' | 'translate' | 'rotate' | 'scale'
export type LightType = 'directional' | 'point' | 'spot'

export interface TransformFields {
  p: string[]; r: string[]; s: string[]; z: string[]
  isLight: boolean
}

export interface LightPanelState {
  type: LightType
  color: string
  intensity: string
  dist: string
  angle: string
  /** per-light shadow casting (global Shadows toggle still gates everything) */
  cast: boolean
}

/** One row of the outliner (a scene root object or a light). */
export interface OutlinerItem {
  /** three.js object id — used to find the live object on click */
  id: number
  name: string
  kind: 'model' | 'image' | 'poly' | 'light'
  /** human type label shown as the row chip ('Block mesh', 'Sun', …) */
  typeLabel: string
  hidden: boolean
  selected: boolean
  /** the primary (last picked) selection */
  primary: boolean
}

export interface ItemPropsState {
  /** what kind of thing is selected — drives the properties panel sections */
  kind: 'model' | 'image' | 'poly' | 'light' | null
  rough: string
  metal: string
  /** emission color (hex string) and intensity — PBR meshes only */
  emc: string
  emiI: string
}

/** World-coordinate readout under the cursor / of the selection (coords gizmo). */
export interface CoordsState {
  gx: string; gy: string; gz: string; hasG: boolean
  sx: string; sy: string; sz: string; hasS: boolean
}

export interface AppState {
  status: string
  hint: boolean

  // stats (dock)
  tris: string
  selTris: string | null

  // selection box
  selboxVisible: boolean
  selName: string
  selMode: string
  selCast: boolean
  selMip: boolean

  // transform box
  tboxVisible: boolean
  trsVisible: boolean
  trzVisible: boolean
  tu: string
  tlock: boolean
  tf: TransformFields
  /** bumped on every refreshT; components re-apply values to the inputs */
  tfRev: number
  /** true when refreshT was called with force (unit change / object switch) */
  tfForce: boolean

  // light panel (selected light, shown inside the properties panel)
  light: LightPanelState | null

  // outliner (right column): one row per scene object / light
  outliner: OutlinerItem[]
  outFilter: string
  outKind: 'all' | 'mesh' | 'poly' | 'light'

  // properties panel: what is selected + its material slider values
  item: ItemPropsState

  // coords gizmo readout
  coords: CoordsState

  // poly toolkit (selected poly object)
  polyVisible: boolean
  poly: { face: number | null; faceCount: number; tess: number; uvTile: string; dispScale: string; rough: string; bump: string; crease: string; scale: string; editing: boolean; mode: 'object' | 'vertex' | 'edge' | 'face'; loopCut: boolean; vertCount: number; edgeCount: number; paint: boolean; mat: string; mask: string; brush: number }
  /** material library names (from materials.3dmat) + 64px thumbnail URLs (same order, '' = none) */
  mats: string[]
  matThumbs: string[]
  /** blend mask names + thumbnail URLs; poly.mask '' = no mask */
  masks: string[]
  maskThumbs: string[]
  /** screen-space brush outline (client px), driven by the engine */
  brushCursor: { x: number; y: number; show: boolean }

  // bone posing (skinned models)
  boneEdit: { available: boolean; active: boolean; selBone: string | null }

  // camera mode
  camMode: boolean
  lens: string
  blur: string

  // global panel
  panelVisible: boolean
  /** left "Global settings" drawer — collapsed until the upper-left button opens it */
  globalOpen: boolean
  global: {
    wire: boolean
    snap: boolean
    grid: boolean
    lightsOn: boolean
    shadow: boolean
    /** metres from the camera that get sun shadows; 0 = fit the whole scene */
    shadowDist: number
    am: string
    en: string
    ex: string
    bg: string
    bgenv: boolean
  }

  // dock / chrome
  dockVisible: boolean
  shotBtnVisible: boolean
  sframe: { visible: boolean; w: number; h: number }

  tool: Tool
}

export const store = reactive<AppState>({
  status: 'Alt+LMB orbit · Alt+MMB pan · Alt+RMB / wheel zoom · F focus · H hide/show · Del delete',
  hint: true,

  tris: '0',
  selTris: null,

  selboxVisible: false,
  selName: '',
  selMode: 'pbr',
  selCast: true,
  selMip: true,

  tboxVisible: false,
  trsVisible: true,
  trzVisible: true,
  tu: '1',
  tlock: true,
  tf: { p: ['0', '0', '0'], r: ['0', '0', '0'], s: ['1', '1', '1'], z: ['0', '0', '0'], isLight: false },
  tfRev: 0,
  tfForce: true,

  light: null,

  outliner: [],
  outFilter: '',
  outKind: 'all',

  item: { kind: null, rough: '0.8', metal: '0', emc: '#000000', emiI: '1' },

  coords: { gx: '0', gy: '0', gz: '0', hasG: false, sx: '0', sy: '0', sz: '0', hasS: false },

  polyVisible: false,
  poly: { face: null, faceCount: 0, tess: 1, uvTile: '1', dispScale: '0.03', rough: '0.8', bump: '1', crease: '40', scale: '0', editing: false, mode: 'object', loopCut: false, vertCount: 0, edgeCount: 0, paint: false, mat: '', mask: '', brush: 120 },
  mats: [],
  matThumbs: [],
  masks: [],
  maskThumbs: [],
  brushCursor: { x: 0, y: 0, show: false },

  boneEdit: { available: false, active: false, selBone: null },

  camMode: false,
  lens: '32',
  blur: '3',

  panelVisible: true,
  globalOpen: false,
  global: {
    wire: false,
    snap: true,
    grid: true,
    lightsOn: true,
    shadow: true,
    shadowDist: 0,
    am: '0.4',
    en: '1',
    ex: '1',
    bg: '#2a2a2e',
    bgenv: false,
  },

  dockVisible: true,
  shotBtnVisible: false,
  sframe: { visible: false, w: 0, h: 0 },

  tool: 'translate',
})

export const setStatus = (t: string) => { store.status = t }
