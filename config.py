"""Configuration management for the read-only chess screen analyzer."""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
import json
import os
from pathlib import Path
import tempfile
from typing import Any

DEFAULT_CONFIG_PATH = Path("config.json")


def default_board_region() -> dict[str, int]:
    return {"left": 0, "top": 0, "width": 0, "height": 0}


@dataclass
class AppConfig:
    """Persisted application configuration."""

    board_region: dict[str, int] = field(default_factory=default_board_region)
    stockfish_path: str = "stockfish"
    orientation: str = "white"  # "white" (White at bottom) or "black" (Black at bottom)
    side_to_play: str = "auto"  # "auto" | "w" | "b"
    limit_mode: str = "time"  # "time" | "depth"
    time_limit_sec: float = 0.3
    depth_limit: int = 14
    multipv: int = 2
    match_threshold: float = 0.72
    frame_diff_threshold: float = 2.5
    poll_interval_ms: int = 120
    templates_dir: str = "templates"
    show_overlay: bool = True

    def has_valid_region(self) -> bool:
        """Return True if a usable positive-sized screen region is configured."""
        r = self.board_region
        return (
            isinstance(r, dict)
            and int(r.get("width", 0)) >= 64
            and int(r.get("height", 0)) >= 64
        )

    def normalize(self) -> "AppConfig":
        """Clamp and normalize config values into safe bounds."""
        r = self.board_region if isinstance(self.board_region, dict) else default_board_region()
        self.board_region = {
            "left": int(r.get("left", 0)),
            "top": int(r.get("top", 0)),
            "width": max(0, int(r.get("width", 0))),
            "height": max(0, int(r.get("height", 0))),
        }
        self.stockfish_path = str(self.stockfish_path or "stockfish").strip() or "stockfish"
        self.orientation = "black" if str(self.orientation).lower() == "black" else "white"
        stp = str(self.side_to_play).lower()
        self.side_to_play = stp if stp in ("auto", "w", "b") else "auto"
        self.limit_mode = "depth" if str(self.limit_mode).lower() == "depth" else "time"
        self.time_limit_sec = max(0.05, min(30.0, float(self.time_limit_sec)))
        self.depth_limit = max(1, min(30, int(self.depth_limit)))
        self.multipv = max(1, min(5, int(self.multipv)))
        self.match_threshold = max(0.1, min(0.99, float(self.match_threshold)))
        self.frame_diff_threshold = max(0.0, min(50.0, float(self.frame_diff_threshold)))
        self.poll_interval_ms = max(40, min(2000, int(self.poll_interval_ms)))
        self.templates_dir = str(self.templates_dir or "templates").strip() or "templates"
        self.show_overlay = bool(self.show_overlay)
        return self

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "AppConfig":
        valid_fields = cls.__dataclass_fields__.keys()
        filtered = {k: v for k, v in data.items() if k in valid_fields}
        return cls(**filtered).normalize()


def load_config(path: str | Path = DEFAULT_CONFIG_PATH) -> AppConfig:
    """Load configuration from JSON, falling back cleanly to defaults if missing/corrupt."""
    cfg_path = Path(path)
    if not cfg_path.is_file():
        return AppConfig()
    try:
        raw = json.loads(cfg_path.read_text(encoding="utf-8"))
        if not isinstance(raw, dict):
            return AppConfig()
        return AppConfig.from_dict(raw)
    except (OSError, ValueError, TypeError):
        return AppConfig()


def save_config(cfg: AppConfig, path: str | Path = DEFAULT_CONFIG_PATH) -> Path:
    """Atomically write configuration to JSON."""
    cfg.normalize()
    cfg_path = Path(path)
    cfg_path.parent.mkdir(parents=True, exist_ok=True)
    payload = json.dumps(cfg.to_dict(), indent=2) + "\n"

    fd, tmp_name = tempfile.mkstemp(prefix=".cfg_", suffix=".tmp", dir=str(cfg_path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(payload)
        os.replace(tmp_name, cfg_path)
    except Exception:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)
        raise
    return cfg_path
