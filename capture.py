"""Fast screen capture of a calibrated board region with frame-difference filtering."""

from __future__ import annotations

from typing import Optional

import cv2
import numpy as np


class BoardCapturer:
    """Captures a screen rectangle using mss and skips unchanged frames."""

    def __init__(self, diff_threshold: float = 2.5, thumb_size: int = 128) -> None:
        self.diff_threshold = float(diff_threshold)
        self.thumb_size = int(thumb_size)
        self._sct = None
        self._prev_thumb: Optional[np.ndarray] = None

    def _ensure_sct(self):
        if self._sct is None:
            import mss  # Lazy import keeps module usable in headless test environments

            self._sct = mss.mss()
        return self._sct

    def grab(self, region: dict[str, int]) -> np.ndarray:
        """Capture `region` (left, top, width, height) and return a contiguous BGR image."""
        monitor = {
            "left": int(region["left"]),
            "top": int(region["top"]),
            "width": int(region["width"]),
            "height": int(region["height"]),
        }
        if monitor["width"] <= 0 or monitor["height"] <= 0:
            raise ValueError(f"Invalid board region dimensions: {monitor}")

        raw = np.asarray(self._ensure_sct().grab(monitor), dtype=np.uint8)
        # mss returns BGRA; drop alpha channel and ensure contiguous BGR buffer for OpenCV
        return np.ascontiguousarray(raw[:, :, :3])

    def _make_thumb(self, frame_bgr: np.ndarray) -> np.ndarray:
        gray = cv2.cvtColor(frame_bgr, cv2.COLOR_BGR2GRAY) if frame_bgr.ndim == 3 else frame_bgr
        return cv2.resize(gray, (self.thumb_size, self.thumb_size), interpolation=cv2.INTER_AREA)

    def _compute_diff(self, thumb: np.ndarray) -> float:
        """Compute max mean absolute difference across an 8x8 grid of board cells.

        Using the peak cell diff catches single-pawn moves (only 2/64 squares changed)
        while ignoring tiny global compression jitter.
        """
        if self._prev_thumb is None:
            return float("inf")
        diff = cv2.absdiff(thumb, self._prev_thumb)
        cell = self.thumb_size // 8
        if cell <= 0:
            return float(diff.mean())
        cropped = diff[: cell * 8, : cell * 8]
        cells = cropped.reshape(8, cell, 8, cell).mean(axis=(1, 3))
        return float(cells.max())

    def frame_diff(self, frame_bgr: np.ndarray) -> float:
        """Return peak 8x8-cell mean absolute difference against the last accepted frame."""
        return self._compute_diff(self._make_thumb(frame_bgr))

    def has_changed(self, frame_bgr: np.ndarray, commit: bool = True) -> bool:
        """Return True if any 8x8 square region changed beyond `diff_threshold`.

        When `commit=True` and the frame has changed, stores it as the new baseline.
        """
        thumb = self._make_thumb(frame_bgr)
        if self._prev_thumb is None:
            if commit:
                self._prev_thumb = thumb
            return True

        changed = self._compute_diff(thumb) >= self.diff_threshold
        if changed and commit:
            self._prev_thumb = thumb
        return changed

    def reset(self) -> None:
        """Clear the cached previous frame so the next frame is always processed."""
        self._prev_thumb = None

    def close(self) -> None:
        """Release mss resources cleanly."""
        if self._sct is not None:
            try:
                self._sct.close()
            finally:
                self._sct = None

    def __enter__(self) -> "BoardCapturer":
        return self

    def __exit__(self, *_exc) -> None:
        self.close()
