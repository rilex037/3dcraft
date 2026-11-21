import * as THREE from 'three'
import { SceneEngine } from './SceneEngine'
import * as polyKit from './polyKit'

/** Engine singleton — created once App mounts the #wrap container. */
let engine: SceneEngine | null = null

export function initEngine(wrap: HTMLElement): SceneEngine {
  if (!engine) engine = new SceneEngine(wrap)
  return engine
}

export function getEngine(): SceneEngine {
  if (!engine) throw new Error('Engine not initialised — call initEngine first')
  return engine
}

// exposed for console debugging / automated tests
if (typeof window !== 'undefined') {
  ;(window as any).__eng = { getEngine, initEngine, THREE, polyKit }
}
