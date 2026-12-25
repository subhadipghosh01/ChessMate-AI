package com.chessmate.analyzer.overlay

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.RectF
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import com.chessmate.analyzer.config.BoardRegion
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

/**
 * Fullscreen translucent drag-to-select board calibration overlay.
 * Shows an 8x8 alignment grid inside the selected box so the user can align borders accurately.
 */
class RegionSelectorOverlay(
    private val context: Context,
    private val initialRegion: BoardRegion,
    private val onConfirmed: (BoardRegion) -> Unit,
    private val onCancelled: () -> Unit
) {
    private val windowManager = context.getSystemService(Context.WINDOW_SERVICE) as WindowManager
    private var rootView: View? = null

    @SuppressLint("ClickableViewAccessibility", "RtlHardcoded")
    fun show() {
        if (rootView != null) return

        val container = FrameLayout(context)
        val selectionView = SelectionCanvasView(context, initialRegion)
        container.addView(
            selectionView,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
        )

        val banner = TextView(context).apply {
            text = "Drag tightly around the 8×8 chessboard"
            setTextColor(Color.parseColor("#F8FAFC"))
            textSize = 15f
            setBackgroundColor(Color.parseColor("#CC141820"))
            setPadding(32, 20, 32, 20)
            gravity = Gravity.CENTER
        }
        val bannerLp = FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.WRAP_CONTENT,
            FrameLayout.LayoutParams.WRAP_CONTENT,
            Gravity.TOP or Gravity.CENTER_HORIZONTAL
        ).apply { topMargin = 80 }
        container.addView(banner, bannerLp)

        val bar = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            setBackgroundColor(Color.parseColor("#DD141820"))
            setPadding(24, 16, 24, 16)
        }
        val btnCancel = Button(context).apply {
            text = "Cancel"
            setTextColor(Color.parseColor("#F1F5F9"))
            setBackgroundColor(Color.parseColor("#334155"))
            setOnClickListener {
                dismiss()
                onCancelled()
            }
        }
        val btnConfirm = Button(context).apply {
            text = "Save Region"
            setTextColor(Color.parseColor("#141820"))
            setBackgroundColor(Color.parseColor("#FBBF24"))
            setOnClickListener {
                val r = selectionView.currentRegion()
                if (r.isValid()) {
                    dismiss()
                    onConfirmed(r)
                } else {
                    banner.text = "Box too small — drag at least 64×64 px around the board"
                }
            }
        }
        bar.addView(btnCancel, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply {
            marginEnd = 16
        })
        bar.addView(btnConfirm, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))

        val barLp = FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT,
            FrameLayout.LayoutParams.WRAP_CONTENT,
            Gravity.BOTTOM
        )
        container.addView(bar, barLp)

        val lp = WindowManager.LayoutParams(
            WindowManager.LayoutParams.MATCH_PARENT,
            WindowManager.LayoutParams.MATCH_PARENT,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
                WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.LEFT
        }

        try {
            windowManager.addView(container, lp)
            rootView = container
        } catch (_: Exception) {
            onCancelled()
        }
    }

    fun dismiss() {
        val view = rootView ?: return
        try {
            windowManager.removeView(view)
        } catch (_: Exception) {
        }
        rootView = null
    }

    private class SelectionCanvasView(
        context: Context,
        initial: BoardRegion
    ) : View(context) {
        private var startX = 0f
        private var startY = 0f
        private var curRect: RectF? = if (initial.isValid()) {
            RectF(
                initial.left.toFloat(),
                initial.top.toFloat(),
                (initial.left + initial.width).toFloat(),
                (initial.top + initial.height).toFloat()
            )
        } else {
            null
        }

        private val dimPaint = Paint().apply { color = Color.parseColor("#660B0F17") }
        private val borderPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#F59E0B")
            style = Paint.Style.STROKE
            strokeWidth = 5f
        }
        private val gridPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#88FDE047")
            style = Paint.Style.STROKE
            strokeWidth = 1.5f
        }
        private val clearPaint = Paint().apply {
            color = Color.parseColor("#22FBBF24")
            style = Paint.Style.FILL
        }
        private val textPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#FDE047")
            textSize = 36f
            isFakeBoldText = true
            textAlign = Paint.Align.CENTER
        }

        fun currentRegion(): BoardRegion {
            val r = curRect ?: return BoardRegion()
            val loc = IntArray(2)
            getLocationOnScreen(loc)
            return BoardRegion(
                left = (r.left + loc[0]).toInt(),
                top = (r.top + loc[1]).toInt(),
                width = r.width().toInt(),
                height = r.height().toInt()
            )
        }

        @SuppressLint("ClickableViewAccessibility")
        override fun onTouchEvent(event: MotionEvent): Boolean {
            when (event.action) {
                MotionEvent.ACTION_DOWN -> {
                    startX = event.x
                    startY = event.y
                    curRect = RectF(startX, startY, startX, startY)
                    invalidate()
                    return true
                }
                MotionEvent.ACTION_MOVE, MotionEvent.ACTION_UP -> {
                    val left = min(startX, event.x)
                    val top = min(startY, event.y)
                    val right = max(startX, event.x)
                    val bottom = max(startY, event.y)
                    // Keep selection crisp with raw drag bounds
                    curRect = RectF(left, top, right, bottom)
                    if (abs(right - left) < 4f && abs(bottom - top) < 4f) {
                        curRect = null
                    }
                    invalidate()
                    return true
                }
            }
            return super.onTouchEvent(event)
        }

        override fun onDraw(canvas: Canvas) {
            super.onDraw(canvas)
            canvas.drawRect(0f, 0f, width.toFloat(), height.toFloat(), dimPaint)
            val r = curRect ?: return
            canvas.drawRect(r, clearPaint)
            val sqW = r.width() / 8f
            val sqH = r.height() / 8f
            for (i in 1..7) {
                canvas.drawLine(r.left + i * sqW, r.top, r.left + i * sqW, r.bottom, gridPaint)
                canvas.drawLine(r.left, r.top + i * sqH, r.right, r.top + i * sqH, gridPaint)
            }
            canvas.drawRect(r, borderPaint)
            val label = "${r.width().toInt()} × ${r.height().toInt()} px"
            canvas.drawText(label, r.centerX(), max(48f, r.top - 18f), textPaint)
        }
    }
}
