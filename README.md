# ChessMate — Read-Only Chess Screen Analyzer

A modular Python 3 desktop app that reads a 2D chessboard from the screen, detects the live position with OpenCV template matching, validates it via `python-chess`, and suggests the next best move using local **Stockfish**.

> **Fair-Play Notice:** Strictly **read-only analysis** for streams, puzzles, and local practice. This app does **not** automate mouse clicks or interact with chess clients.

## Project Structure

- `main.py` — Entry point, Tkinter control panel, and background analysis loop
- `config.py` — Load/save `config.json` (board region, Stockfish path, orientation, side-to-play, limits)
- `calibrator.py` — Fullscreen drag-to-select board region + starting-position template slicer into `templates/`
- `capture.py` — Fast `mss` screen capture + frame-difference filtering
- `detector.py` — 8×8 square slicing + OpenCV `cv2.matchTemplate` (`TM_CCOEFF_NORMED`) classifier
- `fen_builder.py` — Matrix → FEN conversion, orientation mapping, conservative castling, `TurnTracker`, and `python-chess` validation
- `engine.py` — Persistent Stockfish UCI wrapper returning best move (UCI + SAN), eval score, and top 2 PV lines
- `overlay.py` — Always-on-top Tkinter board highlight & directional move arrow
- `tests/test_pipeline.py` — End-to-end synthetic pipeline tests

## Setup

### 1. Install Python dependencies

```bash
python3 -m venv .venv
source .venv/bin/activate   # Windows: .venv\Scripts\activate
pip install -r requirements.txt
```

### 2. Install Stockfish

- **Ubuntu / Debian:** `sudo apt-get install stockfish`
- **macOS (Homebrew):** `brew install stockfish`
- **Windows:** Download from https://stockfishchess.org/download/ and set the full `.exe` path in the UI (or `stockfish_path` in `config.json`).

## Usage

```bash
python main.py
```

1. Click **Select Board Region** and drag tightly around your 2D chessboard (press `Esc` to cancel).
2. Place the board on a **standard starting position** (matching your chosen orientation: White or Black at bottom) and click **Capture Templates**.
   - Templates are saved using cross-platform case-safe names (`wP.png`–`wK.png`, `bP.png`–`bK.png`, `empty_light.png`, `empty_dark.png`, plus `_light`/`_dark` variants where available).
3. Set your Stockfish path (if not on `PATH`), choose **Time** (`0.3s` default) or **Depth**, and click **Start Live Scan**.
4. Use **Flip Board** to switch between White-at-bottom and Black-at-bottom, **Turn** (`auto` / `w` / `b`), and **Overlay** to toggle the move highlight arrow.

*Note on Overlay Transparency:* Windows uses `-transparentcolor` for full click-through chroma transparency. On Linux/macOS (without uniform Tk color-key transparency), the overlay falls back to a lightweight translucent always-on-top frame.

## Running Tests

```bash
pytest -v
```

`tests/test_pipeline.py` generates synthetic 8×8 chessboard images programmatically (no external fixtures needed), validates both orientations, tests `TurnTracker` and mid-drag/invalid frame rejection, verifies `capture.py` frame-diff skipping and `config.py` round-trip, and tests live Stockfish analysis (or skips cleanly if Stockfish is not installed).
