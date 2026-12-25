"""Convert 8x8 detected piece matrices to validated FEN strings with turn tracking."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Optional

import chess

Matrix = list[list[Optional[str]]]
VALID_PIECES = frozenset("PNBRQKpnbrqk")


@dataclass
class FenResult:
    """Validated (or rejected) result produced from a detected 8x8 matrix."""

    valid: bool
    fen: Optional[str] = None
    placement: str = ""
    board: Optional[chess.Board] = None
    turn: str = "w"
    last_move_uci: Optional[str] = None
    reason: str = ""


def matrix_to_placement(matrix: Matrix, orientation: str = "white") -> str:
    """Convert a visual 8x8 matrix (row 0 = top of screen) into a FEN piece placement string.

    Rotates 180 degrees when `orientation == 'black'` so output always runs rank 8 -> rank 1,
    file a -> file h.
    """
    if len(matrix) != 8 or any(len(row) != 8 for row in matrix):
        raise ValueError("Board matrix must be exactly 8x8.")

    grid = [list(reversed(row)) for row in reversed(matrix)] if orientation == "black" else matrix
    ranks: list[str] = []

    for row in grid:
        empty = 0
        parts: list[str] = []
        for cell in row:
            if cell is None or cell == "":
                empty += 1
            else:
                if cell not in VALID_PIECES:
                    raise ValueError(f"Unknown piece symbol: {cell!r}")
                if empty > 0:
                    parts.append(str(empty))
                    empty = 0
                parts.append(cell)
        if empty > 0:
            parts.append(str(empty))
        ranks.append("".join(parts))

    return "/".join(ranks)


def infer_castling_rights(board_placement: str) -> str:
    """Conservatively infer possible castling rights purely from home-square occupancy."""
    tmp = chess.Board(f"{board_placement} w - - 0 1")
    rights: list[str] = []
    if tmp.piece_at(chess.E1) == chess.Piece(chess.KING, chess.WHITE):
        if tmp.piece_at(chess.H1) == chess.Piece(chess.ROOK, chess.WHITE):
            rights.append("K")
        if tmp.piece_at(chess.A1) == chess.Piece(chess.ROOK, chess.WHITE):
            rights.append("Q")
    if tmp.piece_at(chess.E8) == chess.Piece(chess.KING, chess.BLACK):
        if tmp.piece_at(chess.H8) == chess.Piece(chess.ROOK, chess.BLACK):
            rights.append("k")
        if tmp.piece_at(chess.A8) == chess.Piece(chess.ROOK, chess.BLACK):
            rights.append("q")
    return "".join(rights) or "-"


def _validate_placement_basics(placement: str) -> Optional[str]:
    """Quick structural sanity checks before invoking full python-chess validation."""
    ranks = placement.split("/")
    if len(ranks) != 8:
        return "Board does not have 8 ranks."

    white_kings = placement.count("K")
    black_kings = placement.count("k")
    if white_kings != 1 or black_kings != 1:
        return f"Expected 1 white & 1 black king (found K={white_kings}, k={black_kings})."

    if "P" in ranks[0] or "p" in ranks[0] or "P" in ranks[7] or "p" in ranks[7]:
        return "Invalid pawn detected on rank 1 or rank 8."

    return None


def validate_fen_position(placement: str, turn: str, castling: str = "-") -> FenResult:
    """Build and validate a `chess.Board` from piece placement, active color, and castling."""
    basic_err = _validate_placement_basics(placement)
    if basic_err:
        return FenResult(valid=False, placement=placement, turn=turn, reason=basic_err)

    fen = f"{placement} {turn} {castling} - 0 1"
    try:
        board = chess.Board(fen)
    except ValueError as exc:
        return FenResult(valid=False, placement=placement, turn=turn, reason=f"Invalid FEN: {exc}")

    if not board.is_valid():
        status = board.status()
        return FenResult(
            valid=False,
            placement=placement,
            turn=turn,
            reason=f"Illegal position (status={status}).",
        )

    return FenResult(
        valid=True,
        fen=board.fen(),
        placement=placement,
        board=board,
        turn=turn,
    )


class TurnTracker:
    """Tracks board history to infer whose turn it is across legal live moves."""

    def __init__(self, default_turn: str = "w") -> None:
        self.default_turn = "b" if default_turn == "b" else "w"
        self.prev_board: Optional[chess.Board] = None

    def reset(self) -> None:
        self.prev_board = None

    def _find_single_legal_move(self, prev: chess.Board, target_placement: str) -> Optional[chess.Move]:
        """Return the legal move producing `target_placement`, if uniquely identifiable."""
        matches: list[chess.Move] = []
        for move in prev.legal_moves:
            candidate = prev.copy(stack=False)
            candidate.push(move)
            if candidate.board_fen() == target_placement:
                matches.append(move)
                if len(matches) > 1:
                    break
        if len(matches) == 1:
            return matches[0]
        if len(matches) > 1:
            for m in matches:
                if m.promotion == chess.QUEEN:
                    return m
            return matches[0]
        return None

    def build_fen(
        self,
        matrix: Matrix,
        orientation: str = "white",
        side_to_play: str = "auto",
    ) -> FenResult:
        """Convert an 8x8 matrix into a validated FenResult, updating turn state if legal."""
        try:
            placement = matrix_to_placement(matrix, orientation=orientation)
        except ValueError as exc:
            return FenResult(valid=False, reason=str(exc))

        basic_err = _validate_placement_basics(placement)
        if basic_err:
            return FenResult(valid=False, placement=placement, reason=basic_err)

        # Explicit turn override mode
        if side_to_play in ("w", "b"):
            castling = infer_castling_rights(placement)
            res = validate_fen_position(placement, side_to_play, castling)
            if res.valid and res.board is not None:
                self.prev_board = res.board.copy(stack=False)
            return res

        # Auto turn inference mode
        if self.prev_board is not None:
            # Same position seen again (no move made)
            if self.prev_board.board_fen() == placement:
                return FenResult(
                    valid=True,
                    fen=self.prev_board.fen(),
                    placement=placement,
                    board=self.prev_board.copy(stack=False),
                    turn="w" if self.prev_board.turn else "b",
                )

            # 1. Check if a single legal move transitioned from previous board
            move = self._find_single_legal_move(self.prev_board, placement)
            if move is not None:
                next_board = self.prev_board.copy(stack=False)
                next_board.push(move)
                self.prev_board = next_board.copy(stack=False)
                return FenResult(
                    valid=True,
                    fen=next_board.fen(),
                    placement=placement,
                    board=next_board,
                    turn="w" if next_board.turn else "b",
                    last_move_uci=move.uci(),
                )

            # 2. Self-correct if we started scanning mid-game on the opposite side's turn
            flipped = self.prev_board.copy(stack=False)
            flipped.turn = not flipped.turn
            if flipped.is_valid():
                alt_move = self._find_single_legal_move(flipped, placement)
                if alt_move is not None:
                    next_board = flipped.copy(stack=False)
                    next_board.push(alt_move)
                    self.prev_board = next_board.copy(stack=False)
                    return FenResult(
                        valid=True,
                        fen=next_board.fen(),
                        placement=placement,
                        board=next_board,
                        turn="w" if next_board.turn else "b",
                        last_move_uci=alt_move.uci(),
                    )

        # Starting position reset or brand-new puzzle jump
        if placement == chess.STARTING_BOARD_FEN:
            board = chess.Board()
            self.prev_board = board.copy(stack=False)
            return FenResult(
                valid=True,
                fen=board.fen(),
                placement=placement,
                board=board,
                turn="w",
            )

        castling = infer_castling_rights(placement)
        preferred = self.default_turn
        fallback = "b" if preferred == "w" else "w"

        res = validate_fen_position(placement, preferred, castling)
        if not res.valid:
            alt = validate_fen_position(placement, fallback, castling)
            if alt.valid:
                res = alt

        if res.valid and res.board is not None:
            self.prev_board = res.board.copy(stack=False)
        return res
