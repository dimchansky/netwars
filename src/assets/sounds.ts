/**
 * NetWars 2.06 PC-speaker sound effect tables (effects 0..5).
 * Indexed strictly by effect number (snd_tbl_0..snd_tbl_5; note snd_tbl_5 precedes
 * snd_tbl_4 in src/sound.asm).
 *
 * Each entry is a PIT channel-2 divisor played for 1 timer tick (18.2065 Hz, ~54.925 ms).
 * Tone frequency in Hz = 1193182 / divisor.
 */
export const PIT_CLOCK_HZ = 1_193_182
export const SOUND_TICK_HZ = 1_193_182 / 65_536

export const SOUND_TABLES: readonly (readonly number[])[] = [
  [8192, 4096, 8192, 10240, 12288, 14336, 16384, 18432, 20480, 22528, 24576, 26624, 28672, 30720, 32768, 34816], // Effect 0
  [1024, 2048, 4096, 8192, 16384, 32768, 36864, 40960], // Effect 1
  [1664, 1664, 1152, 1152], // Effect 2
  [1792, 1792, 2304, 2304, 1792, 1792, 2304, 2304], // Effect 3
  [8192, 4096, 8448, 4352, 8704, 4608], // Effect 4
  [5120, 1536, 6144, 10240, 14336, 18432, 22528, 26624, 30720, 34816], // Effect 5
] as const
