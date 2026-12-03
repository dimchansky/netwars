/**
 * Pure radar blip projection math (src/radar.c, ch15-instruments.html).
 * Verified against doccheck `radar_blip`.
 */

import {
  COL_ALIEN,
  COL_ENEMY_MISSILE,
  COL_POD,
  COL_SATELLITE,
  RADAR_CX_REL,
  RADAR_CY_REL,
  SCREEN_ORIGIN_X,
  SCREEN_ORIGIN_Y
} from './constants'
import { toInt16 } from './math'
import type { Orientation, RadarBlipResult, RadarObjectKind, Vec3 } from './types'
import { computeBodyVisibility } from './visibility'

function radarModelScale(kind: RadarObjectKind): number {
  return kind === 'alien' || kind === 'pod' ? 1 : 0
}

function radarColor(kind: RadarObjectKind): number {
  switch (kind) {
    case 'alien':
      return COL_ALIEN
    case 'pod':
      return COL_POD
    case 'enemy_missile':
      return COL_ENEMY_MISSILE
    case 'satellite':
      return COL_SATELLITE
  }
}

/**
 * Compute radar blip in 640x350 screen coordinates (including origin (320, 175)).
 * Returns null if the object is too far (shift < zoom).
 */
export function computeRadarBlip(
  camPos: Vec3,
  camOri: Orientation,
  objPos: Vec3,
  kind: RadarObjectKind,
  zoom: number
): RadarBlipResult | null {
  const scale = radarModelScale(kind)
  const vis = computeBodyVisibility(camPos, camOri, objPos, scale)
  const shift = vis.displayExponent - scale

  if (shift < zoom) {
    return null
  }

  const s = shift + 8 - zoom
  // 16-bit arithmetic right shift (SAR AX, CL; s is in 8..22, s+1 in 9..23)
  const x = toInt16(vis.camX) >> s
  const y = toInt16(vis.camY) >> s
  const z = toInt16(vis.camZ) >> (s + 1)

  const px = x + RADAR_CX_REL + SCREEN_ORIGIN_X
  const planeY = RADAR_CY_REL - z + SCREEN_ORIGIN_Y
  const blipY = y + RADAR_CY_REL - z + SCREEN_ORIGIN_Y

  return {
    stalk: [
      [px, planeY],
      [px, blipY]
    ],
    blip: [px, blipY],
    color: radarColor(kind)
  }
}
