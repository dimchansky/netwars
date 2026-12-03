# NetWars — Browser Edition

[![CI](https://github.com/dimchansky/netwars/actions/workflows/ci.yml/badge.svg)](https://github.com/dimchansky/netwars/actions/workflows/ci.yml)
[![Deploy to GitHub Pages](https://github.com/dimchansky/netwars/actions/workflows/deploy.yml/badge.svg)](https://github.com/dimchansky/netwars/actions/workflows/deploy.yml)

**Play Live:** https://dimchansky.github.io/netwars/

A faithful, high-resolution browser reimplementation of **NetWars 2.06 (Novell, 1993)** built with TypeScript, Three.js, Web Audio, and serverless WebRTC P2P multiplayer via [`@dimchansky/meshpost`](https://www.npmjs.com/package/@dimchansky/meshpost).

Play single-player or cross-platform P2P dogfights (desktop + mobile in the same room) directly from any static host or GitHub Pages — no game server required.

---

## Features

- **Faithful NetWars 2.06 Core:**
  - All 22 original 3D ship, alien, pod, missile, and satellite models with classic EGA flat-shaded **Polygons** and **Lines** (wireframe) modes.
  - Exact Q14 orientation math, 48-bit velocity integration, 4 alien classes (Pirates, Fighters, Guardians, Commanders / Mutants), 6 pods, homing missiles, power-up satellites, and Borland C++ 2.0 LCG RNG — verified against **1,005/1,005** golden oracle test cases.
  - Authentic **18.2065 Hz** simulation step with smooth **60–240 FPS** render interpolation across all ships, shots, and satellites.
  - Original 6-effect PC-speaker sound sequencer synthesized via Web Audio.
- **Serverless P2P Multiplayer (`@dimchansky/meshpost`):**
  - Up to **4 active players** + **28 spectators/lobby visitors** (`maxPeers: 32`) per room.
  - Lamport-clock ship slot arbitration, compact binary WebRTC data channels (`nw-state` unreliable + `nw-ctrl` reliable), shooter-decides combat with reliable `HIT`/`SAT` deduplication, Cloak power-ups, and live scoreboard.
  - Compact single-parameter `#c=...` encrypted invite links (with optional TURN credential broker support and legacy `#room=...` fallback) plus offline **Local Tabs** mode (`BroadcastChannel`) for instant local multi-tab testing.
- **Desktop & Mobile Cross-Play:**
  - Widescreen and classic 4:3 framing modes, customizable keyboard bindings, and Pointer Lock Normal/Reversed mouse steering.
  - Mobile multi-touch virtual stick & action buttons (left/right handedness, sensitivity, deadzone), singularity-free gyroscope steering (with iOS Safari permission flow and calibration), dynamic HUD insets for notched phones, Screen Wake Lock, and optional Fullscreen.

---

## Controls

| Action | Desktop (Keyboard / Mouse) | Mobile (Touch / Gyro) |
| --- | --- | --- |
| Steer Ship | `Arrow Keys` / `WASD` / Mouse (Pointer Lock) | Virtual Analog Stick / Gyroscope Tilt |
| Accelerate / Decelerate | `Shift` (`E`) / `Ctrl` (`Q`) | `SPD +` / `SPD −` |
| Fire Laser | `Space` / Left Click | `FIRE` |
| Homing Missile (SP) / Cloak (MP) | `Enter` / `F` / Right Click | `MISSILE` / `CLOAK` |
| Radar Zoom In / Out | `Numpad +` / `−` or `=` / `−` | `Z+` / `Z−` |
| Pause / In-Flight Menu | `Esc` / `F2` / `P` | `MENU` |
| Respawn / Continue (when dead) | `Enter` | `TAP TO RESPAWN` / `TAP TO CONTINUE` |

---

## Multiplayer & TURN Broker Setup

1. Click **MULTIPLAYER (P2P)** on the title screen.
2. Choose **Internet (Public MQTT)** to play across networks or **Local Tabs (Same Browser)** for instant offline testing across tabs.
3. Click **COPY INVITE LINK** and share the `#c=...` URL with friends — room name, E2E signaling password, and TURN broker settings (when configured) are packed into the single `#c=` fragment.
4. *(Optional, recommended for mobile CGNAT)* Enter your **TURN Broker URL** and **TURN API Key** (Bearer token) in the Lobby or Settings. Both are saved locally in `localStorage` and expect a `POST` endpoint returning `{ "iceServers": [...] }` (matching the [`@dimchansky/meshpost` Cloudflare TURN worker](https://github.com/dimchansky/meshpost)).

---

## Local Development & Testing

```bash
npm install
npm run dev          # Start Vite dev server
npm run typecheck    # TypeScript check (tsc --noEmit)
npm run lint         # ESLint (including strict src/core purity rules)
npm test             # Run Vitest unit & 1,005-case oracle verification suite
npm run test:e2e     # Run Playwright multi-tab P2P & mobile E2E tests
npm run build        # Production static build (respects BASE_PATH env var)
npm run preview      # Preview production dist/ locally
```

---

## Architecture

- `src/core/` — 100% pure, deterministic simulation (zero DOM, WebGL, Audio, or network imports, enforced by ESLint). Verified against golden oracle fixtures in `tests/oracle/`.
- `src/assets/` — All 22 original 3D models, 16-color EGA palette, and 6 PC-speaker sound tables.
- `src/render/` & `src/hud/` — Three.js flat-shaded/wireframe 3D renderer with pooled geometry/particles, 60–240 FPS interpolation, and 2D cockpit HUD.
- `src/audio/` — Web Audio PC-speaker synthesizer running on an independent 18.2065 Hz sequencer.
- `src/input/` — Keyboard, Pointer Lock mouse, multi-touch virtual stick/buttons, and singularity-free gyroscope steering.
- `src/net/` — `@dimchansky/meshpost` room adapter, binary protocol codecs, Lamport slot registry, `#c=...` invite codec, and TURN broker client.

---

## Credits

- Original **NetWars 2.06 (1993)** by Novell, Inc.
- Serverless WebRTC P2P transport powered by [`@dimchansky/meshpost`](https://github.com/dimchansky/meshpost).
- 3D rendering powered by [Three.js](https://threejs.org/).
