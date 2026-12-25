package com.chessmate.analyzer.overlay

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PixelFormat
import android.graphics.RectF
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import com.chessmate.analyzer.chess.squareToVisualRc
import com.chessmate.analyzer.config.BoardRegion
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin

/**
 * Click-through always-on-top overlay highlighting the suggested move squares and arrow.
 * Port of Python `overlay.MoveOverlay` using identical amber/emerald/gold styling.
 */
class MoveOverlayController(private val context: Context) {
    private val windowManager = context.getSystemService(Context.WINDOW_SERVICE) as WindowManager
    private var overlayView: ArrowView? = null
    private var params: WindowManager.LayoutParams? = null
    private var region: BoardRegion = BoardRegion()

    fun setRegion(newRegion: BoardRegion) {
        region = newRegion.normalized()
        val view = overlayView ?: return
        val lp = params ?: return
        if (region.isValid()) {
            lp.x = region.left
            lp.y = region.top
            lp.width = region.width
            lp.height = region.height
            try {
                windowManager.updateViewLayout(view, lp)
            } catch (_: Exception) {
            }
        }
    }

    @SuppressLint("RtlHardcoded")
    private fun ensureAttached(): ArrowView? {
        if (!region.isValid()) return null
        overlayView?.let { return it }

        val view = ArrowView(context)
        val lp = WindowManager.LayoutParams(
            region.width,
            region.height,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
                WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.LEFT
            x = region.left
            y = region.top
        }

        return try {
            windowManager.addView(view, lp)
            overlayView = view
            params = lp
            view
        } catch (_: Exception) {
            null
        }
    }

    fun showMove(fromSquare: Int, toSquare: Int, orientation: String) {
        val view = ensureAttached() ?: return
        setRegion(region)
        view.setMove(fromSquare, toSquare, orientation)
        view.visibility = View.VISIBLE
    }

    fun clear() {
        overlayView?.clearMove()
    }

    fun hide() {
        overlayView?.visibility = View.GONE
    }

    fun destroy() {
        val view = overlayView ?: return
        try {
            windowManager.removeView(view)
        } catch (_: Exception) {
        }
        overlayView = null
        params = null
    }

    private class ArrowView(context: Context) : View(context) {
        private var fromSq: Int? = null
        private var toSq: Int? = null
        private var orientation: String = "white"

        private val fromPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#F59E0B")
            style = Paint.Style.STROKE
            strokeWidth = 7f
        }
        private val toPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#22C55E")
            style = Paint.Style.STROKE
            strokeWidth = 7f
        }
        private val arrowPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#E6FBBF24")
            style = Paint.Style.STROKE
            strokeCap = Paint.Cap.ROUND
        }
        private val headPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#FBBF24")
            style = Paint.Style.FILL
        }
        private val headPath = Path()
        private val rect = RectF()

        fun setMove(from: Int, to: Int, orient: String) {
            fromSq = from
            toSq = to
            orientation = orient
            invalidate()
        }

        fun clearMove() {
            fromSq = null
            toSq = null
            invalidate()
        }

        override fun onDraw(canvas: Canvas) {
            super.onDraw(canvas)
            val from = fromSq ?: return
            val to = toSq ?: return
            if (width < 32 || height < 32) return

            val sqW = width / 8f
            val sqH = height / 8f
            val (fr, fc) = squareToVisualRc(from, orientation)
            val (tr, tc) = squareToVisualRc(to, orientation)

            // From-square amber highlight
            rect.set(fc * sqW + 3f, fr * sqH + 3f, (fc + 1) * sqW - 3f, (fr + 1) * sqH - 3f)
            canvas.drawRect(rect, fromPaint)

            // To-square emerald highlight
            rect.set(tc * sqW + 3f, tr * sqH + 3f, (tc + 1) * sqW - 3f, (tr + 1) * sqH - 3f)
            canvas.drawRect(rect, toPaint)

            // Directional arrow between square centers
            val x1 = (fc + 0.5f) * sqW
            val y1 = (fr + 0.5f) * sqH
            val x2 = (tc + 0.5f) * sqW
            val y2 = (tr + 0.5f) * sqH

            val lineW = max(6f, min(sqW, sqH) * 0.14f)
            val headLen = lineW * 2.5f
            val headWidth = lineW * 2.0f
            val angle = atan2((y2 - y1).toDouble(), (x2 - x1).toDouble())

            val shaftEndX = (x2 - cos(angle) * (headLen * 0.65f)).toFloat()
            val shaftEndY = (y2 - sin(angle) * (headLen * 0.65f)).toFloat()
            arrowPaint.strokeWidth = lineW
            canvas.drawLine(x1, y1, shaftEndX, shaftEndY, arrowPaint)

            val perpX = (-sin(angle) * headWidth * 0.5f).toFloat()
            val perpY = (cos(angle) * headWidth * 0.5f).toFloat()
            val baseX = (x2 - cos(angle) * headLen).toFloat()
            val baseY = (y2 - sin(angle) * headLen).toFloat()

            headPath.reset()
            headPath.moveTo(x2, y2)
            headPath.lineTo(baseX + perpX, baseY + perpY)
            headPath.lineTo(baseX - perpX, baseY - perpY)
            headPath.close()
            canvas.drawPath(headPath, headPaint)
        }
    }
}
