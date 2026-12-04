/**
 * Builds cached Three.js geometries for all 22 NetWars 2.06 models
 * in both Polygons mode (flat-shaded EGA faces + 2-vertex line faces)
 * and Lines mode (brightened wireframe edges per ch09-rendering.html L144).
 */

import * as THREE from 'three'
import { MODELS, type ModelData, type ModelName } from '../assets/models'
import { EGA_PALETTE } from '../assets/palette'
import { nwModelVertexToThree, triangulateCwFaceToCcw } from './coords'

export type GraphicsMode = 'polygons' | 'lines'

function egaColorToThree(index: number): THREE.Color {
  const hex = EGA_PALETTE[index & 15] ?? '#FFFFFF'
  return new THREE.Color(hex)
}

/** Lines-mode color brightening rule (ch09-rendering.html L144 / render.c L42-45). */
export function brightenLinesColor(colorIndex: number): number {
  let c = colorIndex & 15
  if (c < 8) c += 8
  if (c === 8) c = 7
  return c
}

export interface BuiltModelGeometries {
  readonly polyGeo: THREE.BufferGeometry | null
  readonly lineGeo: THREE.BufferGeometry | null
  readonly wireframeGeo: THREE.BufferGeometry
}

function buildModelGeometries(model: ModelData): BuiltModelGeometries {
  const verts = model.vertices.map((v) =>
    nwModelVertexToThree(v, model.scale, model.startupOffset)
  )

  const polyPositions: number[] = []
  const polyColors: number[] = []
  const linePositions: number[] = []
  const lineColors: number[] = []
  const wirePositions: number[] = []
  const wireColors: number[] = []
  const seenEdges = new Set<string>()

  const addWireEdge = (a: number, b: number, colorIdx: number): void => {
    const lo = Math.min(a, b)
    const hi = Math.max(a, b)
    const key = `${lo}:${hi}`
    if (seenEdges.has(key)) return
    seenEdges.add(key)
    const va = verts[a]!
    const vb = verts[b]!
    const col = egaColorToThree(brightenLinesColor(colorIdx))
    wirePositions.push(va[0], va[1], va[2], vb[0], vb[1], vb[2])
    wireColors.push(col.r, col.g, col.b, col.r, col.g, col.b)
  }

  for (const face of model.faces) {
    const col = egaColorToThree(face.color)
    if (face.indices.length === 2) {
      const a = face.indices[0]!
      const b = face.indices[1]!
      const va = verts[a]!
      const vb = verts[b]!
      linePositions.push(va[0], va[1], va[2], vb[0], vb[1], vb[2])
      lineColors.push(col.r, col.g, col.b, col.r, col.g, col.b)
      addWireEdge(a, b, face.color)
    } else if (face.indices.length >= 3) {
      const tris = triangulateCwFaceToCcw(face.indices)
      for (const [i0, i1, i2] of tris) {
        const v0 = verts[i0]!
        const v1 = verts[i1]!
        const v2 = verts[i2]!
        polyPositions.push(v0[0], v0[1], v0[2], v1[0], v1[1], v1[2], v2[0], v2[1], v2[2])
        polyColors.push(col.r, col.g, col.b, col.r, col.g, col.b, col.r, col.g, col.b)
      }
      for (let i = 0; i < face.indices.length; i++) {
        const a = face.indices[i]!
        const b = face.indices[(i + 1) % face.indices.length]!
        addWireEdge(a, b, face.color)
      }
    }
  }

  let polyGeo: THREE.BufferGeometry | null = null
  if (polyPositions.length > 0) {
    polyGeo = new THREE.BufferGeometry()
    polyGeo.setAttribute('position', new THREE.Float32BufferAttribute(polyPositions, 3))
    polyGeo.setAttribute('color', new THREE.Float32BufferAttribute(polyColors, 3))
    polyGeo.computeVertexNormals()
  }

  let lineGeo: THREE.BufferGeometry | null = null
  if (linePositions.length > 0) {
    lineGeo = new THREE.BufferGeometry()
    lineGeo.setAttribute('position', new THREE.Float32BufferAttribute(linePositions, 3))
    lineGeo.setAttribute('color', new THREE.Float32BufferAttribute(lineColors, 3))
  }

  const wireframeGeo = new THREE.BufferGeometry()
  wireframeGeo.setAttribute('position', new THREE.Float32BufferAttribute(wirePositions, 3))
  wireframeGeo.setAttribute('color', new THREE.Float32BufferAttribute(wireColors, 3))

  return { polyGeo, lineGeo, wireframeGeo }
}

/** Compute bounding sphere radius around origin in Three.js units (matches buildModelGeometries). */
export function computeModelRadius(name: ModelName): number {
  const model: ModelData = MODELS[name]
  let maxDistSq = 0
  for (const v of model.vertices) {
    const [x, y, z] = nwModelVertexToThree(v, model.scale, model.startupOffset)
    const dSq = x * x + y * y + z * z
    if (dSq > maxDistSq) maxDistSq = dSq
  }
  return Math.max(0.1, Math.sqrt(maxDistSq))
}

export class ModelCache {
  private readonly cache = new Map<ModelName, BuiltModelGeometries>()
  private readonly radiusCache = new Map<ModelName, number>()
  private readonly polyMat = new THREE.MeshBasicMaterial({
    vertexColors: true,
    side: THREE.FrontSide
  })
  private readonly lineMat = new THREE.LineBasicMaterial({
    vertexColors: true
  })

  getRadius(name: ModelName): number {
    let r = this.radiusCache.get(name)
    if (r === undefined) {
      r = computeModelRadius(name)
      this.radiusCache.set(name, r)
    }
    return r
  }

  getGeometries(name: ModelName): BuiltModelGeometries {
    let entry = this.cache.get(name)
    if (!entry) {
      entry = buildModelGeometries(MODELS[name])
      this.cache.set(name, entry)
    }
    return entry
  }

  createObject(name: ModelName, mode: GraphicsMode): THREE.Group {
    const geom = this.getGeometries(name)
    const group = new THREE.Group()
    if (mode === 'lines') {
      group.add(new THREE.LineSegments(geom.wireframeGeo, this.lineMat))
    } else {
      if (geom.polyGeo) {
        group.add(new THREE.Mesh(geom.polyGeo, this.polyMat))
      }
      if (geom.lineGeo) {
        group.add(new THREE.LineSegments(geom.lineGeo, this.lineMat))
      }
    }
    return group
  }

  dispose(): void {
    for (const entry of this.cache.values()) {
      entry.polyGeo?.dispose()
      entry.lineGeo?.dispose()
      entry.wireframeGeo.dispose()
    }
    this.cache.clear()
    this.polyMat.dispose()
    this.lineMat.dispose()
  }
}
