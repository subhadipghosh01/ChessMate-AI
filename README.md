# SOLARIS: DROP

A launchable, full-stack **3D multiplayer coastal battle royale** inspired by Free Fire's fast shrinking-zone combat and Los Santos' golden-hour urban atmosphere.

Built with **Three.js (WebGL)**, **Node.js + Express + Socket.io** (authoritative 20Hz game server), and **SQLite (`node:sqlite`)** for persistent accounts, unlocks, match history, and leaderboards.

## Features

- **Golden-Hour Coastal City (`SOLARIS BAY`)**: Custom GLSL sunset sky dome with Mie sun scattering & clouds, animated Fresnel ocean shader with shoreline foam, vertex-colored island terrain, distant mountain silhouettes, 4-lane boulevards with PBR asphalt/crosswalks/sidewalks, glass office towers, Vinewood stucco shops, gas station canopy, industrial warehouses & shipping containers, hillside villas, wooden marina pier with bobbing boats, palm/oak/cypress trees, billboards, streetlights, and parked clearcoat vehicles.
- **Real Articulated 3D Characters & Weapons**: Procedurally animated humanoids (idle, jog, sprint, crouch, aim, recoil, parachute drop, elimination) with **6 unlockable outfits** and **5 weapon finishes**, plus detailed 3D models for *M9 Tact*, *Vektor SMG*, *SOL-47*, *Striker 12*, *Aegis SR*, and airdrop-only *Gold Scar-X*.
- **Authoritative Multiplayer + AI Squads**: Public quick-deploy matchmaking and private 5-character rooms. Empty slots automatically fill with tactical AI bots that loot, rotate inside the shrinking safe zone, strafe, and fight each other.
- **Battle Royale Loop**: Parachute drop-in, ground loot + auto-pickup ammo/armor/medkits, shrinking multi-phase storm wall, overhead supply-drop plane with red flare crate, third-person over-the-shoulder camera with wall-collision pull-in and ADS zoom, live radar minimap + `TAB` tactical map, kill feed, damage feedback, and **BOOYAH!** summary.
- **Real SQLite Database (`data/solaris.db`)**: WAL-mode relational schema (`users`, `sessions`, `unlocks`, `matches`, `match_players`) with `bcryptjs` password hashing, guest quick-deploy accounts, persistent credits/XP/levels, outfit & camo store, global leaderboard, and match history.

## Controls

| Action | Key / Input |
| :--- | :--- |
| Move | `W` `A` `S` `D` |
| Aim / Look | Mouse (click canvas for Pointer Lock) |
| Fire | Left Click |
| Aim Down Sights (Zoom) | Right Click |
| Sprint / Crouch / Jump | `Shift` / `C` / `Space` |
| Reload | `R` |
| Pick Up / Loot Airdrop | `E` or `F` |
| Use Medkit | `H` or `Q` |
| Switch Weapon | `1` `2` `3` or Scroll |
| Full Tactical Map | Hold `Tab` |
| Mute / Unmute Audio | `M` |

## Quick Start

Requires **Node.js >= 22.5** (uses built-in `node:sqlite`).

```bash
npm install
npm run build
npm start
```

Then open `http://localhost:3000`.
