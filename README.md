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
- **Serverless P2P Multiplayer (`@dimchansky/meshpost` 0.4.1):**
  - Up to **4 active players** + **28 spectators/lobby visitors** (`maxPeers: 32`) per room over a resilient `publicSignaling` pool (port-443 Nostr relays + public MQTT brokers + instant same-browser `BroadcastChannel` local tabs + optional hosted Cloudflare WebSocket relay on `dimchansky.github.io` and custom `Signaling WS URL` in **Settings → Network**).
  - **Unified E2E Signaling Encryption & Stealth Rooms:** Explicit **Room Password** (`Show`/`Hide`), optional **Private Topic** (`pt: 1`) HKDF stealth topics that hide room names on public relays, persisted last room/password/stealth preferences, **NEW RANDOM ROOM** generator, compact single-parameter `#c=...` invite links, and persistent diagnostics for `clock-skew`, `decrypt-failed`, and `auth-failed`.
  - **Verifiable Pilot Identity & Instant `F5` Ship Reclaim:** Persistent WebCrypto `ECDSA P-256` Pilot ID (`Settings → Network` with one-click `New ID` rotation) cryptographically bound to each peer's WebRTC DTLS fingerprint (`✓` verified badge in Lobby), instant `F5` ghost-session eviction, and Lamport-safe automatic ship/spectator reclaim on page reload.
  - **Single-Responsibility Protocol Channels (`PROTO_VERSION = 2`):** Authentic 3D Multiplayer Lobby (4 live spinning ships + Spectate) and Name/Score entry screen, `createPeerState` (`nw-presence`) replicated lobby/slot/away state, `createCodecChannel` (`nw-state` compact binary DataView + `nw-combat` validated `HIT`/`SAT` events), anti-spoof `createRpc` (`nw-ping`) RTT & clock-offset diagnostics (`⚠ Clock` badge + interactive `Ping` button), adaptive snapshot interpolation buffer, and Cloak power-ups.
  - **Built-in P2P Voice Chat v2 (`createVoice`):** Tagged voice streams (`streamTag: 'voice'`), always-listen incoming voice with automatic autoplay & iOS Safari audio unlock, zero-renegotiation microphone hot-swap (`switchDevice`) with automatic unplugged-device fallback, full hardware `RELEASE MIC` (`stopMic`), per-pilot `Mute` & `0–100%` volume mixer in both the Lobby and `ESC` Flight Menu (persisted per verified `Pilot ID` in `sessionStorage`), and muted/deafened-aware speaking indicators on the cockpit HUD and peer list.
- **Desktop & Mobile Cross-Play:**
  - Widescreen and classic 4:3 framing modes, customizable keyboard bindings with automatic conflict deduplication, dynamic `F1` Help screen reflecting current bindings/mouse mode, and Pointer Lock **Normal** (desktop default, with automatic keyboard fallback when unlocked) / **Reversed** mouse steering.
  - Mobile multi-touch virtual stick & action buttons (left/right handedness, sensitivity, deadzone), singularity-free gyroscope steering (with iOS Safari permission flow and calibration), dynamic HUD insets for notched phones, Screen Wake Lock, and optional Fullscreen.

---

## Controls

On desktop browsers with Pointer Lock support, **Normal Mouse (Pointer Lock)** is enabled by default — click the viewport in flight to lock the pointer, or steer with `Arrow Keys` / `WASD` whenever Pointer Lock is inactive. Switch between **Normal Mouse**, **Reversed Mouse**, and **Keyboard Only**, or remap keys (with automatic conflict resolution) in **Settings → Controls**.

| Action | Desktop (Keyboard / Mouse) | Mobile (Touch / Gyro) |
| --- | --- | --- |
| Steer Ship | Mouse (Pointer Lock, default on desktop) / `Arrow Keys` / `WASD` | Virtual Analog Stick / Gyroscope Tilt |
| Accelerate / Decelerate | `Shift` (`E`) / `Ctrl` (`Q`) | `SPD +` / `SPD −` |
| Fire Laser | `Space` / Left Click | `FIRE` |
| Homing Missile (SP) / Cloak (MP) | `Enter` / `F` / Right Click | `MISSILE` / `CLOAK` |
| Radar Zoom In / Out | `Numpad +` / `−` or `=` / `−` | `Z+` / `Z−` |
| Toggle Microphone (MP Voice) | `C` (remappable) | `MIC` |
| Help / Current Controls | `F1` | `Press F1 for help` (menu bar) |
| Exit / In-Flight Menu | `Esc` | `MENU` |
| Pause (Single-Player only) | `F2` / `P` | `MENU` |
| Respawn / Continue (when dead) | `Enter` | `TAP TO RESPAWN` / `TAP TO CONTINUE` |

---

## Multiplayer & TURN Broker Setup

1. Select **Multi Player Mode** on the title screen.
2. On the **Multiplayer Lobby** connect screen, review or edit **Pilot Callsign**, **Room Name**, **Room Password** (`Show`/`Hide`, leave empty for an unencrypted room), and optional **Private Topic** (`On — Stealth Topic` hides the room identifier on public relays). Your room preferences are remembered in `localStorage`; click **NEW RANDOM ROOM** anytime to generate a fresh room and password.
3. Click **JOIN ROOM** (opening a `#c=...` or `#room=...` invite link joins automatically). Same-browser tabs connect instantaneously via `BroadcastChannel` while remote players join over the `publicSignaling` pool (Nostr + MQTT + optional WebSocket relay) with Trickle ICE — no mode switching required.
4. In the 3D Lobby, pick one of the **4 spinning ships** (`PLAYER 1..4`) — or click **Spectate** — then confirm your name on the live score screen and press **Enter** to launch. Pressing `F5` mid-match immediately evicts your old session and reclaims your ship onto the launch screen if still free.
5. Click **Copy Invite** (in the Lobby or Name Entry top bar) to share a single `#c=...` URL containing the room name, E2E password, stealth flag, and optional custom WebSocket relay / TURN broker settings.
6. *(Optional, recommended for mobile CGNAT)* Enter your **Signaling WS URL**, **TURN Broker URL**, and **TURN API Key** (Bearer token) in **Settings → Network** (or TURN fields on **Room Connect**). Both TURN fields expect a `POST` endpoint returning `{ "iceServers": [...] }` (matching the [`@dimchansky/meshpost` Cloudflare TURN worker](https://github.com/dimchansky/meshpost)).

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
- `src/net/` — `@dimchansky/meshpost` `0.4.1` room, signaling pool, `ECDSA P-256` identity, `F5` reclaim, `PeerState`, `CodecChannel`, `RpcEndpoint`, Voice v2 preferences, adaptive snapshot interpolation buffer, Lamport slot registry, and `#c=...` invite codec.

---

## Credits

- Original **NetWars 2.06 (1993)** by Novell, Inc.
- Serverless WebRTC P2P transport powered by [`@dimchansky/meshpost`](https://github.com/dimchansky/meshpost).
- 3D rendering powered by [Three.js](https://threejs.org/).
