import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { MODELS } from '../../src/assets/models'
import { identityOrientation } from '../../src/core/constants'
import {
  nwModelVertexToThree,
  nwOriToThreeMatrix4,
  nwPosToThree,
  triangulateCwFaceToCcw,
  WORLD_SCALE
} from '../../src/render/coords'
import { brightenLinesColor } from '../../src/render/meshes'

describe('NetWars -> Three.js coordinate & winding transforms (ADR-003)', () => {
  it('maps identity orientation to Three.js identity with determinant +1', () => {
    const m = nwOriToThreeMatrix4(identityOrientation())
    expect(m.determinant()).toBeCloseTo(1, 6)
    const forward = new THREE.Vector3(0, 0, -1).applyMatrix4(m)
    const right = new THREE.Vector3(1, 0, 0).applyMatrix4(m)
    const up = new THREE.Vector3(0, 1, 0).applyMatrix4(m)
    expect(forward.toArray()).toEqual([0, 0, -1])
    expect(right.toArray()).toEqual([1, 0, 0])
    expect(up.toArray()).toEqual([0, 1, 0])
  })

  it('maps positions via proper 180° X rotation without mirroring', () => {
    const p = nwPosToThree([64, 128, 256])
    expect(p.toArray()).toEqual([1, -2, -4])
  })

  it('produces outward CCW normals on pod model faces after CW->CCW reversal', () => {
    const pod = MODELS.pod
    const verts = pod.vertices.map((v) => nwModelVertexToThree(v, pod.scale))
    // Every pod face is outward from origin (0,0,0)
    for (const face of pod.faces) {
      if (face.indices.length < 3) continue
      const tris = triangulateCwFaceToCcw(face.indices)
      for (const [i0, i1, i2] of tris) {
        const v0 = new THREE.Vector3(...verts[i0]!)
        const v1 = new THREE.Vector3(...verts[i1]!)
        const v2 = new THREE.Vector3(...verts[i2]!)
        const normal = new THREE.Vector3().subVectors(v1, v0).cross(new THREE.Vector3().subVectors(v2, v0))
        const centroid = new THREE.Vector3().add(v0).add(v1).add(v2).divideScalar(3)
        expect(normal.dot(centroid)).toBeGreaterThan(0)
      }
    }
  })

  it('applies startupOffset on title_model_b and scale factor', () => {
    const v = nwModelVertexToThree([0, 0, 0], 0, MODELS.title_model_b.startupOffset)
    expect(v).toEqual([464 * WORLD_SCALE, -384 * WORLD_SCALE, 0])
  })

  it('brightens Lines-mode colors per ch09-rendering.html', () => {
    expect(brightenLinesColor(0)).toBe(7) // 0 -> 8 -> 7
    expect(brightenLinesColor(4)).toBe(12)
    expect(brightenLinesColor(8)).toBe(7)
    expect(brightenLinesColor(15)).toBe(15)
  })
})
