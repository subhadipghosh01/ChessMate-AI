"""Board region calibration and starting-position piece template extraction."""

from __future__ import annotations

from pathlib import Path
from typing import Optional

import cv2
import numpy as np

from capture import BoardCapturer

TEMPLATE_SIZE = 64
INNER_MARGIN_RATIO = 0.06  # Trims outer grid lines and highlight borders

# Cross-platform case-safe filenames mapping to standard FEN piece symbols.
# Avoids P.png vs p.png collisions on Windows/macOS case-insensitive filesystems.
SYMBOL_TO_FILENAME: dict[str, str] = {
    "P": "wP",
    "N": "wN",
    "B": "wB",
    "R": "wR",
    "Q": "wQ",
    "K": "wK",
    "p": "bP",
    "n": "bN",
    "b": "bB",
    "r": "bR",
    "q": "bQ",
    "k": "bK",
}
FILENAME_TO_SYMBOL: dict[str, str] = {v: k for k, v in SYMBOL_TO_FILENAME.items()}

# Visual starting layout (row 0 = top of screen, col 0 = left of screen) with White at bottom.
START_LAYOUT_WHITE_BOTTOM: list[list[Optional[str]]] = [
    ["r", "n", "b", "q", "k", "b", "n", "r"],
    ["p", "p", "p", "p", "p", "p", "p", "p"],
    [None, None, None, None, None, None, None, None],
    [None, None, None, None, None, None, None, None],
    [None, None, None, None, None, None, None, None],
    [None, None, None, None, None, None, None, None],
    ["P", "P", "P", "P", "P", "P", "P", "P"],
    ["R", "N", "B", "Q", "K", "B", "N", "R"],
]


def get_starting_layout(orientation: str = "white") -> list[list[Optional[str]]]:
    """Return the visual 8x8 starting position for either 'white' or 'black' at bottom."""
    if orientation == "black":
        return [list(reversed(row)) for row in reversed(START_LAYOUT_WHITE_BOTTOM)]
    return [list(row) for row in START_LAYOUT_WHITE_BOTTOM]


def slice_board_squares(
    board_bgr: np.ndarray,
    margin_ratio: float = INNER_MARGIN_RATIO,
    output_size: int = TEMPLATE_SIZE,
) -> list[list[np.ndarray]]:
    """Slice a board BGR image into an 8x8 grid of normalized inner-cropped squares."""
    if board_bgr is None or board_bgr.size == 0 or board_bgr.ndim < 2:
        raise ValueError("Board image is empty or invalid.")

    h, w = board_bgr.shape[:2]
    if h < 32 or w < 32:
        raise ValueError(f"Board image too small ({w}x{h}); expected at least 32x32.")

    squares: list[list[np.ndarray]] = []
    for row in range(8):
        y0 = round(row * h / 8)
        y1 = round((row + 1) * h / 8)
        sh = max(1, y1 - y0)
        my = int(round(sh * margin_ratio))
        row_imgs: list[np.ndarray] = []
        for col in range(8):
            x0 = round(col * w / 8)
            x1 = round((col + 1) * w / 8)
            sw = max(1, x1 - x0)
            mx = int(round(sw * margin_ratio))

            cy0 = min(y1 - 1, y0 + my)
            cy1 = max(cy0 + 1, y1 - my)
            cx0 = min(x1 - 1, x0 + mx)
            cx1 = max(cx0 + 1, x1 - mx)

            crop = board_bgr[cy0:cy1, cx0:cx1]
            if crop.shape[0] != output_size or crop.shape[1] != output_size:
                crop = cv2.resize(crop, (output_size, output_size), interpolation=cv2.INTER_AREA)
            row_imgs.append(np.ascontiguousarray(crop))
        squares.append(row_imgs)
    return squares


def is_light_square(row: int, col: int) -> bool:
    """Return True if visual (row, col) is a light chessboard square (top-left is always light)."""
    return (row + col) % 2 == 0


def extract_templates_from_image(
    board_bgr: np.ndarray,
    templates_dir: str | Path = "templates",
    orientation: str = "white",
) -> list[Path]:
    """Slice all 12 piece templates and empty light/dark square templates into `templates_dir`.

    Saves canonical `<wP..bK>.png` plus `<wP..bK>_light.png` / `_dark.png` variants whenever a
    piece occupies both square colors in the starting position, as well as `empty_light.png`
    and `empty_dark.png`.
    """
    out_dir = Path(templates_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    layout = get_starting_layout(orientation)
    squares = slice_board_squares(board_bgr)

    saved: list[Path] = []
    seen_canonical: set[str] = set()
    seen_variants: set[str] = set()
    empty_light_saved = False
    empty_dark_saved = False

    for row in range(8):
        for col in range(8):
            piece = layout[row][col]
            sq_img = squares[row][col]
            light = is_light_square(row, col)
            sq_tag = "light" if light else "dark"

            if piece is None:
                if light and not empty_light_saved:
                    p = out_dir / "empty_light.png"
                    cv2.imwrite(str(p), sq_img)
                    saved.append(p)
                    empty_light_saved = True
                elif not light and not empty_dark_saved:
                    p = out_dir / "empty_dark.png"
                    cv2.imwrite(str(p), sq_img)
                    saved.append(p)
                    empty_dark_saved = True
                continue

            base_name = SYMBOL_TO_FILENAME[piece]
            if base_name not in seen_canonical:
                canonical_path = out_dir / f"{base_name}.png"
                cv2.imwrite(str(canonical_path), sq_img)
                saved.append(canonical_path)
                seen_canonical.add(base_name)

            variant_key = f"{base_name}_{sq_tag}"
            if variant_key not in seen_variants:
                variant_path = out_dir / f"{variant_key}.png"
                cv2.imwrite(str(variant_path), sq_img)
                saved.append(variant_path)
                seen_variants.add(variant_key)

    return saved


def capture_starting_templates(
    region: dict[str, int],
    templates_dir: str | Path = "templates",
    orientation: str = "white",
) -> list[Path]:
    """Capture the calibrated board region showing the starting position and save templates."""
    with BoardCapturer() as capturer:
        frame = capturer.grab(region)
    return extract_templates_from_image(frame, templates_dir=templates_dir, orientation=orientation)


def select_board_region(parent=None) -> Optional[dict[str, int]]:
    """Open a fullscreen semi-transparent drag selector and return the chosen screen rectangle.

    Returns None if the user cancels (Escape or tiny accidental click).
    """
    import tkinter as tk

    owns_root = parent is None
    win = tk.Tk() if owns_root else tk.Toplevel(parent)
    win.title("Select Chessboard Region")
    win.attributes("-fullscreen", True)
    win.attributes("-topmost", True)
    try:
        win.attributes("-alpha", 0.35)
    except tk.TclError:
        pass
    win.configure(bg="#111827", cursor="crosshair")

    canvas = tk.Canvas(win, bg="#111827", highlightthickness=0, cursor="crosshair")
    canvas.pack(fill=tk.BOTH, expand=True)

    sw = win.winfo_screenwidth()
    sh = win.winfo_screenheight()
    canvas.create_text(
        sw // 2,
        42,
        text="Drag a box tightly around the 8x8 chessboard  •  Press ESC to cancel",
        fill="#f8fafc",
        font=("Segoe UI", 16, "bold"),
    )

    state: dict = {"start": None, "rect": None, "label": None, "result": None}

    def on_press(event):
        state["start"] = (event.x_root, event.y_root)
        if state["rect"]:
            canvas.delete(state["rect"])
        if state["label"]:
            canvas.delete(state["label"])
        state["rect"] = canvas.create_rectangle(
            event.x, event.y, event.x, event.y, outline="#f59e0b", width=3
        )
        state["label"] = canvas.create_text(
            event.x, max(18, event.y - 14), text="", fill="#fde047", font=("Segoe UI", 12, "bold")
        )

    def on_drag(event):
        if state["start"] is None or state["rect"] is None:
            return
        sx, sy = state["start"]
        x0, y0 = min(sx, event.x_root), min(sy, event.y_root)
        x1, y1 = max(sx, event.x_root), max(sy, event.y_root)
        canvas.coords(state["rect"], x0, y0, x1, y1)
        canvas.coords(state["label"], (x0 + x1) // 2, max(18, y0 - 16))
        canvas.itemconfigure(state["label"], text=f"{x1 - x0} × {y1 - y0} px")

    def on_release(event):
        if state["start"] is None:
            return
        sx, sy = state["start"]
        left, top = min(sx, event.x_root), min(sy, event.y_root)
        width, height = abs(event.x_root - sx), abs(event.y_root - sy)
        if width >= 64 and height >= 64:
            state["result"] = {
                "left": int(left),
                "top": int(top),
                "width": int(width),
                "height": int(height),
            }
        win.destroy()

    def on_cancel(_event=None):
        state["result"] = None
        win.destroy()

    canvas.bind("<ButtonPress-1>", on_press)
    canvas.bind("<B1-Motion>", on_drag)
    canvas.bind("<ButtonRelease-1>", on_release)
    win.bind("<Escape>", on_cancel)

    if owns_root:
        win.mainloop()
    else:
        win.grab_set()
        parent.wait_window(win)

    return state["result"]
