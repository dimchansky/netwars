/**
 * Standard 16-color EGA/VGA palette (mode 10h) used by NetWars 2.06.
 * Note: Color 6 is brown (#AA5500), not dark yellow.
 * Source: docs/how-netwars-works/ch16-catalogue.html
 */
export const EGA_PALETTE: readonly string[] = [
  '#000000', // 0: Black
  '#0000AA', // 1: Blue
  '#00AA00', // 2: Green
  '#00AAAA', // 3: Cyan
  '#AA0000', // 4: Red
  '#AA00AA', // 5: Magenta
  '#AA5500', // 6: Brown
  '#AAAAAA', // 7: Light Gray
  '#555555', // 8: Dark Gray
  '#5555FF', // 9: Light Blue
  '#55FF55', // 10: Light Green
  '#55FFFF', // 11: Light Cyan
  '#FF5555', // 12: Light Red
  '#FF55FF', // 13: Light Magenta
  '#FFFF55', // 14: Yellow
  '#FFFFFF' // 15: White
] as const

export interface UiColorRoles {
  readonly frame: number
  readonly instruments: number
  readonly highlight: number
  readonly alien: number
  readonly enemyMissile: number
  readonly satellite: number
  readonly pod: number
  readonly collisionFlash: number
  readonly hitFlash: number
  readonly poweredHitFlash: number
  readonly logoFaces: number
  readonly logoExtrusion: number
}

/**
 * Original 12 UI color role indices (g_colors) in normal color mode.
 */
export const UI_COLORS_NORMAL: UiColorRoles = {
  frame: 4,
  instruments: 12,
  highlight: 10,
  alien: 10,
  enemyMissile: 14,
  satellite: 15,
  pod: 13,
  collisionFlash: 10,
  hitFlash: 12,
  poweredHitFlash: 14,
  logoFaces: 12,
  logoExtrusion: 14
}

/**
 * Original 12 UI color role indices (g_colors) in /M monochrome mode.
 */
export const UI_COLORS_MONO: UiColorRoles = {
  frame: 8,
  instruments: 7,
  highlight: 15,
  alien: 7,
  enemyMissile: 15,
  satellite: 15,
  pod: 7,
  collisionFlash: 7,
  hitFlash: 7,
  poweredHitFlash: 15,
  logoFaces: 15,
  logoExtrusion: 7
}
