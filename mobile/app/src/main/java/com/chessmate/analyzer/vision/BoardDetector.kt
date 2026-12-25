package com.chessmate.analyzer.vision

import kotlin.math.abs
import kotlin.math.max
import kotlin.math.sqrt

data class DetectionResult(
    val matrix: List<List<Char?>>,
    val confidences: List<List<Double>>,
    val minConfidence: Double,
    val lowConfidenceSquares: List<Pair<Int, Int>>
) {
    val isConfident: Boolean
        get() = lowConfidenceSquares.isEmpty()
}

private class PrecomputedTemplate(
    val size: Int,
    val rawPixels: IntArray,
    val grayZm: DoubleArray,
    val grayNorm: Double,
    val rZm: DoubleArray,
    val gZm: DoubleArray,
    val bZm: DoubleArray,
    val rgbNorm: Double
) {
    companion object {
        fun from(img: ImageBuffer): PrecomputedTemplate {
            val n = img.width * img.height
            val gray = DoubleArray(n)
            val r = DoubleArray(n)
            val g = DoubleArray(n)
            val b = DoubleArray(n)
            var gSum = 0.0
            var rSum = 0.0
            var grSum = 0.0
            var bSum = 0.0
            for (i in 0 until n) {
                val px = img.pixels[i]
                val rv = ((px ushr 16) and 0xFF).toDouble()
                val gv = ((px ushr 8) and 0xFF).toDouble()
                val bv = (px and 0xFF).toDouble()
                val lv = 0.299 * rv + 0.587 * gv + 0.114 * bv
                r[i] = rv
                g[i] = gv
                b[i] = bv
                gray[i] = lv
                rSum += rv
                grSum += gv
                bSum += bv
                gSum += lv
            }
            val gMean = gSum / n
            val rMean = rSum / n
            val grMean = grSum / n
            val bMean = bSum / n
            var gSq = 0.0
            var rgbSq = 0.0
            for (i in 0 until n) {
                gray[i] -= gMean
                r[i] -= rMean
                g[i] -= grMean
                b[i] -= bMean
                gSq += gray[i] * gray[i]
                rgbSq += r[i] * r[i] + g[i] * g[i] + b[i] * b[i]
            }
            return PrecomputedTemplate(
                size = img.width,
                rawPixels = img.pixels.copyOf(),
                grayZm = gray,
                grayNorm = sqrt(gSq),
                rZm = r,
                gZm = g,
                bZm = b,
                rgbNorm = sqrt(rgbSq)
            )
        }
    }
}

/**
 * Pure-Kotlin port of Python `calibrator.py` template slicing + `detector.py` classifier.
 * Uses fast empty-square absdiff screening followed by color-aware Normalized Cross-Correlation
 * (TM_CCOEFF_NORMED: 45% grayscale + 55% RGB) with small shift padding tolerance.
 */
class BoardDetector(
    var matchThreshold: Double = 0.72,
    private val emptyDiffThreshold: Double = 12.0,
    private val padPx: Int = 2,
    private val templateSize: Int = BoardSlicer.TEMPLATE_SIZE
) {
    private val pieceTemplates = LinkedHashMap<Char, MutableList<PrecomputedTemplate>>()
    private val emptyTemplates = mutableListOf<ImageBuffer>()

    val loaded: Boolean
        get() = pieceTemplates.size >= 12

    fun loadedPieceCount(): Int = pieceTemplates.size

    fun missingTemplates(): List<Char> = SYMBOL_TO_FILENAME.keys.filter { it !in pieceTemplates }

    fun clear() {
        pieceTemplates.clear()
        emptyTemplates.clear()
    }

    /**
     * Extract all 12 piece templates (plus light/dark variants) and empty light/dark templates
     * from a starting-position board image. Returns map of filename -> normalized ImageBuffer.
     */
    fun extractAndLoadFromStartingImage(
        board: ImageBuffer,
        orientation: String = "white"
    ): Map<String, ImageBuffer> {
        clear()
        val layout = getStartingLayout(orientation)
        val squares = BoardSlicer.sliceBoardSquares(board, BoardSlicer.INNER_MARGIN_RATIO, templateSize)
        val saved = LinkedHashMap<String, ImageBuffer>()
        val seenCanonical = mutableSetOf<String>()
        val seenVariants = mutableSetOf<String>()
        var emptyLightSaved = false
        var emptyDarkSaved = false

        for (row in 0..7) {
            for (col in 0..7) {
                val piece = layout[row][col]
                val sqImg = squares[row][col]
                val light = isLightSquare(row, col)
                val sqTag = if (light) "light" else "dark"

                if (piece == null) {
                    if (light && !emptyLightSaved) {
                        saved["empty_light.png"] = sqImg
                        emptyTemplates.add(sqImg)
                        emptyLightSaved = true
                    } else if (!light && !emptyDarkSaved) {
                        saved["empty_dark.png"] = sqImg
                        emptyTemplates.add(sqImg)
                        emptyDarkSaved = true
                    }
                    continue
                }

                val base = SYMBOL_TO_FILENAME.getValue(piece)
                if (base !in seenCanonical) {
                    saved["$base.png"] = sqImg
                    seenCanonical.add(base)
                }
                val variantKey = "${base}_$sqTag"
                if (variantKey !in seenVariants) {
                    saved["$variantKey.png"] = sqImg
                    pieceTemplates.getOrPut(piece) { mutableListOf() }
                        .add(PrecomputedTemplate.from(sqImg))
                    seenVariants.add(variantKey)
                }
            }
        }
        return saved
    }

    fun loadTemplatesMap(templates: Map<String, ImageBuffer>): Int {
        clear()
        for (emptyName in listOf("empty_light.png", "empty_dark.png")) {
            val img = templates[emptyName]
            if (img != null) {
                emptyTemplates.add(normalize(img))
            }
        }
        for ((symbol, base) in SYMBOL_TO_FILENAME) {
            val variants = mutableListOf<PrecomputedTemplate>()
            // Prefer light/dark variants when available; otherwise fall back to canonical
            for (suffix in listOf("_light", "_dark")) {
                val img = templates["$base$suffix.png"]
                if (img != null) {
                    variants.add(PrecomputedTemplate.from(normalize(img)))
                }
            }
            if (variants.isEmpty()) {
                val canonical = templates["$base.png"]
                if (canonical != null) {
                    variants.add(PrecomputedTemplate.from(normalize(canonical)))
                }
            }
            if (variants.isNotEmpty()) {
                pieceTemplates[symbol] = variants
            }
        }
        return pieceTemplates.size
    }

    private fun normalize(img: ImageBuffer): ImageBuffer {
        return if (img.width == templateSize && img.height == templateSize) img
        else img.resize(templateSize, templateSize)
    }

    private fun emptySimilarity(sq: ImageBuffer): Double? {
        if (emptyTemplates.isEmpty()) return null
        val n = sq.width * sq.height
        var bestDiff = Double.POSITIVE_INFINITY
        for (tpl in emptyTemplates) {
            var sum = 0L
            for (i in 0 until n) {
                val p1 = sq.pixels[i]
                val p2 = tpl.pixels[i]
                sum += abs(((p1 ushr 16) and 0xFF) - ((p2 ushr 16) and 0xFF))
                sum += abs(((p1 ushr 8) and 0xFF) - ((p2 ushr 8) and 0xFF))
                sum += abs((p1 and 0xFF) - (p2 and 0xFF))
            }
            val mean = sum.toDouble() / (n * 3.0)
            if (mean < bestDiff) bestDiff = mean
        }
        if (bestDiff <= emptyDiffThreshold) {
            return max(0.85, 1.0 - (bestDiff / max(1.0, emptyDiffThreshold)) * 0.15)
        }
        return null
    }

    private fun matchScore(padded: ImageBuffer, tpl: PrecomputedTemplate): Double {
        val sz = tpl.size
        val n = sz * sz
        val pw = padded.width
        val maxShift = 2 * padPx
        var bestScore = -1.0

        for (oy in 0..maxShift) {
            for (ox in 0..maxShift) {
                var gSum = 0.0
                var rSum = 0.0
                var grSum = 0.0
                var bSum = 0.0
                var gSq = 0.0
                var rSq = 0.0
                var grSq = 0.0
                var bSq = 0.0
                var gDot = 0.0
                var rDot = 0.0
                var grDot = 0.0
                var bDot = 0.0

                var idx = 0
                for (y in 0 until sz) {
                    val rowOff = (oy + y) * pw + ox
                    for (x in 0 until sz) {
                        val px = padded.pixels[rowOff + x]
                        val rv = ((px ushr 16) and 0xFF).toDouble()
                        val gv = ((px ushr 8) and 0xFF).toDouble()
                        val bv = (px and 0xFF).toDouble()
                        val lv = 0.299 * rv + 0.587 * gv + 0.114 * bv

                        gSum += lv
                        rSum += rv
                        grSum += gv
                        bSum += bv

                        gSq += lv * lv
                        rSq += rv * rv
                        grSq += gv * gv
                        bSq += bv * bv

                        // Since tpl arrays are zero-mean, dot(patch - mean, tpl) == dot(patch, tpl)
                        gDot += lv * tpl.grayZm[idx]
                        rDot += rv * tpl.rZm[idx]
                        grDot += gv * tpl.gZm[idx]
                        bDot += bv * tpl.bZm[idx]
                        idx++
                    }
                }

                val gVar = max(0.0, gSq - (gSum * gSum) / n)
                val rgbVar = max(0.0, (rSq - (rSum * rSum) / n) + (grSq - (grSum * grSum) / n) + (bSq - (bSum * bSum) / n))
                val gDen = sqrt(gVar) * tpl.grayNorm
                val rgbDen = sqrt(rgbVar) * tpl.rgbNorm

                val grayScore = if (gDen > 1e-6) (gDot / gDen).coerceIn(-1.0, 1.0) else -1.0
                val rgbScore = if (rgbDen > 1e-6) ((rDot + grDot + bDot) / rgbDen).coerceIn(-1.0, 1.0) else -1.0
                val combined = 0.45 * grayScore + 0.55 * rgbScore
                if (combined > bestScore) {
                    bestScore = combined
                }
            }
        }
        return bestScore
    }

    fun classifySquare(square: ImageBuffer): Pair<Char?, Double> {
        val sq = normalize(square)
        emptySimilarity(sq)?.let { return null to it }

        val padded = sq.padReplicate(padPx)
        var bestSymbol: Char? = null
        var bestScore = -1.0
        for ((symbol, variants) in pieceTemplates) {
            for (tpl in variants) {
                val score = matchScore(padded, tpl)
                if (score > bestScore) {
                    bestScore = score
                    bestSymbol = symbol
                }
            }
        }
        return bestSymbol to bestScore
    }

    fun detect(board: ImageBuffer): DetectionResult {
        check(pieceTemplates.isNotEmpty()) {
            "No piece templates loaded. Capture templates from a starting position first."
        }
        val squares = BoardSlicer.sliceBoardSquares(board, BoardSlicer.INNER_MARGIN_RATIO, templateSize)
        val matrix = ArrayList<List<Char?>>(8)
        val confs = ArrayList<List<Double>>(8)
        val lowConf = mutableListOf<Pair<Int, Int>>()
        var minConf = 1.0

        for (row in 0..7) {
            val rowSyms = ArrayList<Char?>(8)
            val rowConfs = ArrayList<Double>(8)
            for (col in 0..7) {
                val (sym, score) = classifySquare(squares[row][col])
                rowSyms.add(sym)
                rowConfs.add(score)
                if (score < minConf) minConf = score
                if (score < matchThreshold) lowConf.add(row to col)
            }
            matrix.add(rowSyms)
            confs.add(rowConfs)
        }
        return DetectionResult(matrix, confs, minConf, lowConf)
    }

    companion object {
        val SYMBOL_TO_FILENAME: Map<Char, String> = linkedMapOf(
            'P' to "wP", 'N' to "wN", 'B' to "wB", 'R' to "wR", 'Q' to "wQ", 'K' to "wK",
            'p' to "bP", 'n' to "bN", 'b' to "bB", 'r' to "bR", 'q' to "bQ", 'k' to "bK"
        )

        val START_LAYOUT_WHITE_BOTTOM: List<List<Char?>> = listOf(
            listOf('r', 'n', 'b', 'q', 'k', 'b', 'n', 'r'),
            listOf('p', 'p', 'p', 'p', 'p', 'p', 'p', 'p'),
            List(8) { null },
            List(8) { null },
            List(8) { null },
            List(8) { null },
            listOf('P', 'P', 'P', 'P', 'P', 'P', 'P', 'P'),
            listOf('R', 'N', 'B', 'Q', 'K', 'B', 'N', 'R')
        )

        fun getStartingLayout(orientation: String = "white"): List<List<Char?>> {
            return if (orientation == "black") {
                START_LAYOUT_WHITE_BOTTOM.asReversed().map { it.asReversed() }
            } else {
                START_LAYOUT_WHITE_BOTTOM
            }
        }

        fun isLightSquare(row: Int, col: Int): Boolean = (row + col) % 2 == 0
    }
}
