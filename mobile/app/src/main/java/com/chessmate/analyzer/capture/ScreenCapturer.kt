package com.chessmate.analyzer.capture

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.util.DisplayMetrics
import android.view.WindowManager
import com.chessmate.analyzer.config.BoardRegion
import com.chessmate.analyzer.vision.ImageBuffer
import com.chessmate.analyzer.vision.TemplateStorage

/**
 * Manages Android MediaProjection + VirtualDisplay + ImageReader to capture
 * the calibrated screen region cleanly (read-only).
 */
class ScreenCapturer(
    private val context: Context,
    private val projection: MediaProjection,
    private val onProjectionStopped: () -> Unit
) {
    private var virtualDisplay: VirtualDisplay? = null
    private var imageReader: ImageReader? = null
    private var handlerThread: HandlerThread? = null
    private var width = 0
    private var height = 0
    private var densityDpi = 0

    private val projectionCallback = object : MediaProjection.Callback() {
        override fun onStop() {
            release()
            onProjectionStopped()
        }
    }

    @SuppressLint("WrongConstant")
    fun start() {
        val wm = context.getSystemService(Context.WINDOW_SERVICE) as WindowManager
        val metrics = DisplayMetrics()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val bounds = wm.maximumWindowMetrics.bounds
            width = bounds.width()
            height = bounds.height()
            densityDpi = context.resources.configuration.densityDpi
        } else {
            @Suppress("DEPRECATION")
            wm.defaultDisplay.getRealMetrics(metrics)
            width = metrics.widthPixels
            height = metrics.heightPixels
            densityDpi = metrics.densityDpi
        }

        val thread = HandlerThread("ChessMateCapture").apply { start() }
        handlerThread = thread
        val handler = Handler(thread.looper)

        // Required on Android 14+ before createVirtualDisplay()
        projection.registerCallback(projectionCallback, handler)

        val reader = ImageReader.newInstance(width, height, PixelFormat.RGBA_8888, 2)
        imageReader = reader

        virtualDisplay = projection.createVirtualDisplay(
            "ChessMateReadOnly",
            width,
            height,
            densityDpi,
            DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
            reader.surface,
            null,
            handler
        )
    }

    fun screenSize(): Pair<Int, Int> = width to height

    /**
     * Grab the latest frame cropped to [region]. Returns null if no frame is available yet.
     */
    fun grabRegion(region: BoardRegion): ImageBuffer? {
        val reader = imageReader ?: return null
        val image = reader.acquireLatestImage() ?: return null
        try {
            val plane = image.planes[0]
            val buffer = plane.buffer
            val pixelStride = plane.pixelStride
            val rowStride = plane.rowStride
            val imgW = image.width
            val imgH = image.height
            val rowPadding = rowStride - pixelStride * imgW

            val fullWidth = imgW + rowPadding / pixelStride
            val fullBmp = Bitmap.createBitmap(fullWidth, imgH, Bitmap.Config.ARGB_8888)
            fullBmp.copyPixelsFromBuffer(buffer)

            val left = region.left.coerceIn(0, imgW - 1)
            val top = region.top.coerceIn(0, imgH - 1)
            val cropW = region.width.coerceAtMost(imgW - left)
            val cropH = region.height.coerceAtMost(imgH - top)
            if (cropW < 32 || cropH < 32) {
                fullBmp.recycle()
                return null
            }

            val cropped = Bitmap.createBitmap(fullBmp, left, top, cropW, cropH)
            fullBmp.recycle()
            val result = TemplateStorage.bitmapToBuffer(cropped)
            cropped.recycle()
            return result
        } finally {
            image.close()
        }
    }

    fun release() {
        try {
            virtualDisplay?.release()
        } catch (_: Exception) {
        }
        virtualDisplay = null

        try {
            imageReader?.close()
        } catch (_: Exception) {
        }
        imageReader = null

        try {
            projection.unregisterCallback(projectionCallback)
        } catch (_: Exception) {
        }

        try {
            handlerThread?.quitSafely()
        } catch (_: Exception) {
        }
        handlerThread = null
    }
}
