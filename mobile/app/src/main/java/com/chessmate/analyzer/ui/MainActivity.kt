package com.chessmate.analyzer.ui

import android.Manifest
import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.view.View
import android.widget.AdapterView
import android.widget.ArrayAdapter
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.lifecycle.lifecycleScope
import com.chessmate.analyzer.R
import com.chessmate.analyzer.config.AppConfig
import com.chessmate.analyzer.config.ConfigStore
import com.chessmate.analyzer.databinding.ActivityMainBinding
import com.chessmate.analyzer.engine.StockfishEngine
import com.chessmate.analyzer.service.AnalyzerUiState
import com.chessmate.analyzer.service.BoardCaptureService
import com.chessmate.analyzer.vision.TemplateStorage
import kotlinx.coroutines.launch

class MainActivity : AppCompatActivity() {
    private lateinit var binding: ActivityMainBinding
    private lateinit var configStore: ConfigStore
    private lateinit var engineProbe: StockfishEngine
    private var config: AppConfig = AppConfig()
    private var suppressSpinnerCallback = false

    private val projectionLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode == Activity.RESULT_OK && result.data != null) {
            val svcIntent = Intent(this, BoardCaptureService::class.java).apply {
                action = BoardCaptureService.ACTION_START
                putExtra(BoardCaptureService.EXTRA_RESULT_CODE, result.resultCode)
                putExtra(BoardCaptureService.EXTRA_RESULT_DATA, result.data)
            }
            ContextCompat.startForegroundService(this, svcIntent)
        } else {
            Toast.makeText(this, "Screen capture permission denied.", Toast.LENGTH_SHORT).show()
        }
    }

    private val notifPermLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) {
        requestMediaProjection()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityMainBinding.inflate(layoutInflater)
        setContentView(binding.root)

        configStore = ConfigStore(this)
        engineProbe = StockfishEngine(this)
        config = configStore.load()

        setupTurnSpinner()
        bindControls()
        populateSettingsFields()
        observeServiceState()
    }

    override fun onResume() {
        super.onResume()
        refreshStaticStatuses()
    }

    private fun setupTurnSpinner() {
        val options = listOf("auto", "w", "b")
        val adapter = ArrayAdapter(this, android.R.layout.simple_spinner_item, options).apply {
            setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item)
        }
        binding.spinnerTurn.adapter = adapter
        binding.spinnerTurn.onItemSelectedListener = object : AdapterView.OnItemSelectedListener {
            override fun onItemSelected(parent: AdapterView<*>?, view: View?, pos: Int, id: Long) {
                if (suppressSpinnerCallback) return
                saveAndApplySettings()
            }

            override fun onNothingSelected(parent: AdapterView<*>?) {}
        }
    }

    private fun bindControls() {
        binding.btnGrantOverlay.setOnClickListener {
            if (!Settings.canDrawOverlays(this)) {
                val intent = Intent(
                    Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                    Uri.parse("package:$packageName")
                )
                startActivity(intent)
            } else {
                Toast.makeText(this, "Overlay permission already granted.", Toast.LENGTH_SHORT).show()
            }
        }

        binding.btnStartCapture.setOnClickListener {
            if (BoardCaptureService.state.value.captureRunning) {
                BoardCaptureService.sendAction(this, BoardCaptureService.ACTION_STOP)
            } else {
                if (!Settings.canDrawOverlays(this)) {
                    Toast.makeText(this, "Grant Overlay permission first for the floating arrow & box.", Toast.LENGTH_LONG).show()
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                    ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                    != PackageManager.PERMISSION_GRANTED
                ) {
                    notifPermLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                } else {
                    requestMediaProjection()
                }
            }
        }

        binding.btnSelectRegion.setOnClickListener {
            if (!BoardCaptureService.state.value.captureRunning) {
                Toast.makeText(this, "Start Capture first, then switch to your chessboard.", Toast.LENGTH_SHORT).show()
                return@setOnClickListener
            }
            BoardCaptureService.sendAction(this, BoardCaptureService.ACTION_SELECT_REGION)
            moveTaskToBack(true)
        }

        binding.btnCaptureTemplates.setOnClickListener {
            if (!BoardCaptureService.state.value.captureRunning) {
                Toast.makeText(this, "Start Capture first.", Toast.LENGTH_SHORT).show()
                return@setOnClickListener
            }
            BoardCaptureService.sendAction(this, BoardCaptureService.ACTION_CAPTURE_TEMPLATES)
            moveTaskToBack(true)
        }

        binding.btnToggleScan.setOnClickListener {
            if (!BoardCaptureService.state.value.captureRunning) {
                Toast.makeText(this, "Start Capture first.", Toast.LENGTH_SHORT).show()
                return@setOnClickListener
            }
            BoardCaptureService.sendAction(this, BoardCaptureService.ACTION_TOGGLE_SCAN)
        }

        binding.btnRescan.setOnClickListener {
            BoardCaptureService.sendAction(this, BoardCaptureService.ACTION_FORCE_RESCAN)
        }

        binding.btnFlipBoard.setOnClickListener {
            if (BoardCaptureService.state.value.captureRunning) {
                BoardCaptureService.sendAction(this, BoardCaptureService.ACTION_FLIP)
            } else {
                val next = if (config.orientation == "white") "black" else "white"
                config = config.copy(orientation = next).normalized()
                configStore.save(config)
                binding.tvOrientation.text = config.orientation
            }
        }

        binding.switchOverlay.setOnCheckedChangeListener { _, _ -> saveAndApplySettings() }
        binding.switchFloatingPill.setOnCheckedChangeListener { _, _ -> saveAndApplySettings() }
        binding.rgLimitMode.setOnCheckedChangeListener { _, _ -> saveAndApplySettings() }
        binding.btnSaveSettings.setOnClickListener { saveAndApplySettings() }

        binding.btnCopyFen.setOnClickListener {
            val fen = binding.tvFen.text.toString()
            if (fen.isNotBlank()) {
                val cb = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                cb.setPrimaryClip(ClipData.newPlainText("ChessMate FEN", fen))
                Toast.makeText(this, "FEN copied to clipboard.", Toast.LENGTH_SHORT).show()
            }
        }
    }

    private fun requestMediaProjection() {
        val mpm = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        projectionLauncher.launch(mpm.createScreenCaptureIntent())
    }

    private fun populateSettingsFields() {
        binding.tvRegion.text = config.boardRegion.formatLabel()
        binding.tvOrientation.text = config.orientation
        binding.etTimeLimit.setText(config.timeLimitSec.toString())
        binding.etDepthLimit.setText(config.depthLimit.toString())
        if (config.limitMode == "depth") {
            binding.rbDepth.isChecked = true
        } else {
            binding.rbTime.isChecked = true
        }
        binding.switchOverlay.isChecked = config.showOverlay
        binding.switchFloatingPill.isChecked = config.showFloatingPill

        suppressSpinnerCallback = true
        val idx = when (config.sideToPlay) {
            "w" -> 1
            "b" -> 2
            else -> 0
        }
        binding.spinnerTurn.setSelection(idx)
        suppressSpinnerCallback = false
    }

    private fun saveAndApplySettings() {
        val timeVal = binding.etTimeLimit.text.toString().toDoubleOrNull() ?: config.timeLimitSec
        val depthVal = binding.etDepthLimit.text.toString().toIntOrNull() ?: config.depthLimit
        val limitMode = if (binding.rbDepth.isChecked) "depth" else "time"
        val turn = binding.spinnerTurn.selectedItem?.toString() ?: "auto"

        config = config.copy(
            limitMode = limitMode,
            timeLimitSec = timeVal,
            depthLimit = depthVal,
            sideToPlay = turn,
            showOverlay = binding.switchOverlay.isChecked,
            showFloatingPill = binding.switchFloatingPill.isChecked
        ).normalized()
        configStore.save(config)
        if (BoardCaptureService.activeInstance != null) {
            BoardCaptureService.sendAction(this, BoardCaptureService.ACTION_RELOAD_CONFIG)
        }
        binding.tvStatus.text = "Settings saved."
    }

    private fun refreshStaticStatuses() {
        val hasOverlay = Settings.canDrawOverlays(this)
        val running = BoardCaptureService.state.value.captureRunning
        binding.tvPermissionStatus.text =
            "Overlay: ${if (hasOverlay) "Granted" else "Missing"}  •  Capture: ${if (running) "Active" else "Stopped"}"
        binding.btnGrantOverlay.text = if (hasOverlay) "Overlay OK" else "Grant Overlay"
        binding.tvEngineStatus.text = engineProbe.engineStatusText()

        val tplCount = TemplateStorage.loadTemplates(this).keys
            .count { it.endsWith("_light.png") || it.endsWith("_dark.png") }
        if (tplCount > 0 && BoardCaptureService.state.value.templatesLoadedCount == 0) {
            binding.tvTemplatesStatus.text = "Templates: Saved in app storage (load on Start Capture)"
        }
    }

    private fun observeServiceState() {
        lifecycleScope.launch {
            BoardCaptureService.state.collect { st -> renderState(st) }
        }
    }

    private fun renderState(st: AnalyzerUiState) {
        val hasOverlay = Settings.canDrawOverlays(this)
        binding.tvPermissionStatus.text =
            "Overlay: ${if (hasOverlay) "Granted" else "Missing"}  •  Capture: ${if (st.captureRunning) "Active" else "Stopped"}"
        binding.btnStartCapture.text = if (st.captureRunning) "Stop Capture" else "Start Capture"
        binding.btnStartCapture.backgroundTintList = ContextCompat.getColorStateList(
            this,
            if (st.captureRunning) R.color.accent_red else R.color.accent_amber
        )
        binding.btnToggleScan.text = if (st.scanning) "Pause Live Scan" else "Start Live Scan"

        if (st.captureRunning) {
            config = st.config
            binding.tvRegion.text = st.config.boardRegion.formatLabel()
            binding.tvOrientation.text = st.config.orientation
        }

        binding.tvTemplatesStatus.text = when {
            st.templatesLoadedCount >= 12 -> "Templates: Ready (${st.templatesLoadedCount}/12 pieces loaded)"
            st.templatesLoadedCount > 0 -> "Templates: Incomplete (${st.templatesLoadedCount}/12 loaded)"
            else -> "Templates: None captured yet. Open starting position & tap Capture Templates."
        }

        binding.tvBestMove.text = st.bestMoveText
        binding.tvEval.text = st.evalText
        binding.tvLines.text = st.linesText
        binding.tvFen.text = st.fenText
        binding.tvStatus.text = st.statusText
    }
}
