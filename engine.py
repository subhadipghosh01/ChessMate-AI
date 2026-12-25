"""Persistent Stockfish UCI engine wrapper powered by python-chess."""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
import shutil
import threading
from typing import Optional

import chess
import chess.engine


class StockfishUnavailableError(RuntimeError):
    """Raised when the Stockfish executable cannot be found or started."""


@dataclass
class EngineLine:
    """Single principal variation line returned by Stockfish."""

    rank: int
    score_text: str
    score_cp: Optional[int]
    mate_in: Optional[int]
    pv_san: list[str]
    best_move_uci: str
    best_move_san: str

    def format_display(self) -> str:
        moves = " ".join(self.pv_san[:6])
        return f"#{self.rank} [{self.score_text}] {moves}"


@dataclass
class AnalysisResult:
    """Structured analysis result for a single validated board position."""

    best_move_uci: str
    best_move_san: str
    from_square: chess.Square
    to_square: chess.Square
    score_text: str
    score_cp: Optional[int]
    mate_in: Optional[int]
    lines: list[EngineLine] = field(default_factory=list)


def resolve_stockfish_path(configured_path: str) -> Optional[str]:
    """Resolve Stockfish binary path from either an explicit file path or PATH lookup."""
    raw = (configured_path or "").strip() or "stockfish"
    candidate = Path(raw).expanduser()
    if candidate.is_file():
        return str(candidate.resolve())
    found = shutil.which(raw)
    if found:
        return found
    return None


def _format_score(score: chess.engine.PovScore) -> tuple[str, Optional[int], Optional[int]]:
    """Format score consistently from White's perspective."""
    white_score = score.white()
    if white_score.is_mate():
        mate = white_score.mate()
        if mate is None:
            return "M?", None, None
        prefix = "M" if mate > 0 else "-M"
        return f"{prefix}{abs(mate)}", None, int(mate)
    cp = white_score.score()
    if cp is None:
        return "0.00", 0, None
    return f"{cp / 100.0:+.2f}", int(cp), None


class StockfishEngine:
    """Thread-safe persistent UCI connection to a local Stockfish binary."""

    def __init__(self, stockfish_path: str = "stockfish") -> None:
        self.stockfish_path = stockfish_path
        self._engine: Optional[chess.engine.SimpleEngine] = None
        self._resolved_path: Optional[str] = None
        self._lock = threading.Lock()

    def is_running(self) -> bool:
        return self._engine is not None

    def set_path(self, stockfish_path: str) -> None:
        """Update Stockfish binary path and restart lazily on next analysis."""
        cleaned = (stockfish_path or "").strip() or "stockfish"
        with self._lock:
            if cleaned != self.stockfish_path:
                self.stockfish_path = cleaned
                self._close_unlocked()

    def start(self) -> str:
        """Ensure the Stockfish subprocess is running. Returns resolved binary path."""
        with self._lock:
            if self._engine is not None and self._resolved_path:
                return self._resolved_path

            resolved = resolve_stockfish_path(self.stockfish_path)
            if not resolved:
                raise StockfishUnavailableError(
                    f"Stockfish binary not found ('{self.stockfish_path}'). "
                    "Install Stockfish or set its full path in config.json."
                )

            try:
                self._engine = chess.engine.SimpleEngine.popen_uci(resolved)
                self._resolved_path = resolved
                return resolved
            except (OSError, chess.engine.EngineError) as exc:
                self._engine = None
                self._resolved_path = None
                raise StockfishUnavailableError(
                    f"Failed to start Stockfish at '{resolved}': {exc}"
                ) from exc

    def analyse(
        self,
        board: chess.Board,
        limit_mode: str = "time",
        time_limit_sec: float = 0.3,
        depth_limit: int = 14,
        multipv: int = 2,
    ) -> AnalysisResult:
        """Analyse `board` and return best move (UCI + SAN), eval score, and top PV lines."""
        if board.is_game_over():
            raise ValueError("Position is already game over; no legal move available.")

        limit = (
            chess.engine.Limit(depth=max(1, int(depth_limit)))
            if limit_mode == "depth"
            else chess.engine.Limit(time=max(0.05, float(time_limit_sec)))
        )

        legal_count = board.legal_moves.count()
        effective_multipv = max(1, min(int(multipv), legal_count))

        self.start()
        with self._lock:
            if self._engine is None:
                raise StockfishUnavailableError("Stockfish engine is not running.")
            try:
                raw_infos = self._engine.analyse(board, limit, multipv=effective_multipv)
            except chess.engine.EngineTerminatedError as exc:
                self._close_unlocked()
                raise StockfishUnavailableError(f"Stockfish terminated unexpectedly: {exc}") from exc

        infos = raw_infos if isinstance(raw_infos, list) else [raw_infos]
        lines: list[EngineLine] = []

        for idx, info in enumerate(infos, start=1):
            pv = info.get("pv") or []
            if not pv:
                continue
            score_obj = info.get("score")
            if score_obj is not None:
                score_text, score_cp, mate_in = _format_score(score_obj)
            else:
                score_text, score_cp, mate_in = "0.00", 0, None

            temp_board = board.copy(stack=False)
            pv_san: list[str] = []
            for mv in pv[:6]:
                if mv not in temp_board.legal_moves:
                    break
                pv_san.append(temp_board.san(mv))
                temp_board.push(mv)

            first_move = pv[0]
            first_san = pv_san[0] if pv_san else first_move.uci()
            lines.append(
                EngineLine(
                    rank=idx,
                    score_text=score_text,
                    score_cp=score_cp,
                    mate_in=mate_in,
                    pv_san=pv_san,
                    best_move_uci=first_move.uci(),
                    best_move_san=first_san,
                )
            )

        if not lines:
            raise RuntimeError("Stockfish returned no principal variation lines.")

        top = lines[0]
        move = chess.Move.from_uci(top.best_move_uci)
        return AnalysisResult(
            best_move_uci=top.best_move_uci,
            best_move_san=top.best_move_san,
            from_square=move.from_square,
            to_square=move.to_square,
            score_text=top.score_text,
            score_cp=top.score_cp,
            mate_in=top.mate_in,
            lines=lines,
        )

    def _close_unlocked(self) -> None:
        if self._engine is not None:
            try:
                self._engine.quit()
            except Exception:
                pass
            finally:
                self._engine = None
                self._resolved_path = None

    def close(self) -> None:
        """Cleanly terminate the Stockfish subprocess."""
        with self._lock:
            self._close_unlocked()

    def __enter__(self) -> "StockfishEngine":
        return self

    def __exit__(self, *_exc) -> None:
        self.close()
