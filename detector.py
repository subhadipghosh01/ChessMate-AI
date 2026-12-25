"""Background-invariant & highlight-proof chessboard square detector using OpenCV."""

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


@dataclass
class _TemplateFeatures:
    """Precomputed background-invariant features for a single piece template."""

    bgr: np.ndarray
    gray: np.ndarray
    grad: np.ndarray
    fg_mask: np.ndarray
    fg_area: int
    piece_luma: float


def _estimate_bg_bgr(sq_bgr: np.ndarray) -> np.ndarray:
    """Estimate square background BGR color from its 4 outer border strips."""
    b = 4
    border_pixels = np.concatenate(
        [
            sq_bgr[:b, :, :].reshape(-1, 3),
            sq_bgr[-b:, :, :].reshape(-1, 3),
            sq_bgr[b:-b, :b, :].reshape(-1, 3),
            sq_bgr[b:-b, -b:, :].reshape(-1, 3),
        ],
        axis=0,
    )
    return np.median(border_pixels, axis=0).astype(np.float32)


def _compute_fg_mask(sq_bgr: np.ndarray, bg_bgr: Optional[np.ndarray] = None) -> np.ndarray:
    """Build a binary uint8 mask (0/255) isolating the chess piece from its square background."""
    if bg_bgr is None:
        bg_bgr = _estimate_bg_bgr(sq_bgr)
    diff = np.abs(sq_bgr.astype(np.float32) - bg_bgr).sum(axis=2)
    mask = (diff > 36.0).astype(np.uint8) * 255
    # Zero outer 4px rim to ignore edge borders and corner coordinate labels (a-h, 1-8)
    mask[:4, :] = 0
    mask[-4:, :] = 0
    mask[:, :4] = 0
    mask[:, -4:] = 0
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, kernel)
    return mask


def _compute_grad_map(gray: np.ndarray) -> np.ndarray:
    """Compute a Sobel gradient magnitude map capturing piece silhouette independent of bg color."""
    gx = cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3)
    mag = cv2.magnitude(gx, gy)
    # Suppress outer 4px rim so square borders & corner coordinate letters don't skew shape matching
    mag[:4, :] = 0.0
    mag[-4:, :] = 0.0
    mag[:, :4] = 0.0
    mag[:, -4:] = 0.0
    return mag


def _compute_piece_luma(gray: np.ndarray, fg_mask: np.ndarray) -> float:
    """Return mean grayscale luminance of the foreground piece pixels (distinguishes White vs Black)."""
    fg_pixels = gray[fg_mask > 0]
    if fg_pixels.size >= 25:
        return float(fg_pixels.mean())
    inner = gray[12:-12, 12:-12]
    return float(inner.mean())


def _interior_activity(gray: np.ndarray) -> tuple[float, float]:
    """Return (std_dev, strong_edge_ratio) inside the central 68% of a 64x64 square."""
    inner = gray[10:54, 10:54]
    std = float(inner.std())
    gx = cv2.Sobel(inner, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(inner, cv2.CV_32F, 0, 1, ksize=3)
    mag = cv2.magnitude(gx, gy)
    edge_ratio = float((mag > 45.0).mean())
    return std, edge_ratio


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
        self._template_features: dict[str, list[_TemplateFeatures]] = {}
        self.empty_templates: list[np.ndarray] = []
        self._empty_std_cutoff: float = 11.0
        self._empty_edge_cutoff: float = 0.04
        self.loaded = False

    def _build_features(self, img_bgr: np.ndarray) -> _TemplateFeatures:
        bgr = self._normalize_template(img_bgr)
        gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
        grad = _compute_grad_map(gray)
        fg_mask = _compute_fg_mask(bgr)
        fg_area = int((fg_mask > 0).sum())
        piece_luma = _compute_piece_luma(gray, fg_mask)
        return _TemplateFeatures(
            bgr=bgr,
            gray=gray,
            grad=grad,
            fg_mask=fg_mask,
            fg_area=fg_area,
            piece_luma=piece_luma,
        )

    def load_templates(self, templates_dir: Optional[str | Path] = None) -> int:
        """Load piece and empty-square templates from disk. Returns number of piece symbols loaded."""
        if templates_dir is not None:
            self.templates_dir = Path(templates_dir)

        self.piece_templates = {}
        self._template_features = {}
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
            feats: list[_TemplateFeatures] = []
            for suffix in ("", "_light", "_dark"):
                p = self.templates_dir / f"{base}{suffix}.png"
                if p.is_file():
                    img = cv2.imread(str(p), cv2.IMREAD_COLOR)
                    if img is not None:
                        feat = self._build_features(img)
                        variants.append(feat.bgr)
                        feats.append(feat)
            if variants:
                self.piece_templates[symbol] = variants
                self._template_features[symbol] = feats

        # Fallback filenames if someone supplies plain mapping names directly
        if not self.piece_templates:
            for p in sorted(self.templates_dir.glob("*.png")):
                sym = FILENAME_TO_SYMBOL.get(p.stem)
                if sym:
                    img = cv2.imread(str(p), cv2.IMREAD_COLOR)
                    if img is not None:
                        feat = self._build_features(img)
                        self.piece_templates.setdefault(sym, []).append(feat.bgr)
                        self._template_features.setdefault(sym, []).append(feat)

        # Calibrate empty-square interior cutoffs from loaded piece templates
        min_piece_std = float("inf")
        min_piece_edge = float("inf")
        for feats in self._template_features.values():
            for feat in feats:
                std, edge_ratio = _interior_activity(feat.gray)
                if std < min_piece_std:
                    min_piece_std = std
                if edge_ratio < min_piece_edge:
                    min_piece_edge = edge_ratio

        if np.isfinite(min_piece_std) and np.isfinite(min_piece_edge):
            self._empty_std_cutoff = max(4.0, min(14.0, min_piece_std * 0.40))
            self._empty_edge_cutoff = max(0.015, min(0.055, min_piece_edge * 0.35))
        else:
            self._empty_std_cutoff = 11.0
            self._empty_edge_cutoff = 0.04

        self.loaded = len(self.piece_templates) >= 12
        return len(self.piece_templates)

    def missing_templates(self) -> list[str]:
        """Return list of FEN piece symbols missing from the loaded template set."""
        return [sym for sym in SYMBOL_TO_FILENAME if sym not in self.piece_templates]

    def _normalize_template(self, img_bgr: np.ndarray) -> np.ndarray:
        if img_bgr.shape[0] != TEMPLATE_SIZE or img_bgr.shape[1] != TEMPLATE_SIZE:
            img_bgr = cv2.resize(img_bgr, (TEMPLATE_SIZE, TEMPLATE_SIZE), interpolation=cv2.INTER_AREA)
        return np.ascontiguousarray(img_bgr)

    def _empty_similarity(self, square_bgr: np.ndarray, square_gray: np.ndarray) -> Optional[float]:
        """Return similarity score in [0.85, 1.0] if the square is empty (including highlighted squares)."""
        # 1. Fast path: exact unhighlighted empty square match
        if self.empty_templates:
            best_diff = float("inf")
            for empty_tpl in self.empty_templates:
                diff = float(cv2.absdiff(square_bgr, empty_tpl).mean())
                if diff < best_diff:
                    best_diff = diff
            if best_diff <= self.empty_diff_threshold:
                return max(0.85, 1.0 - (best_diff / max(1.0, self.empty_diff_threshold)) * 0.15)

        # 2. Highlight-proof fallback: flat interior with near-zero piece edge energy
        std, edge_ratio = _interior_activity(square_gray)
        if std <= self._empty_std_cutoff and edge_ratio <= self._empty_edge_cutoff:
            ratio = max(
                std / max(1e-3, self._empty_std_cutoff),
                edge_ratio / max(1e-3, self._empty_edge_cutoff),
            )
            return max(0.85, 1.0 - ratio * 0.12)

        return None

    def _match_score(
        self,
        padded_gray: np.ndarray,
        padded_grad: np.ndarray,
        sq_luma: float,
        tpl: _TemplateFeatures,
    ) -> float:
        """Compute background-invariant piece similarity combining silhouette, masked shading, and color polarity."""
        # 1. Silhouette match on Sobel gradient magnitude (immune to light/dark square & yellow/green highlights)
        res_grad = cv2.matchTemplate(padded_grad, tpl.grad, cv2.TM_CCOEFF_NORMED)
        grad_score = float(np.nanmax(res_grad)) if np.isfinite(res_grad).any() else -1.0

        # 2. Masked grayscale match over the piece's own foreground pixels (ignores square background)
        if tpl.fg_area >= 40:
            res_fg = cv2.matchTemplate(padded_gray, tpl.gray, cv2.TM_CCOEFF_NORMED, mask=tpl.fg_mask)
            finite_fg = res_fg[np.isfinite(res_fg)]
            fg_score = float(finite_fg.max()) if finite_fg.size > 0 else grad_score
        else:
            res_gray = cv2.matchTemplate(padded_gray, tpl.gray, cv2.TM_CCOEFF_NORMED)
            finite_g = res_gray[np.isfinite(res_gray)]
            fg_score = float(finite_g.max()) if finite_g.size > 0 else -1.0

        # 3. Piece luminance polarity (strongly separates White vs Black pieces with identical shapes)
        luma_diff = abs(sq_luma - tpl.piece_luma)
        luma_score = max(0.0, 1.0 - (luma_diff / 140.0))
        polarity_penalty = 0.25 if luma_diff > 75.0 else 0.0

        return float(0.50 * grad_score + 0.35 * fg_score + 0.15 * luma_score - polarity_penalty)

    def classify_square(self, square_bgr: np.ndarray) -> tuple[Optional[str], float]:
        """Classify a single normalized square image into a piece symbol (or None) and score."""
        sq = self._normalize_template(square_bgr)
        sq_gray = cv2.cvtColor(sq, cv2.COLOR_BGR2GRAY)

        # Fast & highlight-proof empty square check
        empty_score = self._empty_similarity(sq, sq_gray)
        if empty_score is not None:
            return None, empty_score

        sq_fg_mask = _compute_fg_mask(sq)
        sq_luma = _compute_piece_luma(sq_gray, sq_fg_mask)

        # Pad slightly so 1-3px alignment shifts still achieve high template correlation
        padded_gray = cv2.copyMakeBorder(
            sq_gray,
            self.pad_px,
            self.pad_px,
            self.pad_px,
            self.pad_px,
            cv2.BORDER_REPLICATE,
        )
        sq_grad = _compute_grad_map(sq_gray)
        padded_grad = cv2.copyMakeBorder(
            sq_grad,
            self.pad_px,
            self.pad_px,
            self.pad_px,
            self.pad_px,
            cv2.BORDER_CONSTANT,
            value=0.0,
        )

        best_symbol: Optional[str] = None
        best_score = -1.0
        for symbol, feats in self._template_features.items():
            for tpl in feats:
                score = self._match_score(padded_gray, padded_grad, sq_luma, tpl)
                if score > best_score:
                    best_score = score
                    best_symbol = symbol

        return best_symbol, float(best_score)

    def detect(self, board_bgr: np.ndarray) -> DetectionResult:
        """Slice an 8x8 board image and classify every square."""
        if not self._template_features:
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
