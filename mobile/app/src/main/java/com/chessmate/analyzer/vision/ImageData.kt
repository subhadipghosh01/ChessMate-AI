package com.chessmate.analyzer.vision

import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Lightweight platform-independent ARGB image buffer for fast pure-Kotlin CV operations
 * and headless JVM unit testing.
 */
class ImageBuffer(
    val width: Int,
    val height: Int,
    val pixels: IntArray
) {
    init {
        require(width > 0 && height > 0) { "Image dimensions must be positive ($width x $height)." }
        require(pixels.size >= width * height) { "Pixel buffer too small for $width x $height." }
    }

    fun crop(x0: Int, y0: Int, x1: Int, y1: Int): ImageBuffer {
        val sx = x0.coerceIn(0, width - 1)
        val sy = y0.coerceIn(0, height - 1)
        val ex = x1.coerceIn(sx + 1, width)
        val ey = y1.coerceIn(sy + 1, height)
        val cw = ex - sx
        val ch = ey - sy
        val out = IntArray(cw * ch)
        for (y in 0 until ch) {
            System.arraycopy(pixels, (sy + y) * width + sx, out, y * cw, cw)
        }
        return ImageBuffer(cw, ch, out)
    }

    /** Area-average resize when downsampling, bilinear when upsampling. */
    fun resize(dstW: Int, dstH: Int): ImageBuffer {
        if (width == dstW && height == dstH) {
            return ImageBuffer(width, height, pixels.copyOf())
        }
        val out = IntArray(dstW * dstH)
        if (dstW <= width && dstH <= height) {
            // Box area averaging (matches cv2.INTER_AREA spirit)
            for (dy in 0 until dstH) {
                val y0 = (dy.toLong() * height / dstH).toInt()
                val y1 = max(y0 + 1, ((dy + 1).toLong() * height / dstH).toInt().coerceAtMost(height))
                for (dx in 0 until dstW) {
                    val x0 = (dx.toLong() * width / dstW).toInt()
                    val x1 = max(x0 + 1, ((dx + 1).toLong() * width / dstW).toInt().coerceAtMost(width))
                    var rSum = 0
                    var gSum = 0
                    var bSum = 0
                    var count = 0
                    for (y in y0 until y1) {
                        val rowOff = y * width
                        for (x in x0 until x1) {
                            val px = pixels[rowOff + x]
                            rSum += (px ushr 16) and 0xFF
                            gSum += (px ushr 8) and 0xFF
                            bSum += px and 0xFF
                            count++
                        }
                    }
                    val r = rSum / count
                    val g = gSum / count
                    val b = bSum / count
                    out[dy * dstW + dx] = (0xFF shl 24) or (r shl 16) or (g shl 8) or b
                }
            }
        } else {
            // Bilinear upsampling
            val xRatio = (width - 1).toFloat() / max(1, dstW - 1)
            val yRatio = (height - 1).toFloat() / max(1, dstH - 1)
            for (dy in 0 until dstH) {
                val fy = dy * yRatio
                val y0 = fy.toInt().coerceIn(0, height - 1)
                val y1 = min(y0 + 1, height - 1)
                val wy = fy - y0
                for (dx in 0 until dstW) {
                    val fx = dx * xRatio
                    val x0 = fx.toInt().coerceIn(0, width - 1)
                    val x1 = min(x0 + 1, width - 1)
                    val wx = fx - x0

                    val p00 = pixels[y0 * width + x0]
                    val p10 = pixels[y0 * width + x1]
                    val p01 = pixels[y1 * width + x0]
                    val p11 = pixels[y1 * width + x1]

                    val r = bilerp((p00 ushr 16) and 0xFF, (p10 ushr 16) and 0xFF, (p01 ushr 16) and 0xFF, (p11 ushr 16) and 0xFF, wx, wy)
                    val g = bilerp((p00 ushr 8) and 0xFF, (p10 ushr 8) and 0xFF, (p01 ushr 8) and 0xFF, (p11 ushr 8) and 0xFF, wx, wy)
                    val b = bilerp(p00 and 0xFF, p10 and 0xFF, p01 and 0xFF, p11 and 0xFF, wx, wy)
                    out[dy * dstW + dx] = (0xFF shl 24) or (r shl 16) or (g shl 8) or b
                }
            }
        }
        return ImageBuffer(dstW, dstH, out)
    }

    fun toGrayBytes(): IntArray {
        val out = IntArray(width * height)
        for (i in out.indices) {
            val px = pixels[i]
            val r = (px ushr 16) and 0xFF
            val g = (px ushr 8) and 0xFF
            val b = px and 0xFF
            out[i] = (0.299 * r + 0.587 * g + 0.114 * b).roundToInt().coerceIn(0, 255)
        }
        return out
    }

    fun padReplicate(pad: Int): ImageBuffer {
        if (pad <= 0) return this
        val nw = width + 2 * pad
        val nh = height + 2 * pad
        val out = IntArray(nw * nh)
        for (y in 0 until nh) {
            val sy = (y - pad).coerceIn(0, height - 1)
            val srcOff = sy * width
            val dstOff = y * nw
            for (x in 0 until nw) {
                val sx = (x - pad).coerceIn(0, width - 1)
                out[dstOff + x] = pixels[srcOff + sx]
            }
        }
        return ImageBuffer(nw, nh, out)
    }

    companion object {
        private fun bilerp(c00: Int, c10: Int, c01: Int, c11: Int, wx: Float, wy: Float): Int {
            val top = c00 * (1f - wx) + c10 * wx
            val bot = c01 * (1f - wx) + c11 * wx
            return (top * (1f - wy) + bot * wy).roundToInt().coerceIn(0, 255)
        }
    }
}

/**
 * Port of Python `capture.BoardCapturer` frame-difference filter.
 * Uses the peak mean absolute difference across an 8x8 cell grid so single-pawn moves
 * (only 2/64 squares changed) reliably trigger updates while global jitter is ignored.
 */
class FrameDiff(
    var diffThreshold: Double = 2.5,
    private val thumbSize: Int = 128
) {
    private var prevThumb: IntArray? = null

    private fun makeThumb(frame: ImageBuffer): IntArray {
        return frame.resize(thumbSize, thumbSize).toGrayBytes()
    }

    private fun computeDiff(thumb: IntArray): Double {
        val prev = prevThumb ?: return Double.POSITIVE_INFINITY
        val cell = thumbSize / 8
        var maxCellMean = 0.0
        for (cr in 0..7) {
            for (cc in 0..7) {
                var sum = 0L
                val y0 = cr * cell
                val x0 = cc * cell
                for (dy in 0 until cell) {
                    val rowOff = (y0 + dy) * thumbSize + x0
                    for (dx in 0 until cell) {
                        sum += abs(thumb[rowOff + dx] - prev[rowOff + dx])
                    }
                }
                val mean = sum.toDouble() / (cell * cell)
                if (mean > maxCellMean) maxCellMean = mean
            }
        }
        return maxCellMean
    }

    fun frameDiff(frame: ImageBuffer): Double = computeDiff(makeThumb(frame))

    fun hasChanged(frame: ImageBuffer, commit: Boolean = true): Boolean {
        val thumb = makeThumb(frame)
        if (prevThumb == null) {
            if (commit) prevThumb = thumb
            return true
        }
        val changed = computeDiff(thumb) >= diffThreshold
        if (changed && commit) {
            prevThumb = thumb
        }
        return changed
    }

    fun reset() {
        prevThumb = null
    }
}

object BoardSlicer {
    const val TEMPLATE_SIZE = 48
    const val INNER_MARGIN_RATIO = 0.06

    fun sliceBoardSquares(
        board: ImageBuffer,
        marginRatio: Double = INNER_MARGIN_RATIO,
        outputSize: Int = TEMPLATE_SIZE
    ): List<List<ImageBuffer>> {
        require(board.width >= 32 && board.height >= 32) {
            "Board image too small (${board.width}x${board.height}); expected at least 32x32."
        }
        val result = ArrayList<List<ImageBuffer>>(8)
        for (row in 0..7) {
            val y0 = (row * board.height / 8.0).roundToInt()
            val y1 = ((row + 1) * board.height / 8.0).roundToInt()
            val sh = max(1, y1 - y0)
            val my = (sh * marginRatio).roundToInt()
            val rowList = ArrayList<ImageBuffer>(8)
            for (col in 0..7) {
                val x0 = (col * board.width / 8.0).roundToInt()
                val x1 = ((col + 1) * board.width / 8.0).roundToInt()
                val sw = max(1, x1 - x0)
                val mx = (sw * marginRatio).roundToInt()

                val cy0 = min(y1 - 1, y0 + my)
                val cy1 = max(cy0 + 1, y1 - my)
                val cx0 = min(x1 - 1, x0 + mx)
                val cx1 = max(cx0 + 1, x1 - mx)
                rowList.add(board.crop(cx0, cy0, cx1, cy1).resize(outputSize, outputSize))
            }
            result.add(rowList)
        }
        return result
    }
}
