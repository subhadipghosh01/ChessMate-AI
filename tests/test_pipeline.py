"""End-to-end test suite for the read-only chess screen analyzer pipeline."""

from __future__ import annotations

from pathlib import Path
import sys

import chess
import cv2
import numpy as np
import pytest

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from calibrator import extract_templates_from_image, SYMBOL_TO_FILENAME
from capture import BoardCapturer
from config import AppConfig, load_config, save_config
from detector import BoardDetector
from engine import StockfishEngine, StockfishUnavailableError, resolve_stockfish_path
from fen_builder import TurnTracker, matrix_to_placement
from overlay import square_to_visual_rc

LIGHT_COLOR = (212, 232, 240)  # BGR warm cream
DARK_COLOR = (90, 128, 102)    # BGR muted forest green
WHITE_FILL = (248, 248, 248)
WHITE_EDGE = (35, 35, 35)
BLACK_FILL = (28, 28, 32)
BLACK_EDGE = (230, 230, 230)


def draw_piece_icon(canvas: np.ndarray, piece: str, x0: int, y0: int, sq: int) -> None:
    """Draw a distinct geometric silhouette for each chess piece type and color."""
    is_white = piece.isupper()
    fill = WHITE_FILL if is_white else BLACK_FILL
    edge = WHITE_EDGE if is_white else BLACK_EDGE
    cx = x0 + sq // 2
    cy = y0 + sq // 2
    r = sq // 3
    kind = piece.upper()

    if kind == "P":
        # Pawn: small circle head + trapezoid base
        cv2.circle(canvas, (cx, y0 + int(sq * 0.34)), max(4, int(sq * 0.13)), fill, -1, cv2.LINE_AA)
        cv2.circle(canvas, (cx, y0 + int(sq * 0.34)), max(4, int(sq * 0.13)), edge, 2, cv2.LINE_AA)
        pts = np.array([
            [cx - int(sq * 0.22), y0 + int(sq * 0.78)],
            [cx + int(sq * 0.22), y0 + int(sq * 0.78)],
            [cx + int(sq * 0.10), y0 + int(sq * 0.46)],
            [cx - int(sq * 0.10), y0 + int(sq * 0.46)],
        ], np.int32)
        cv2.fillPoly(canvas, [pts], fill, cv2.LINE_AA)
        cv2.polylines(canvas, [pts], True, edge, 2, cv2.LINE_AA)
    elif kind == "R":
        # Rook: flat tower with crenellations
        body = np.array([
            [cx - int(sq * 0.24), y0 + int(sq * 0.80)],
            [cx + int(sq * 0.24), y0 + int(sq * 0.80)],
            [cx + int(sq * 0.20), y0 + int(sq * 0.36)],
            [cx - int(sq * 0.20), y0 + int(sq * 0.36)],
        ], np.int32)
        cv2.fillPoly(canvas, [body], fill, cv2.LINE_AA)
        cv2.polylines(canvas, [body], True, edge, 2, cv2.LINE_AA)
        for dx in (-0.22, -0.05, 0.12):
            bx = cx + int(sq * dx)
            cv2.rectangle(canvas, (bx, y0 + int(sq * 0.20)), (bx + int(sq * 0.10), y0 + int(sq * 0.36)), fill, -1)
            cv2.rectangle(canvas, (bx, y0 + int(sq * 0.20)), (bx + int(sq * 0.10), y0 + int(sq * 0.36)), edge, 2)
    elif kind == "N":
        # Knight: angular horse-head polygon
        pts = np.array([
            [cx - int(sq * 0.24), y0 + int(sq * 0.80)],
            [cx + int(sq * 0.24), y0 + int(sq * 0.80)],
            [cx + int(sq * 0.18), y0 + int(sq * 0.24)],
            [cx - int(sq * 0.04), y0 + int(sq * 0.18)],
            [cx - int(sq * 0.26), y0 + int(sq * 0.42)],
            [cx - int(sq * 0.10), y0 + int(sq * 0.50)],
        ], np.int32)
        cv2.fillPoly(canvas, [pts], fill, cv2.LINE_AA)
        cv2.polylines(canvas, [pts], True, edge, 2, cv2.LINE_AA)
        cv2.circle(canvas, (cx - int(sq * 0.04), y0 + int(sq * 0.34)), 3, edge, -1, cv2.LINE_AA)
    elif kind == "B":
        # Bishop: tall diamond / mitre with top finial
        pts = np.array([
            [cx, y0 + int(sq * 0.18)],
            [cx + int(sq * 0.20), y0 + int(sq * 0.54)],
            [cx + int(sq * 0.14), y0 + int(sq * 0.80)],
            [cx - int(sq * 0.14), y0 + int(sq * 0.80)],
            [cx - int(sq * 0.20), y0 + int(sq * 0.54)],
        ], np.int32)
        cv2.fillPoly(canvas, [pts], fill, cv2.LINE_AA)
        cv2.polylines(canvas, [pts], True, edge, 2, cv2.LINE_AA)
        cv2.line(canvas, (cx - 6, cy + 2), (cx + 6, cy - 8), edge, 2, cv2.LINE_AA)
    elif kind == "Q":
        # Queen: wide 5-point crown
        pts = np.array([
            [cx - int(sq * 0.26), y0 + int(sq * 0.80)],
            [cx + int(sq * 0.26), y0 + int(sq * 0.80)],
            [cx + int(sq * 0.32), y0 + int(sq * 0.26)],
            [cx + int(sq * 0.14), y0 + int(sq * 0.48)],
            [cx, y0 + int(sq * 0.16)],
            [cx - int(sq * 0.14), y0 + int(sq * 0.48)],
            [cx - int(sq * 0.32), y0 + int(sq * 0.26)],
        ], np.int32)
        cv2.fillPoly(canvas, [pts], fill, cv2.LINE_AA)
        cv2.polylines(canvas, [pts], True, edge, 2, cv2.LINE_AA)
    elif kind == "K":
        # King: broad base + large prominent cross on top
        cv2.circle(canvas, (cx, y0 + int(sq * 0.58)), max(8, r - 2), fill, -1, cv2.LINE_AA)
        cv2.circle(canvas, (cx, y0 + int(sq * 0.58)), max(8, r - 2), edge, 2, cv2.LINE_AA)
        cv2.line(canvas, (cx, y0 + int(sq * 0.14)), (cx, y0 + int(sq * 0.40)), edge, 4, cv2.LINE_AA)
        cv2.line(canvas, (cx - int(sq * 0.14), y0 + int(sq * 0.24)), (cx + int(sq * 0.14), y0 + int(sq * 0.24)), edge, 4, cv2.LINE_AA)
        cv2.line(canvas, (cx, y0 + int(sq * 0.16)), (cx, y0 + int(sq * 0.38)), fill, 2, cv2.LINE_AA)
        cv2.line(canvas, (cx - int(sq * 0.12), y0 + int(sq * 0.24)), (cx + int(sq * 0.12), y0 + int(sq * 0.24)), fill, 2, cv2.LINE_AA)


def render_board_image(fen: str, orientation: str = "white", sq_size: int = 80) -> np.ndarray:
    """Render a synthetic 8x8 BGR chessboard image from any FEN string."""
    board = chess.Board(fen)
    img = np.zeros((sq_size * 8, sq_size * 8, 3), dtype=np.uint8)

    for row in range(8):
        for col in range(8):
            color = LIGHT_COLOR if (row + col) % 2 == 0 else DARK_COLOR
            x0, y0 = col * sq_size, row * sq_size
            img[y0 : y0 + sq_size, x0 : x0 + sq_size] = color

            if orientation == "white":
                rank = 7 - row
                file_idx = col
            else:
                rank = row
                file_idx = 7 - col
            piece = board.piece_at(chess.square(file_idx, rank))
            if piece is not None:
                draw_piece_icon(img, piece.symbol(), x0, y0, sq_size)
    return img


def test_config_roundtrip_and_fallback(tmp_path: Path) -> None:
    cfg_path = tmp_path / "config.json"
    cfg = AppConfig(
        board_region={"left": 120, "top": 80, "width": 640, "height": 640},
        stockfish_path="/usr/local/bin/stockfish",
        orientation="black",
        side_to_play="b",
        limit_mode="depth",
        time_limit_sec=0.5,
        depth_limit=16,
    )
    save_config(cfg, cfg_path)
    loaded = load_config(cfg_path)
    assert loaded.board_region == {"left": 120, "top": 80, "width": 640, "height": 640}
    assert loaded.orientation == "black"
    assert loaded.side_to_play == "b"
    assert loaded.limit_mode == "depth"
    assert loaded.depth_limit == 16
    assert loaded.has_valid_region()

    # Corrupt file gracefully falls back to defaults
    cfg_path.write_text("{not valid json", encoding="utf-8")
    fallback = load_config(cfg_path)
    assert fallback.orientation == "white"
    assert not fallback.has_valid_region()


def test_capture_frame_difference() -> None:
    capturer = BoardCapturer(diff_threshold=2.5)
    frame_a = render_board_image(chess.STARTING_FEN)
    frame_b = frame_a.copy()
    board = chess.Board()
    board.push_san("e4")
    frame_c = render_board_image(board.fen())

    assert capturer.has_changed(frame_a) is True
    assert capturer.has_changed(frame_b) is False
    assert capturer.has_changed(frame_c) is True
    capturer.reset()
    assert capturer.has_changed(frame_c) is True


@pytest.mark.parametrize("orientation", ["white", "black"])
def test_synthetic_pipeline_exact_fen(tmp_path: Path, orientation: str) -> None:
    tpl_dir = tmp_path / f"templates_{orientation}"
    start_img = render_board_image(chess.STARTING_FEN, orientation=orientation)
    saved = extract_templates_from_image(start_img, templates_dir=tpl_dir, orientation=orientation)

    # All 12 case-safe canonical templates + 2 empty squares must exist
    for base in SYMBOL_TO_FILENAME.values():
        assert (tpl_dir / f"{base}.png").is_file()
    assert (tpl_dir / "empty_light.png").is_file()
    assert (tpl_dir / "empty_dark.png").is_file()
    assert len(saved) >= 14

    detector = BoardDetector(templates_dir=tpl_dir, match_threshold=0.72)
    assert detector.load_templates() == 12
    assert detector.missing_templates() == []

    # 1. Verify starting position
    det_start = detector.detect(start_img)
    assert det_start.is_confident, f"Low-confidence squares: {det_start.low_confidence_squares}"
    tracker = TurnTracker(default_turn="w")
    fen_start = tracker.build_fen(det_start.matrix, orientation=orientation, side_to_play="auto")
    assert fen_start.valid
    assert fen_start.placement == chess.STARTING_BOARD_FEN

    # 2. Verify complex mid-game position with ALL 12 piece types present (some on swapped square colors!)
    midgame_fen = "r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4"
    mid_img = render_board_image(midgame_fen, orientation=orientation)
    det_mid = detector.detect(mid_img)
    assert det_mid.is_confident, f"Low-confidence squares: {det_mid.low_confidence_squares}"

    tracker_mid = TurnTracker(default_turn="w")
    fen_mid = tracker_mid.build_fen(det_mid.matrix, orientation=orientation, side_to_play="w")
    assert fen_mid.valid, fen_mid.reason
    assert fen_mid.placement == chess.Board(midgame_fen).board_fen()

    # 3. Verify 1px shifted frame still classifies cleanly
    shifted = np.roll(mid_img, shift=1, axis=1)
    det_shift = detector.detect(shifted)
    assert matrix_to_placement(det_shift.matrix, orientation=orientation) == chess.Board(midgame_fen).board_fen()


def test_turn_tracker_and_invalid_frames(tmp_path: Path) -> None:
    tpl_dir = tmp_path / "templates"
    start_img = render_board_image(chess.STARTING_FEN, orientation="white")
    extract_templates_from_image(start_img, templates_dir=tpl_dir, orientation="white")
    detector = BoardDetector(templates_dir=tpl_dir, match_threshold=0.72)
    detector.load_templates()

    tracker = TurnTracker(default_turn="w")
    board = chess.Board()

    # Starting position -> White to move
    res0 = tracker.build_fen(detector.detect(start_img).matrix, orientation="white", side_to_play="auto")
    assert res0.valid and res0.turn == "w"

    # 1. e4 -> Black to move
    board.push_san("e4")
    res1 = tracker.build_fen(
        detector.detect(render_board_image(board.fen())).matrix,
        orientation="white",
        side_to_play="auto",
    )
    assert res1.valid and res1.turn == "b" and res1.last_move_uci == "e2e4"

    # 1... e5 -> White to move
    board.push_san("e5")
    res2 = tracker.build_fen(
        detector.detect(render_board_image(board.fen())).matrix,
        orientation="white",
        side_to_play="auto",
    )
    assert res2.valid and res2.turn == "w" and res2.last_move_uci == "e7e5"

    # 2. Nf3 -> Black to move
    board.push_san("Nf3")
    res3 = tracker.build_fen(
        detector.detect(render_board_image(board.fen())).matrix,
        orientation="white",
        side_to_play="auto",
    )
    assert res3.valid and res3.turn == "b" and res3.last_move_uci == "g1f3"

    # Mid-drag/invalid position: missing white king -> cleanly rejected
    missing_k_matrix = [list(r) for r in detector.detect(start_img).matrix]
    missing_k_matrix[7][4] = None
    bad_res = tracker.build_fen(missing_k_matrix, orientation="white", side_to_play="auto")
    assert not bad_res.valid
    assert "king" in bad_res.reason.lower()

    # Mid-drag/corrupt frame: pawn on rank 8 -> cleanly rejected
    pawn_r8 = [list(r) for r in detector.detect(start_img).matrix]
    pawn_r8[0][0] = "P"
    bad_pawn = tracker.build_fen(pawn_r8, orientation="white", side_to_play="auto")
    assert not bad_pawn.valid
    assert "pawn" in bad_pawn.reason.lower()


def test_overlay_coordinate_mapping() -> None:
    assert square_to_visual_rc(chess.A8, "white") == (0, 0)
    assert square_to_visual_rc(chess.H1, "white") == (7, 7)
    assert square_to_visual_rc(chess.A8, "black") == (7, 7)
    assert square_to_visual_rc(chess.H1, "black") == (0, 0)


def test_engine_missing_binary_error() -> None:
    with StockfishEngine("/nonexistent/path/to/stockfish_missing") as eng:
        with pytest.raises(StockfishUnavailableError, match="not found"):
            eng.analyse(chess.Board(), time_limit_sec=0.1)


def test_engine_live_analysis_or_skip() -> None:
    binary = resolve_stockfish_path("stockfish")
    if not binary:
        pytest.skip("Stockfish binary is not installed in this environment (install stockfish to run live UCI test).")

    board = chess.Board("r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4")
    with StockfishEngine(binary) as eng:
        res = eng.analyse(board, limit_mode="time", time_limit_sec=0.2, multipv=2)
        move = chess.Move.from_uci(res.best_move_uci)
        assert move in board.legal_moves
        assert len(res.lines) >= 1
        assert res.best_move_san != ""
