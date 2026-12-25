"""Read-Only Chess Screen Analyzer — main entry point & Tkinter control panel."""

from __future__ import annotations

import queue
import sys
import threading
import time
import tkinter as tk
from tkinter import filedialog, messagebox, ttk
from typing import Optional


def _enable_windows_dpi_awareness() -> None:
    """Align Tkinter logical coordinates with mss physical pixels on Windows high-DPI screens."""
    if not sys.platform.startswith("win"):
        return
    try:
        import ctypes

        try:
            # PROCESS_PER_MONITOR_DPI_AWARE (Windows 8.1+)
            ctypes.windll.shcore.SetProcessDpiAwareness(2)
        except Exception:
            ctypes.windll.user32.SetProcessDPIAware()
    except Exception:
        pass


_enable_windows_dpi_awareness()

from calibrator import capture_starting_templates, select_board_region
from capture import BoardCapturer
from config import AppConfig, load_config, save_config
from detector import BoardDetector
from engine import AnalysisResult, StockfishEngine, StockfishUnavailableError
from fen_builder import TurnTracker
from overlay import MoveOverlay


class ChessAnalyzerApp:
    """Tkinter control panel driving a background read-only analysis worker."""

    def __init__(self, root: tk.Tk) -> None:
        self.root = root
        self.root.title("ChessMate — Read-Only Board Analyzer")
        self.root.geometry("460x600")
        self.root.minsize(420, 540)
        self.root.configure(bg="#141820")

        self.cfg: AppConfig = load_config()
        self.detector = BoardDetector(
            templates_dir=self.cfg.templates_dir,
            match_threshold=self.cfg.match_threshold,
        )
        self.tracker = TurnTracker(default_turn="w")
        self.engine = StockfishEngine(self.cfg.stockfish_path)
        self.overlay = MoveOverlay(self.root)
        self.overlay.set_region(self.cfg.board_region)

        self.ui_queue: queue.Queue = queue.Queue()
        self.stop_event = threading.Event()
        self.scanning = False
        self.force_rescan = threading.Event()
        self.reset_capture = threading.Event()
        self.worker: Optional[threading.Thread] = None

        self._configure_styles()
        self._build_ui()
        self._load_templates_status()
        self._sync_overlay_visibility()

        self.root.protocol("WM_DELETE_WINDOW", self.on_close)
        self.worker = threading.Thread(target=self._scan_loop, daemon=True)
        self.worker.start()
        self._poll_ui_queue()

    def _configure_styles(self) -> None:
        style = ttk.Style(self.root)
        style.theme_use("clam")
        style.configure("TFrame", background="#141820")
        style.configure("Card.TFrame", background="#1c222e")
        style.configure("TLabel", background="#141820", foreground="#f1f5f9", font=("Segoe UI", 9))
        style.configure("Card.TLabel", background="#1c222e", foreground="#f1f5f9", font=("Segoe UI", 9))
        style.configure("Muted.TLabel", background="#1c222e", foreground="#94a3b8", font=("Segoe UI", 8))
        style.configure("Header.TLabel", background="#141820", foreground="#fbbf24", font=("Segoe UI", 14, "bold"))
        style.configure("BigMove.TLabel", background="#1c222e", foreground="#22c55e", font=("Segoe UI", 22, "bold"))
        style.configure("Eval.TLabel", background="#1c222e", foreground="#fde047", font=("Segoe UI", 12, "bold"))
        style.configure("TButton", font=("Segoe UI", 9, "bold"), padding=5)
        style.configure("TRadiobutton", background="#1c222e", foreground="#e2e8f0", font=("Segoe UI", 9))
        style.configure("TCheckbutton", background="#1c222e", foreground="#e2e8f0", font=("Segoe UI", 9))

    def _build_ui(self) -> None:
        pad = {"padx": 12, "pady": 6}
        header = ttk.Frame(self.root)
        header.pack(fill=tk.X, padx=12, pady=(10, 4))
        ttk.Label(header, text="CHESSMATE ANALYZER", style="Header.TLabel").pack(side=tk.LEFT)
        ttk.Label(header, text="READ-ONLY • NO AUTO-CLICK", foreground="#94a3b8").pack(side=tk.RIGHT)

        # ---- Calibration Card ----
        cal_card = ttk.Frame(self.root, style="Card.TFrame", padding=10)
        cal_card.pack(fill=tk.X, **pad)
        ttk.Label(cal_card, text="CALIBRATION", style="Muted.TLabel").pack(anchor="w")

        self.region_var = tk.StringVar(value=self._format_region())
        ttk.Label(cal_card, textvariable=self.region_var, style="Card.TLabel").pack(anchor="w", pady=(2, 6))

        btn_row = ttk.Frame(cal_card, style="Card.TFrame")
        btn_row.pack(fill=tk.X)
        ttk.Button(btn_row, text="Select Board Region", command=self.on_select_region).pack(
            side=tk.LEFT, expand=True, fill=tk.X, padx=(0, 4)
        )
        ttk.Button(btn_row, text="Capture Templates", command=self.on_capture_templates).pack(
            side=tk.LEFT, expand=True, fill=tk.X, padx=(4, 0)
        )

        self.tpl_status_var = tk.StringVar(value="")
        ttk.Label(cal_card, textvariable=self.tpl_status_var, style="Muted.TLabel").pack(anchor="w", pady=(6, 0))

        # ---- Controls Card ----
        ctrl_card = ttk.Frame(self.root, style="Card.TFrame", padding=10)
        ctrl_card.pack(fill=tk.X, **pad)

        top_ctrl = ttk.Frame(ctrl_card, style="Card.TFrame")
        top_ctrl.pack(fill=tk.X, pady=(0, 8))
        self.scan_btn_var = tk.StringVar(value="Start Live Scan")
        ttk.Button(top_ctrl, textvariable=self.scan_btn_var, command=self.on_toggle_scan).pack(
            side=tk.LEFT, expand=True, fill=tk.X, padx=(0, 4)
        )
        ttk.Button(top_ctrl, text="Re-scan Now", command=self.on_force_rescan).pack(
            side=tk.LEFT, padx=4
        )
        ttk.Button(top_ctrl, text="Flip Board", command=self.on_flip_orientation).pack(
            side=tk.LEFT, padx=(4, 0)
        )

        opt_row = ttk.Frame(ctrl_card, style="Card.TFrame")
        opt_row.pack(fill=tk.X, pady=2)
        ttk.Label(opt_row, text="Orientation:", style="Card.TLabel").pack(side=tk.LEFT)
        self.orient_var = tk.StringVar(value=self.cfg.orientation)
        ttk.Label(opt_row, textvariable=self.orient_var, style="Muted.TLabel").pack(side=tk.LEFT, padx=(6, 16))

        ttk.Label(opt_row, text="Turn:", style="Card.TLabel").pack(side=tk.LEFT)
        self.turn_var = tk.StringVar(value=self.cfg.side_to_play)
        turn_box = ttk.Combobox(
            opt_row, textvariable=self.turn_var, values=("auto", "w", "b"), width=6, state="readonly"
        )
        turn_box.pack(side=tk.LEFT, padx=6)
        turn_box.bind("<<ComboboxSelected>>", lambda _e: self._apply_settings())

        self.overlay_var = tk.BooleanVar(value=self.cfg.show_overlay)
        ttk.Checkbutton(
            opt_row, text="Overlay", variable=self.overlay_var, command=self._apply_settings
        ).pack(side=tk.RIGHT)

        # ---- Engine Card ----
        eng_card = ttk.Frame(self.root, style="Card.TFrame", padding=10)
        eng_card.pack(fill=tk.X, **pad)
        ttk.Label(eng_card, text="STOCKFISH ENGINE", style="Muted.TLabel").pack(anchor="w")

        path_row = ttk.Frame(eng_card, style="Card.TFrame")
        path_row.pack(fill=tk.X, pady=(4, 6))
        self.sf_path_var = tk.StringVar(value=self.cfg.stockfish_path)
        ttk.Entry(path_row, textvariable=self.sf_path_var).pack(side=tk.LEFT, expand=True, fill=tk.X, padx=(0, 4))
        ttk.Button(path_row, text="Browse", command=self.on_browse_stockfish).pack(side=tk.LEFT, padx=2)
        ttk.Button(path_row, text="Save", command=self._apply_settings).pack(side=tk.LEFT, padx=(2, 0))

        lim_row = ttk.Frame(eng_card, style="Card.TFrame")
        lim_row.pack(fill=tk.X)
        self.limit_mode_var = tk.StringVar(value=self.cfg.limit_mode)
        ttk.Radiobutton(
            lim_row, text="Time (s):", variable=self.limit_mode_var, value="time", command=self._apply_settings
        ).pack(side=tk.LEFT)
        self.time_var = tk.StringVar(value=str(self.cfg.time_limit_sec))
        ttk.Entry(lim_row, textvariable=self.time_var, width=6).pack(side=tk.LEFT, padx=(4, 14))

        ttk.Radiobutton(
            lim_row, text="Depth:", variable=self.limit_mode_var, value="depth", command=self._apply_settings
        ).pack(side=tk.LEFT)
        self.depth_var = tk.StringVar(value=str(self.cfg.depth_limit))
        ttk.Entry(lim_row, textvariable=self.depth_var, width=5).pack(side=tk.LEFT, padx=(4, 0))

        # ---- Analysis Output Card ----
        out_card = ttk.Frame(self.root, style="Card.TFrame", padding=12)
        out_card.pack(fill=tk.BOTH, expand=True, **pad)
        ttk.Label(out_card, text="SUGGESTED MOVE", style="Muted.TLabel").pack(anchor="w")

        move_row = ttk.Frame(out_card, style="Card.TFrame")
        move_row.pack(fill=tk.X, pady=(4, 6))
        self.best_move_var = tk.StringVar(value="—")
        self.eval_var = tk.StringVar(value="0.00")
        ttk.Label(move_row, textvariable=self.best_move_var, style="BigMove.TLabel").pack(side=tk.LEFT)
        ttk.Label(move_row, textvariable=self.eval_var, style="Eval.TLabel").pack(side=tk.RIGHT)

        self.lines_var = tk.StringVar(value="Waiting for valid board position…")
        ttk.Label(out_card, textvariable=self.lines_var, style="Card.TLabel", wraplength=400, justify=tk.LEFT).pack(
            anchor="w", pady=(0, 8)
        )

        fen_row = ttk.Frame(out_card, style="Card.TFrame")
        fen_row.pack(fill=tk.X)
        self.fen_var = tk.StringVar(value="")
        ttk.Entry(fen_row, textvariable=self.fen_var, state="readonly").pack(
            side=tk.LEFT, expand=True, fill=tk.X, padx=(0, 4)
        )
        ttk.Button(fen_row, text="Copy FEN", command=self.on_copy_fen).pack(side=tk.LEFT)

        # ---- Status Bar ----
        self.status_var = tk.StringVar(value="Ready. Calibrate board region & templates to start.")
        ttk.Label(self.root, textvariable=self.status_var, foreground="#94a3b8", padding=(12, 4)).pack(
            fill=tk.X, anchor="w"
        )

    def _format_region(self) -> str:
        if not self.cfg.has_valid_region():
            return "Board Region: Not selected"
        r = self.cfg.board_region
        return f"Board Region: {r['width']}×{r['height']} px at ({r['left']}, {r['top']})"

    def _load_templates_status(self) -> None:
        count = self.detector.load_templates(self.cfg.templates_dir)
        missing = self.detector.missing_templates()
        if count >= 12:
            self.tpl_status_var.set(f"Templates: Ready ({count}/12 pieces loaded from '{self.cfg.templates_dir}/')")
        elif count > 0:
            self.tpl_status_var.set(f"Templates: Incomplete (missing: {', '.join(missing)})")
        else:
            self.tpl_status_var.set(
                f"Templates: None found in '{self.cfg.templates_dir}/'. Open starting position & click Capture."
            )

    def _sync_overlay_visibility(self) -> None:
        if not self.cfg.show_overlay:
            self.overlay.hide()

    def _apply_settings(self) -> None:
        try:
            self.cfg.time_limit_sec = float(self.time_var.get())
        except ValueError:
            self.time_var.set(str(self.cfg.time_limit_sec))
        try:
            self.cfg.depth_limit = int(self.depth_var.get())
        except ValueError:
            self.depth_var.set(str(self.cfg.depth_limit))

        self.cfg.limit_mode = self.limit_mode_var.get()
        self.cfg.side_to_play = self.turn_var.get()
        self.cfg.orientation = self.orient_var.get()
        self.cfg.show_overlay = bool(self.overlay_var.get())
        self.cfg.stockfish_path = self.sf_path_var.get().strip() or "stockfish"
        self.cfg.normalize()

        self.engine.set_path(self.cfg.stockfish_path)
        save_config(self.cfg)
        self._sync_overlay_visibility()
        self.reset_capture.set()
        self.force_rescan.set()
        self.status_var.set("Settings saved to config.json.")

    def on_select_region(self) -> None:
        self.overlay.hide()
        self.root.withdraw()
        try:
            region = select_board_region(self.root)
        finally:
            self.root.deiconify()
        if region is None:
            self.status_var.set("Region selection cancelled.")
            return
        self.cfg.board_region = region
        save_config(self.cfg)
        self.region_var.set(self._format_region())
        self.overlay.set_region(region)
        self.reset_capture.set()
        self.status_var.set("Board region saved. Now capture templates from the starting position.")

    def on_capture_templates(self) -> None:
        if not self.cfg.has_valid_region():
            messagebox.showwarning("Board Region Missing", "Please select the board region first.")
            return
        # Hide app window and overlay briefly so they never contaminate captured piece templates
        self.overlay.hide()
        self.root.withdraw()
        self.root.update()
        time.sleep(0.18)
        try:
            saved = capture_starting_templates(
                self.cfg.board_region,
                templates_dir=self.cfg.templates_dir,
                orientation=self.cfg.orientation,
            )
            self._load_templates_status()
            self.tracker.reset()
            self.reset_capture.set()
            self.status_var.set(f"Captured {len(saved)} template files into '{self.cfg.templates_dir}/'.")
        except Exception as exc:
            messagebox.showerror("Template Capture Failed", str(exc))
        finally:
            self.root.deiconify()

    def on_toggle_scan(self) -> None:
        if not self.scanning:
            if not self.cfg.has_valid_region():
                messagebox.showwarning("Board Region Missing", "Select the board region first.")
                return
            if not self.detector.loaded:
                self._load_templates_status()
            if not self.detector.loaded:
                messagebox.showwarning(
                    "Templates Missing",
                    "Capture all 12 piece templates from a starting position first.",
                )
                return
            self.scanning = True
            self.scan_btn_var.set("Pause Live Scan")
            self.reset_capture.set()
            self.force_rescan.set()
            self.status_var.set("Live scanning active…")
        else:
            self.scanning = False
            self.scan_btn_var.set("Resume Live Scan")
            self.overlay.hide()
            self.status_var.set("Scanning paused.")

    def on_force_rescan(self) -> None:
        self.reset_capture.set()
        self.force_rescan.set()

    def on_flip_orientation(self) -> None:
        nxt = "black" if self.cfg.orientation == "white" else "white"
        self.orient_var.set(nxt)
        self.tracker.reset()
        self._apply_settings()

    def on_browse_stockfish(self) -> None:
        path = filedialog.askopenfilename(title="Select Stockfish Executable")
        if path:
            self.sf_path_var.set(path)
            self._apply_settings()

    def on_copy_fen(self) -> None:
        fen = self.fen_var.get()
        if fen:
            self.root.clipboard_clear()
            self.root.clipboard_append(fen)
            self.status_var.set("FEN copied to clipboard.")

    def _scan_loop(self) -> None:
        # Keep mss lifecycle strictly inside the worker thread for Windows GDI thread-safety
        last_analyzed_fen = ""
        with BoardCapturer(diff_threshold=self.cfg.frame_diff_threshold) as capturer:
            while not self.stop_event.is_set():
                poll_sec = max(0.04, self.cfg.poll_interval_ms / 1000.0)
                if not self.scanning or not self.cfg.has_valid_region() or not self.detector.loaded:
                    self.stop_event.wait(poll_sec)
                    continue

                if self.reset_capture.is_set():
                    self.reset_capture.clear()
                    capturer.reset()

                forced = self.force_rescan.is_set()
                if forced:
                    self.force_rescan.clear()

                try:
                    frame = capturer.grab(self.cfg.board_region)
                    # Do NOT commit baseline until detection + FEN validation succeed
                    if not forced and not capturer.has_changed(frame, commit=False):
                        self.stop_event.wait(poll_sec)
                        continue

                    det = self.detector.detect(frame)
                    if not det.is_confident:
                        self.ui_queue.put(
                            ("status", f"Skipped mid-drag/uncertain frame (min conf {det.min_confidence:.2f}).")
                        )
                        self.stop_event.wait(poll_sec)
                        continue

                    fen_res = self.tracker.build_fen(
                        det.matrix,
                        orientation=self.cfg.orientation,
                        side_to_play=self.cfg.side_to_play,
                    )
                    if not fen_res.valid or fen_res.board is None or fen_res.fen is None:
                        self.ui_queue.put(("status", f"Skipped invalid frame: {fen_res.reason}"))
                        self.stop_event.wait(poll_sec)
                        continue

                    # Frame is valid & confident — commit as the new diff baseline
                    capturer.has_changed(frame, commit=True)

                    if not forced and fen_res.fen == last_analyzed_fen:
                        self.stop_event.wait(poll_sec)
                        continue
                    last_analyzed_fen = fen_res.fen

                    if fen_res.board.is_game_over():
                        self.ui_queue.put(("gameover", fen_res.fen))
                        self.stop_event.wait(poll_sec)
                        continue

                    analysis = self.engine.analyse(
                        fen_res.board,
                        limit_mode=self.cfg.limit_mode,
                        time_limit_sec=self.cfg.time_limit_sec,
                        depth_limit=self.cfg.depth_limit,
                        multipv=self.cfg.multipv,
                    )
                    self.ui_queue.put(("analysis", fen_res.fen, analysis))

                except StockfishUnavailableError as exc:
                    self.ui_queue.put(("engine_error", str(exc)))
                    self.stop_event.wait(0.8)
                except Exception as exc:
                    self.ui_queue.put(("status", f"Frame skipped: {exc}"))
                    self.stop_event.wait(poll_sec)

    def _poll_ui_queue(self) -> None:
        try:
            while True:
                item = self.ui_queue.get_nowait()
                kind = item[0]
                if kind == "status":
                    self.status_var.set(item[1])
                elif kind == "gameover":
                    self.fen_var.set(item[1])
                    self.best_move_var.set("GAME OVER")
                    self.lines_var.set("Position is checkmate or draw.")
                    self.overlay.clear()
                elif kind == "engine_error":
                    self.status_var.set(item[1])
                    self.lines_var.set(item[1])
                    self.overlay.clear()
                elif kind == "analysis":
                    fen: str = item[1]
                    res: AnalysisResult = item[2]
                    self.fen_var.set(fen)
                    self.best_move_var.set(f"{res.best_move_san}  ({res.best_move_uci})")
                    self.eval_var.set(res.score_text)
                    self.lines_var.set("\n".join(line.format_display() for line in res.lines))
                    self.status_var.set(f"Updated • Eval {res.score_text}")
                    if self.cfg.show_overlay:
                        self.overlay.show_move(res.from_square, res.to_square, self.cfg.orientation)
                    else:
                        self.overlay.hide()
        except queue.Empt
