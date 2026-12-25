"""Template-matching chessboard square detector using OpenCV TM_CCOEFF_NORMED."""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Optional

import cv2
import numpy as np

from calibrator import (
    FILENAME_TO_SYMBOL,
    INNER_MARGIN_RATIO,
    SYMBOL_TO_FILENAME,
    TEMPLATE_SIZE,
    slice_board_squares,
)


@dataclass
class DetectionResult:
    """Result of classifying all 64 squares in a board image."""

    matrix: list[list[Optional[str]]]
    confidences: list[list[float]]
    min_confidence: float
    low_confidence_squares: list[tuple[int, int]] = field(default_factory=list)

    @property
    def is_confident(self) -> bool:
        return len(self.low_confidence_squares) == 0


class BoardDetector:
    """Classifies each square of an 8x8 board image using saved piece & empty templates."""

    def __init__(
        self,
        templates_dir: str | Path = "templates",
        match_threshold: float = 0.72,
        empty_diff_threshold: float = 12.0,
        pad_px: int = 3,
    ) -> None:
        self.templates_dir = Path(templates_dir)
        self.match_threshold = float(match_threshold)
        self.empty_diff_threshold = float(empty_diff_threshold)
        self.pad_px = int(pad_px)
        self.piece_templates: dict[str, list[np.ndarray]] = {}
        self.empty_templates: list[np.ndarray] = []
        self.loaded = False

    def load_templates(self, templates_dir: Optional[str | Path] = None) -> int:
        """Load piece and empty-square templates from disk. Returns number of piece symbols loaded."""
        if templates_dir is not None:
            self.templates_dir = Path(templates_dir)

        self.piece_templates = {}
        self.empty_templates = []
        self.loaded = False

        if not self.templates_dir.is_dir():
            return 0

        # Load empty square templates
        for name in ("empty_light.png", "empty_dark.png"):
            p = self.templates_dir / name
            if p.is_file():
                img = cv2.imread(str(p), cv2.IMREAD_COLOR)
                if img is not None:
                    self.empty_templates.append(self._normalize_template(img))

        # Load piece templates (canonical + optional _light / _dark variants)
        for symbol, base in SYMBOL_TO_FILENAME.items():
            variants: list[np.ndarray] = []
            for suffix in ("", "_light", "_dark"):
                p = self.templates_dir / f"{base}{suffix}.png"
                if p.is_file():
                    img = cv2.imread(str(p), cv2.IMREAD_COLOR)
                    if img is not None:
                        variants.append(self._normalize_template(img))
            if variants:
                self.piece_templates[symbol] = variants

        # Also support fallback filenames if someone supplies plain letters directly
        if not self.piece_templates:
            for p in sorted(self.templates_dir.glob("*.png")):
                sym = FILENAME_TO_SYMBOL.get(p.stem)
                if sym:
                    img = cv2.imread(str(p), cv2.IMREAD_COLOR)
                    if img is not None:
                        self.piece_templates.setdefault(sym, []).append(self._normalize_template(img))

        self.loaded = len(self.piece_templates) >= 12
        return len(self.piece_templates)

    def missing_templates(self) -> list[str]:
        """Return list of FEN piece symbols missing from the loaded template set."""
        return [sym for sym in SYMBOL_TO_FILENAME if sym not in self.piece_templates]

    def _normalize_template(self, img_bgr: np.ndarray) -> np.ndarray:
        if img_bgr.shape[0] != TEMPLATE_SIZE or img_bgr.shape[1] != TEMPLATE_SIZE:
            img_bgr = cv2.resize(img_bgr, (TEMPLATE_SIZE, TEMPLATE_SIZE), interpolation=cv2.INTER_AREA)
        return np.ascontiguousarray(img_bgr)

    def _match_score(self, padded_bgr: np.ndarray, padded_gray: np.ndarray, tpl_bgr: np.ndarray) -> float:
        """Compute a color-aware normalized correlation score via cv2.matchTemplate."""
        tpl_gray = cv2.cvtColor(tpl_bgr, cv2.COLOR_BGR2GRAY)
        res_gray = cv2.matchTemplate(padded_gray, tpl_gray, cv2.TM_CCOEFF_NORMED)
        gray_score = float(res_gray.max()) if np.isfinite(res_gray).all() else -1.0

        res_bgr = cv2.matchTemplate(padded_bgr, tpl_bgr, cv2.TM_CCOEFF_NORMED)
        bgr_score = float(res_bgr.max()) if np.isfinite(res_bgr).all() else -1.0

        # Combining grayscale + BGR handles white-vs-black pieces with identical silhouettes.
        return 0.45 * gray_score + 0.55 * bgr_score

    def _empty_similarity(self, square_bgr: np.ndarray) -> Optional[float]:
        """Return similarity score in [0, 1] if the square closely matches an empty square template."""
        if not self.empty_templates:
            return None
        best_diff = float("inf")
        for empty_tpl in self.empty_templates:
            diff = float(cv2.absdiff(square_bgr, empty_tpl).mean())
            if diff < best_diff:
                best_diff = diff

        if best_diff <= self.empty_diff_threshold:
            # Map mean absolute pixel diff [0, empty_diff_threshold] -> confidence [1.0, 0.85]
            return max(0.85, 1.0 - (best_diff / max(1.0, self.empty_diff_threshold)) * 0.15)
        return None

    def classify_square(self, square_bgr: np.ndarray) -> tuple[Optional[str], float]:
        """Classify a single normalized square image into a piece symbol (or None) and score."""
        sq = self._normalize_template(square_bgr)

        # Fast path for flat empty squares (avoids NaN/degenerate TM_CCOEFF_NORMED correlations).
        empty_score = self._empty_similarity(sq)
        if empty_score is not None:
            return None, empty_score

        # Pad slightly so small 1-3px alignment shifts still achieve high template correlation.
        padded_bgr = cv2.copyMakeBorder(
            sq,
            self.pad_px,
            self.pad_px,
            self.pad_px,
            self.pad_px,
            cv2.BORDER_REPLICATE,
        )
        padded_gray = cv2.cvtColor(padded_bgr, cv2.COLOR_BGR2GRAY)

        best_symbol: Optional[str] = None
        best_score = -1.0
        for symbol, variants in self.piece_templates.items():
            for tpl in variants:
                score = self._match_score(padded_bgr, padded_gray, tpl)
                if score > best_score:
                    best_score = score
                    best_symbol = symbol

        return best_symbol, float(best_score)

    def detect(self, board_bgr: np.ndarray) -> DetectionResult:
        """Slice an 8x8 board image and classify every square."""
        if not self.piece_templates:
            raise RuntimeError(
                f"No piece templates loaded from '{self.templates_dir}'. "
                "Run calibration from the starting position first."
            )

        squares = slice_board_squares(
            board_bgr,
            margin_ratio=INNER_MARGIN_RATIO,
            output_size=TEMPLATE_SIZE,
        )
        matrix: list[list[Optional[str]]] = []
        confidences: list[list[float]] = []
        low_conf: list[tuple[int, int]] = []
        min_conf = 1.0

        for row in range(8):
            row_syms: list[Optional[str]] = []
            row_confs: list[float] = []
            for col in range(8):
                sym, score = self.classify_square(squares[row][col])
                row_syms.append(sym)
                row_confs.append(score)
                if score < min_conf:
                    min_conf = score
                if score < self.match_threshold:
                    low_conf.append((row, col))
            matrix.append(row_syms)
            confidences.append(row_confs)

        return DetectionResult(
            matrix=matrix,
            confidences=confidences,
            min_confidence=float(min_conf),
            low_confidence_squares=low_conf,
        )
