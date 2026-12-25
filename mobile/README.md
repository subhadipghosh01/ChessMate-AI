# ChessMate Android — Read-Only Screen Analyzer

Native Android (Kotlin) port of the desktop ChessMate analyzer. Uses Android `MediaProjection` for read-only screen capture, pure-Kotlin color-aware normalized cross-correlation (NCC) template matching, legal FEN/turn tracking, a local bundled **Stockfish** UCI engine, and a click-through always-on-top move arrow overlay.

> **Fair-Play Notice:** Strictly **read-only analysis** for streams, puzzles, and local practice. This app does **not** request `AccessibilityService` and does **not** perform auto-taps or interact with chess apps.

## Features

- **Live Screen Capture (`MediaProjection`):** Android 14+ foreground service with peak 8×8-cell frame-difference skipping (matches Python `capture.py`).
- **Floating Control Pill:** Draggable on-screen pill (`Box`, `Tpl`, `Scan`/`Pause`, `Flip`, `UI`) so you can calibrate right over your chessboard app.
- **Drag-to-Select Region Overlay:** Fullscreen translucent selector with an 8×8 alignment grid and pixel dimensions readout.
- **Pure-Kotlin Piece Detection:** Zero OpenCV AAR bloat — starting-position template slicing (`wP`–`bK`, `_light`/`_dark`, `empty_light`/`empty_dark`), fast empty-square diff screening, and color-aware NCC matching (`45%` gray + `55%` RGB) with shift padding.
- **Complete Chess Rules & Turn Tracking:** Legal move validation, castling, en passant, promotions, checkmate/stalemate detection, SAN formatting, and auto turn inference.
- **Bundled Stockfish Engine:** Packaged into `jniLibs/arm64-v8a/libstockfish.so` automatically by GitHub Actions CI (`useLegacyPackaging = true` for Android 10+ execution).
- **Click-Through Move Arrow Overlay:** Transparent `TYPE_APPLICATION_OVERLAY` highlighting source (amber), target (emerald), and a directional arrow (gold).

## Build & Download APK via GitHub Actions

1. Push to `feat/android-mobile-app` (or trigger **Actions → Android Build → Run workflow** manually).
2. Download the built **`ChessMate-Android-APK`** artifact from the workflow run summary.
3. Transfer and install `app-debug.apk` on your Android 8.0+ (`arm64-v8a`) device (allow "Install unknown apps" if prompted).

## Local Development

```bash
cd mobile
gradle testDebugUnitTest      # Run pure-Kotlin pipeline tests
gradle assembleDebug          # Build APK (bundle Stockfish in app/src/main/jniLibs/arm64-v8a/libstockfish.so for live analysis)
```

## Usage on Android

1. Open **ChessMate Analyzer**.
2. Tap **Grant Overlay** and allow "Display over other apps".
3. Tap **Start Capture**, allow notifications (Android 13+) and screen sharing.
4. Switch to your 2D chessboard app (on a standard **starting position**).
5. On the floating pill:
   - Tap **Box** → drag tightly around the 8×8 board → **Save Region**.
   - Tap **Tpl** to capture all 12 piece templates from the starting position.
   - Tap **Scan** to start live read-only analysis and show the move arrow overlay.
   - Tap **Flip** to toggle White-at-bottom vs. Black-at-bottom.
   - Tap **UI** to return to the full control panel (eval, top 2 PV lines, time/depth limits, Copy FEN).
