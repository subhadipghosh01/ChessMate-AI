package com.chessmate.analyzer.service

import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.IBinder
import android.provider.Settings
import androidx.core.app.NotificationCompat
import com.chessmate.analyzer.R
import com.chessmate.analyzer.capture.ScreenCapturer
import com.chessmate.analyzer.chess.TurnTracker
import com.chessmate.analyzer.config.AppConfig
import com.chessmate.analyzer.config.ConfigStore
import com.chessmate.analyzer.engine.AnalysisResult
import com.chessmate.analyzer.engine.StockfishEngine
import com.chessmate.analyzer.engine.StockfishUnavailableException
import com.chessmate.analyzer.overlay.FloatingControlOverlay
import com.chessmate.analyzer.overlay.MoveOverlayController
import com.chessmate.analyzer.overlay.RegionSelectorOverlay
import com.chessmate.analyzer.ui.MainActivity
import com.chessmate.analyzer.vision.BoardDetector
import com.chessmate.analyzer.vision.FrameDiff
import com.chessmate.analyzer.vision.TemplateStorage
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.util.concurrent.atomic.AtomicBoolean

data class AnalyzerUiState(
    val captureRunning: Boolean = false,
    val scanning: Boolean = false,
    val templatesLoadedCount: Int = 0,
    val bestMoveText: String = "—",
    val evalText: String = "0.00",
    val linesText: String = "Waiting for valid board position…",
    val fenText: String = "",
    val statusText: String = "Ready. Grant Overlay permission, start capture, then calibrate your board.",
    val config: AppConfig = AppConfig(),
    val lastAnalysis: AnalysisResult? = null
)

/**
 * Foreground MediaProjection service coordinating screen capture, template detection,
 * FEN/turn validation, Stockfish UCI analysis, and click-through move arrow overlay.
 */
class BoardCaptureService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var scanJob: Job? = null

    private lateinit var configStore: ConfigStore
    private lateinit var engine: StockfishEngine
    private lateinit var moveOverlay: MoveOverlayController
    private var floatingOverlay: FloatingControlOverlay? = null
    private var selectorOverlay: RegionSelectorOverlay? = null
    private var capturer: ScreenCapturer? = null

    private val detector = BoardDetector()
    private val frameDiff = FrameDiff()
    private val turnTracker = TurnTracker()
    private val forceRescan = AtomicBoolean(false)

    @Volatile
    private var config: AppConfig = AppConfig()
    @Volatile
    private var scanning: Boolean = false
    @Volatile
    private var lastAnalyzedFen: String = ""

    override fun onCreate() {
        super.onCreate()
        activeInstance = this
        configStore = ConfigStore(this)
        config = configStore.load()
        detector.matchThreshold = config.matchThreshold
        frameDiff.diffThreshold = config.frameDiffThreshold
        engine = StockfishEngine(this)
        moveOverlay = MoveOverlayController(this)
        moveOverlay.setRegion(config.boardRegion)

        val templates = TemplateStorage.loadTemplates(this)
        val count = detector.loadTemplatesMap(templates)
        updateState {
            it.copy(
                config = config,
                templatesLoadedCount = count,
                statusText = if (count >= 12) {
                    "Loaded $count/12 templates. Start capture to begin."
                } else {
                    "Ready. Start capture, select board region, then capture starting templates."
                }
            )
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_START -> {
                val resultCode = intent.getIntExtra(EXTRA_RESULT_CODE, Activity.RESULT_CANCELED)
                val data: Intent? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    intent.getParcelableExtra(EXTRA_RESULT_DATA, Intent::class.java)
                } else {
                    @Suppress("DEPRECATION")
                    intent.getParcelableExtra(EXTRA_RESULT_DATA)
                }
                if (resultCode == Activity.RESULT_OK && data != null) {
                    startCaptureForeground(resultCode, data)
                } else {
                    updateState { it.copy(statusText = "Screen capture permission denied.") }
                }
            }
            ACTION_STOP -> stopSelf()
            ACTION_TOGGLE_SCAN -> toggleScan()
            ACTION_FORCE_RESCAN -> triggerRescan()
            ACTION_CAPTURE_TEMPLATES -> captureTemplatesFromCurrentFrame()
            ACTION_SELECT_REGION -> showRegionSelector()
            ACTION_FLIP -> flipOrientation()
            ACTION_RELOAD_CONFIG -> reloadConfigFromStore()
        }
        return START_NOT_STICKY
    }

    private fun startCaptureForeground(resultCode: Int, data: Intent) {
        ensureNotificationChannel()
        val notification = buildNotification()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
            )
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }

        val mpm = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        val projection = mpm.getMediaProjection(resultCode, data)
        if (projection == null) {
            updateState { it.copy(statusText = "Failed to acquire MediaProjection.") }
            stopSelf()
            return
        }

        capturer?.release()
        capturer = ScreenCapturer(this, projection) {
            scope.launch { stopSelf() }
        }.also { it.start() }

        if (canDrawOverlays() && config.showFloatingPill) {
            ensureFloatingOverlay().show()
        }

        updateState {
            it.copy(
                captureRunning = true,
                statusText = "Capture active. Open your chessboard and use Box → Tpl → Scan."
            )
        }
        startScanLoop()
    }

    private fun ensureFloatingOverlay(): FloatingControlOverlay {
        return floatingOverlay ?: FloatingControlOverlay(
            context = this,
            onSelectRegion = { showRegionSelector() },
            onCaptureTemplates = { captureTemplatesFromCurrentFrame() },
            onToggleScan = { toggleScan() },
            onFlip = { flipOrientation() },
            onOpenApp = {
                val i = Intent(this, MainActivity::class.java).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                }
                startActivity(i)
            }
        ).also { floatingOverlay = it }
    }

    private fun canDrawOverlays(): Boolean = Settings.canDrawOverlays(this)

    fun reloadConfigFromStore() {
        config = configStore.load()
        detector.matchThreshold = config.matchThreshold
        frameDiff.diffThreshold = config.frameDiffThreshold
        frameDiff.reset()
        moveOverlay.setRegion(config.boardRegion)
        if (!config.showOverlay) {
            moveOverlay.hide()
        } else {
            _state.value.lastAnalysis?.let {
                moveOverlay.showMove(it.fromSquare, it.toSquare, config.orientation)
            }
        }
        if (capturer != null && canDrawOverlays()) {
            if (config.showFloatingPill) {
                ensureFloatingOverlay().show()
            } else {
                floatingOverlay?.hide()
            }
        }
        forceRescan.set(true)
        updateState { it.copy(config = config, statusText = "Settings applied.") }
    }

    private fun flipOrientation() {
        val next = if (config.orientation == "white") "black" else "white"
        config = config.copy(orientation = next).normalized()
        configStore.save(config)
        turnTracker.reset()
        frameDiff.reset()
        forceRescan.set(true)
        lastAnalyzedFen = ""
        updateState { it.copy(config = config, statusText = "Orientation flipped to $next at bottom.") }
    }

    private fun toggleScan() {
        if (!scanning) {
            if (!config.boardRegion.isValid()) {
                updateState { it.copy(statusText = "Select board region first (tap Box or Select Board Region).") }
                return
            }
            if (!detector.loaded) {
                val count = detector.loadTemplatesMap(TemplateStorage.loadTemplates(this))
                if (count < 12) {
                    updateState {
                        it.copy(
                            templatesLoadedCount = count,
                            statusText = "Templates incomplete ($count/12). Capture starting position first."
                        )
                    }
                    return
                }
            }
            scanning = true
            frameDiff.reset()
            forceRescan.set(true)
            floatingOverlay?.updateScanning(true)
            updateState { it.copy(scanning = true, statusText = "Live scanning active…") }
        } else {
            scanning = false
            floatingOverlay?.updateScanning(false)
            updateState { it.copy(scanning = false, statusText = "Scanning paused.") }
        }
    }

    private fun triggerRescan() {
        frameDiff.reset()
        lastAnalyzedFen = ""
        forceRescan.set(true)
        updateState { it.copy(statusText = "Re-scanning board…") }
    }

    private fun showRegionSelector() {
        if (!canDrawOverlays()) {
            updateState { it.copy(statusText = "Grant Overlay permission first.") }
            return
        }
        moveOverlay.hide()
        floatingOverlay?.hide()
        selectorOverlay?.dismiss()
        selectorOverlay = RegionSelectorOverlay(
            context = this,
            initialRegion = config.boardRegion,
            onConfirmed = { region ->
                selectorOverlay = null
                config = config.copy(boardRegion = region).normalized()
                configStore.save(config)
                moveOverlay.setRegion(region)
                frameDiff.reset()
                if (config.showFloatingPill) ensureFloatingOverlay().show()
                updateState {
                    it.copy(
                        config = config,
                        statusText = "Region saved (${region.width}×${region.height}). Place starting position & tap Tpl."
                    )
                }
            },
            onCancelled = {
                selectorOverlay = null
                if (config.showFloatingPill && capturer != null) ensureFloatingOverlay().show()
                updateState { it.copy(statusText = "Region selection cancelled.") }
            }
        ).also { it.show() }
    }

    private fun captureTemplatesFromCurrentFrame() {
        val cap = capturer
        if (cap == null) {
            updateState { it.copy(statusText = "Start Screen Capture first.") }
            return
        }
        if (!config.boardRegion.isValid()) {
            updateState { it.copy(statusText = "Select board region before capturing templates.") }
            return
        }
        // Temporarily hide overlays so arrow/borders don't pollute templates
        moveOverlay.hide()
        floatingOverlay?.hide()

        scope.launch {
            delay(140)
            val savedCount = withContext(Dispatchers.Default) {
                val frame = cap.grabRegion(config.boardRegion) ?: return@withContext -1
                val templates = detector.extractAndLoadFromStartingImage(frame, config.orientation)
                TemplateStorage.saveTemplates(this@BoardCaptureService, templates)
                detector.loadedPieceCount()
            }
            if (config.showFloatingPill && canDrawOverlays()) {
                ensureFloatingOverlay().show()
            }
            if (savedCount >= 12) {
                turnTracker.reset()
                frameDiff.reset()
                lastAnalyzedFen = ""
                forceRescan.set(true)
                updateState {
                    it.copy(
                        templatesLoadedCount = savedCount,
                        statusText = "Captured $savedCount/12 piece templates. Tap Scan to start!"
                    )
                }
            } else {
                updateState {
                    it.copy(statusText = "Could not capture frame yet — make sure screen content is updating.")
                }
            }
        }
    }

    private fun startScanLoop() {
        scanJob?.cancel()
        scanJob = scope.launch(Dispatchers.Default) {
            while (isActive) {
                val pollMs = config.pollIntervalMs.coerceIn(80L, 2000L)
                val cap = capturer
                if (!scanning || cap == null || !config.boardRegion.isValid() || !detector.loaded) {
                    delay(pollMs)
                    continue
                }

                val forced = forceRescan.getAndSet(false)
                try {
                    val frame = cap.grabRegion(config.boardRegion)
                    if (frame == null) {
                        delay(pollMs)
                        continue
                    }

                    if (!forced && !frameDiff.hasChanged(frame, commit = true)) {
                        delay(pollMs)
                        continue
                    }
                    if (forced) {
                        frameDiff.hasChanged(frame, commit = true)
                    }

                    val det = detector.detect(frame)
                    if (!det.isConfident) {
                        val minC = "%.2f".format(det.minConfidence)
                        updateState { it.copy(statusText = "Skipped uncertain/mid-drag frame (min conf $minC).") }
                        delay(pollMs)
                        continue
                    }

                    val fenRes = turnTracker.buildFen(
                        matrix = det.matrix,
                        orientation = config.orientation,
                        sideToPlay = config.sideToPlay
                    )
                    if (!fenRes.valid || fenRes.board == null || fenRes.fen == null) {
                        updateState { it.copy(statusText = "Skipped invalid frame: ${fenRes.reason}") }
                        delay(pollMs)
                        continue
                    }

                    if (!forced && fenRes.fen == lastAnalyzedFen) {
                        delay(pollMs)
                        continue
                    }
                    lastAnalyzedFen = fenRes.fen

                    if (fenRes.board.isGameOver()) {
                        withContext(Dispatchers.Main) {
                            moveOverlay.clear()
                            floatingOverlay?.updateMove("END", "—")
                        }
                        updateState {
                            it.copy(
                                fenText = fenRes.fen,
                                bestMoveText = "GAME OVER",
                                linesText = "Position is checkmate or stalemate.",
                                statusText = "Game over position detected."
                            )
                        }
                        delay(pollMs)
                        continue
                    }

                    val analysis = engine.analyse(
                        board = fenRes.board,
                        limitMode = config.limitMode,
                        timeLimitSec = config.timeLimitSec,
                        depthLimit = config.depthLimit,
                        multiPv = config.multiPv
                    )

                    val displayLines = analysis.lines.joinToString("\n") { it.formatDisplay() }
                    withContext(Dispatchers.Main) {
                        floatingOverlay?.updateMove(analysis.bestMoveSan, analysis.scoreText)
                        if (config.showOverlay && canDrawOverlays()) {
                            moveOverlay.showMove(analysis.fromSquare, analysis.toSquare, config.orientation)
                        } else {
                            moveOverlay.hide()
                        }
                    }
                    updateState {
                        it.copy(
                            fenText = fenRes.fen,
                            bestMoveText = "${analysis.bestMoveSan}  (${analysis.bestMoveUci})",
                            evalText = analysis.scoreText,
                            linesText = displayLines,
                            statusText = "Updated • Eval ${analysis.scoreText}",
                            lastAnalysis = analysis
                        )
                    }
                } catch (exc: StockfishUnavailableException) {
                    withContext(Dispatchers.Main) { moveOverlay.clear() }
                    updateState {
                        it.copy(
                            linesText = exc.message ?: "Stockfish unavailable.",
                            statusText = exc.message ?: "Stockfish unavailable."
                        )
                    }
                    delay(1000L)
                } catch (exc: Exception) {
                    updateState { it.copy(statusText = "Frame skipped: ${exc.message}") }
                    delay(pollMs)
                }
            }
        }
    }

    private fun ensureNotificationChannel() {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (nm.getNotificationChannel(CHANNEL_ID) == null) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                getString(R.string.notification_channel_name),
                NotificationManager.IMPORTANCE_LOW
            )
            nm.createNotificationChannel(channel)
        }
    }

    private fun buildNotification(): Notification {
        val openIntent = Intent(this, MainActivity::class.java)
        val openPending = PendingIntent.getActivity(
            this,
            0,
            openIntent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        val stopIntent = Intent(this, BoardCaptureService::class.java).apply { action = ACTION_STOP }
        val stopPending = PendingIntent.getService(
            this,
            1,
            stopIntent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_launcher_foreground)
            .setContentTitle(getString(R.string.notification_title))
            .setContentText(getString(R.string.notification_body))
            .setContentIntent(openPending)
            .addAction(0, "Stop", stopPending)
            .setOngoing(true)
            .build()
    }

    override fun onDestroy() {
        scanning = false
        scanJob?.cancel()
        selectorOverlay?.dismiss()
        floatingOverlay?.destroy()
        moveOverlay.destroy()
        capturer?.release()
        capturer = null
        engine.close()
        scope.cancel()
        activeInstance = null
        updateState {
            it.copy(
                captureRunning = false,
                scanning = false,
                statusText = "Capture service stopped."
            )
        }
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        const val ACTION_START = "com.chessmate.analyzer.START"
        const val ACTION_STOP = "com.chessmate.analyzer.STOP"
        const val ACTION_TOGGLE_SCAN = "com.chessmate.analyzer.TOGGLE_SCAN"
        const val ACTION_FORCE_RESCAN = "com.chessmate.analyzer.FORCE_RESCAN"
        const val ACTION_CAPTURE_TEMPLATES = "com.chessmate.analyzer.CAPTURE_TEMPLATES"
        const val ACTION_SELECT_REGION = "com.chessmate.analyzer.SELECT_REGION"
        const val ACTION_FLIP = "com.chessmate.analyzer.FLIP"
        const val ACTION_RELOAD_CONFIG = "com.chessmate.analyzer.RELOAD_CONFIG"

        const val EXTRA_RESULT_CODE = "result_code"
        const val EXTRA_RESULT_DATA = "result_data"

        private const val CHANNEL_ID = "chessmate_capture_channel"
        private const val NOTIFICATION_ID = 4041

        @Volatile
        var activeInstance: BoardCaptureService? = null
            private set

        private val _state = MutableStateFlow(AnalyzerUiState())
        val state: StateFlow<AnalyzerUiState> = _state.asStateFlow()

        private fun updateState(transform: (AnalyzerUiState) -> AnalyzerUiState) {
            _state.value = transform(_state.value)
        }

        fun sendAction(context: Context, action: String) {
            val intent = Intent(context, BoardCaptureService::class.java).apply { this.action = action }
            context.startService(intent)
        }
    }
}
