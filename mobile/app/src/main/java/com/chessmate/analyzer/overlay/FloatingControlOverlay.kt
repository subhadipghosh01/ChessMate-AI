package com.chessmate.analyzer.overlay

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.widget.LinearLayout
import android.widget.TextView
import kotlin.math.abs

/**
 * Compact draggable floating control pill so the user can calibrate, capture templates,
 * toggle live scan, flip orientation, or reopen ChessMate right over a chessboard app.
 */
class FloatingControlOverlay(
    private val context: Context,
    private val onSelectRegion: () -> Unit,
    private val onCaptureTemplates: () -> Unit,
    private val onToggleScan: () -> Unit,
    private val onFlip: () -> Unit,
    private val onOpenApp: () -> Unit
) {
    private val windowManager = context.getSystemService(Context.WINDOW_SERVICE) as WindowManager
    private var rootView: LinearLayout? = null
    private var params: WindowManager.LayoutParams? = null
    private var tvMove: TextView? = null
    private var btnScan: TextView? = null

    @SuppressLint("ClickableViewAccessibility", "RtlHardcoded")
    fun show() {
        if (rootView != null) {
            rootView?.visibility = View.VISIBLE
            return
        }

        val bg = GradientDrawable().apply {
            setColor(Color.parseColor("#E61C222E"))
            cornerRadius = 36f
            setStroke(2, Color.parseColor("#FBBF24"))
        }

        val pill = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            background = bg
            setPadding(22, 12, 22, 12)
        }

        val moveLabel = TextView(context).apply {
            text = "—  0.00"
            setTextColor(Color.parseColor("#22C55E"))
            textSize = 13f
            isSingleLine = true
            setPadding(4, 0, 14, 0)
        }
        tvMove = moveLabel

        val btnRegion = chip("Box", "#FBBF24") { onSelectRegion() }
        val btnTpl = chip("Tpl", "#FBBF24") { onCaptureTemplates() }
        val scanChip = chip("Scan", "#22C55E") { onToggleScan() }
        btnScan = scanChip
        val btnFlip = chip("Flip", "#E2E8F0") { onFlip() }
        val btnApp = chip("UI", "#94A3B8") { onOpenApp() }

        pill.addView(moveLabel)
        pill.addView(btnRegion)
        pill.addView(btnTpl)
        pill.addView(scanChip)
        pill.addView(btnFlip)
        pill.addView(btnApp)

        val lp = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.LEFT
            x = 24
            y = 140
        }

        var downX = 0f
        var downY = 0f
        var startLpX = 0
        var startLpY = 0
        var dragging = false

        pill.setOnTouchListener { _, event ->
            when (event.action) {
                MotionEvent.ACTION_DOWN -> {
                    downX = event.rawX
                    downY = event.rawY
                    startLpX = lp.x
                    startLpY = lp.y
                    dragging = false
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    val dx = event.rawX - downX
                    val dy = event.rawY - downY
                    if (abs(dx) > 8 || abs(dy) > 8) {
                        dragging = true
                        lp.x = (startLpX + dx).toInt()
                        lp.y = (startLpY + dy).toInt()
                        try {
                            windowManager.updateViewLayout(pill, lp)
                        } catch (_: Exception) {
                        }
                    }
                    true
                }
                MotionEvent.ACTION_UP -> dragging
                else -> false
            }
        }

        try {
            windowManager.addView(pill, lp)
            rootView = pill
            params = lp
        } catch (_: Exception) {
        }
    }

    private fun chip(label: String, hexColor: String, onClick: () -> Unit): TextView {
        val bg = GradientDrawable().apply {
            setColor(Color.parseColor("#2B3547"))
            cornerRadius = 20f
        }
        return TextView(context).apply {
            text = label
            setTextColor(Color.parseColor(hexColor))
            textSize = 11f
            background = bg
            setPadding(18, 10, 18, 10)
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply {
                marginStart = 8
            }
            setOnClickListener { onClick() }
        }
    }

    fun updateMove(bestMoveSan: String, evalText: String) {
        tvMove?.text = "$bestMoveSan  $evalText"
    }

    fun updateScanning(scanning: Boolean) {
        btnScan?.apply {
            text = if (scanning) "Pause" else "Scan"
            setTextColor(Color.parseColor(if (scanning) "#FDE047" else "#22C55E"))
        }
    }

    fun hide() {
        rootView?.visibility = View.GONE
    }

    fun destroy() {
        val view = rootView ?: return
        try {
            windowManager.removeView(view)
        } catch (_: Exception) {
        }
        rootView = null
        params = null
        tvMove = null
        btnScan = null
    }
}
