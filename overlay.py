"""Always-on-top Tkinter overlay highlighting the suggested move over the chessboard."""

from __future__ import annotations

import sys
from typing import Optional

import chess

TRANSPARENT_KEY = "#010203"

# Win32 constants for click-through + capture-invisible overlay
_GWL_EXSTYLE = -20
_WS_EX_LAYERED = 0x00080000
_WS_EX_TRANSPARENT = 0x00000020
_WDA_EXCLUDEFROMCAPTURE = 0x00000011


def square_to_visual_rc(square: chess.Square, orientation: str = "white") -> tuple[int, int]:
    """Convert a python-chess square index (0..63) to visual (row, col) with row 0 at top."""
    file_idx = chess.square_file(square)  # 0=a .. 7=h
    rank_idx = chess.square_rank(square)  # 0=1 .. 7=8
    if orientation == "black":
        return rank_idx, 7 - file_idx
    return 7 - rank_idx, file_idx


class MoveOverlay:
    """Transparent always-on-top board overlay drawing source/target highlights and an arrow.

    On Windows 10 (2004+) / Windows 11, configures the window as click-through
    (WS_EX_TRANSPARENT) and excluded from screen capture (WDA_EXCLUDEFROMCAPTURE)
    so mss never captures the overlay arrows over the chessboard.
    """

    def __init__(self, master) -> None:
        import tkinter as tk

        self._tk = tk
        self.master = master
        self.win: Optional[tk.Toplevel] = None
        self.canvas: Optional[tk.Canvas] = None
        self.region: dict[str, int] = {"left": 0, "top": 0, "width": 0, "height": 0}
        self.visible = False
        self.excluded_from_capture = False
        self._last_move: Optional[tuple[chess.Square, chess.Square, str]] = None

    def _apply_windows_overlay_flags(self, win) -> None:
        """Make the overlay click-through and invisible to screen capture on Windows."""
        if not sys.platform.startswith("win"):
            self.excluded_from_capture = False
            return
        try:
            import ctypes

            win.update_idletasks()
            user32 = ctypes.windll.user32
            hwnd = user32.GetParent(win.winfo_id()) or win.winfo_id()

            # Enable mouse click-through so the user can still play on the board beneath
            ex_style = user32.GetWindowLongW(hwnd, _GWL_EXSTYLE)
            user32.SetWindowLongW(hwnd, _GWL_EXSTYLE, ex_style | _WS_EX_LAYERED | _WS_EX_TRANSPARENT)

            # Exclude overlay from screen capture (mss / BitBlt / Desktop Duplication)
            ok = user32.SetWindowDisplayAffinity(hwnd, _WDA_EXCLUDEFROMCAPTURE)
            self.excluded_from_capture = bool(ok)
        except Exception:
            self.excluded_from_capture = False

    def needs_capture_hide(self) -> bool:
        """Return True if the overlay would appear in mss screenshots unless temporarily hidden."""
        return self.visible and not self.excluded_from_capture

    def _ensure_window(self) -> None:
        if self.win is not None and self.win.winfo_exists():
            return

        tk = self._tk
        win = tk.Toplevel(self.master)
        win.overrideredirect(True)
        win.attributes("-topmost", True)

        if sys.platform.startswith("win"):
            win.configure(bg=TRANSPARENT_KEY)
            win.attributes("-transparentcolor", TRANSPARENT_KEY)
            bg = TRANSPARENT_KEY
        else:
            bg = "#111827"
            try:
                win.attributes("-alpha", 0.35)
            except tk.TclError:
                pass

        canvas = tk.Canvas(win, bg=bg, highlightthickness=0, bd=0)
        canvas.pack(fill=tk.BOTH, expand=True)

        self.win = win
        self.canvas = canvas
        self._apply_windows_overlay_flags(win)

    def set_region(self, region: dict[str, int]) -> None:
        self.region = {
            "left": int(region.get("left", 0)),
            "top": int(region.get("top", 0)),
            "width": max(0, int(region.get("width", 0))),
            "height": max(0, int(region.get("height", 0))),
        }
        if self.win is not None and self.win.winfo_exists() and self.region["width"] >= 64:
            self.win.geometry(
                f"{self.region['width']}x{self.region['height']}"
                f"+{self.region['left']}+{self.region['top']}"
            )
            if self._last_move is not None and self.visible:
                self.show_move(*self._last_move)

    def show_move(
        self,
        from_square: chess.Square,
        to_square: chess.Square,
        orientation: str = "white",
    ) -> None:
        """Render highlight boxes and directional arrow for the suggested move."""
        if self.region["width"] < 64 or self.region["height"] < 64:
            return

        self._last_move = (from_square, to_square, orientation)
        self._ensure_window()
        assert self.win is not None and self.canvas is not None

        w = self.region["width"]
        h = self.region["height"]
        self.win.geometry(f"{w}x{h}+{self.region['left']}+{self.region['top']}")
        self.win.deiconify()
        self.win.lift()
        if sys.platform.startswith("win") and not self.excluded_from_capture:
            self._apply_windows_overlay_flags(self.win)
        self.visible = True

        self.canvas.delete("all")
        sq_w = w / 8.0
        sq_h = h / 8.0

        fr, fc = square_to_visual_rc(from_square, orientation)
        tr, tc = square_to_visual_rc(to_square, orientation)

        # From-square highlight (amber)
        self.canvas.create_rectangle(
            fc * sq_w + 2,
            fr * sq_h + 2,
            (fc + 1) * sq_w - 2,
            (fr + 1) * sq_h - 2,
            outline="#f59e0b",
            width=4,
        )

        # To-square highlight (emerald)
        self.canvas.create_rectangle(
            tc * sq_w + 2,
            tr * sq_h + 2,
            (tc + 1) * sq_w - 2,
            (tr + 1) * sq_h - 2,
            outline="#22c55e",
            width=4,
        )

        # Directional arrow between square centers
        x1, y1 = (fc + 0.5) * sq_w, (fr + 0.5) * sq_h
        x2, y2 = (tc + 0.5) * sq_w, (tr + 0.5) * sq_h
        line_w = max(5, int(min(sq_w, sq_h) * 0.14))
        self.canvas.create_line(
            x1,
            y1,
            x2,
            y2,
            fill="#fbbf24",
            width=line_w,
            arrow=self._tk.LAST,
            arrowshape=(line_w * 2.4, line_w * 2.8, line_w * 1.1),
            capstyle=self._tk.ROUND,
        )

    def clear(self) -> None:
        self._last_move = None
        if self.canvas is not None and self.win is not None and self.win.winfo_exists():
            self.canvas.delete("all")

    def hide(self) -> None:
        self.visible = False
        if self.win is not None and self.win.winfo_exists():
            self.win.withdraw()

    def destroy(self) -> None:
        self.visible = False
        if self.win is not None and self.win.winfo_exists():
            self.win.destroy()
        self.win = None
        self.canvas = None
