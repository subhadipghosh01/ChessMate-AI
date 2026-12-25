package com.chessmate.analyzer

import com.chessmate.analyzer.chess.ChessBoard
import com.chessmate.analyzer.chess.ChessMove
import com.chessmate.analyzer.chess.FenBuilder
import com.chessmate.analyzer.chess.TurnTracker
import com.chessmate.analyzer.chess.makeSquare
import com.chessmate.analyzer.chess.squareToVisualRc
import com.chessmate.analyzer.config.AppConfig
import com.chessmate.analyzer.config.BoardRegion
import com.chessmate.analyzer.engine.UciParser
import com.chessmate.analyzer.vision.BoardDetector
import com.chessmate.analyzer.vision.FrameDiff
import com.chessmate.analyzer.vision.ImageBuffer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.abs

class PipelineTest {

    private fun rgb(r: Int, g: Int, b: Int): Int =
        (0xFF shl 24) or ((r and 0xFF) shl 16) or ((g and 0xFF) shl 8) or (b and 0xFF)

    private fun renderBoard(
        layout: List<List<Char?>>,
        sqSize: Int = 48
    ): ImageBuffer {
        val size = sqSize * 8
        val px = IntArray(size * size)
        val lightBg = rgb(240, 217, 181)
        val darkBg = rgb(181, 136, 99)

        for (r in 0..7) {
            for (c in 0..7) {
                val bg = if ((r + c) % 2 == 0) lightBg else darkBg
                val piece = layout[r][c]
                for (y in 0 until sqSize) {
                    val py = r * sqSize + y
                    for (x in 0 until sqSize) {
                        val pxIdx = py * size + c * sqSize + x
                        px[pxIdx] = if (piece != null) drawSyntheticGlyph(piece, x, y, sqSize, bg) else bg
                    }
                }
            }
        }
        return ImageBuffer(size, size, px)
    }

    /** Give each piece symbol a distinct geometric silhouette + color for testing NCC matching. */
    private fun drawSyntheticGlyph(piece: Char, x: Int, y: Int, s: Int, bg: Int): Int {
        val isWhite = piece.isUpperCase()
        val fg = if (isWhite) rgb(252, 252, 252) else rgb(26, 26, 30)
        val border = if (isWhite) rgb(32, 32, 36) else rgb(225, 225, 230)
        val cx = x - s / 2
        val cy = y - s / 2
        val nx = cx.toDouble() / (s * 0.5)
        val ny = cy.toDouble() / (s * 0.5)

        val inside = when (piece.lowercaseChar()) {
            'p' -> (nx * nx + (ny - 0.1) * (ny - 0.1)) < 0.16
            'n' -> (ny > -0.55 && ny < 0.55 && nx > -0.45 && nx < 0.45 && (nx + ny) < 0.45 && (nx - ny) > -0.45)
            'b' -> (abs(nx) * 1.9 + abs(ny)) < 0.72
            'r' -> (abs(nx) < 0.46 && abs(ny) < 0.58 && !(ny < -0.32 && abs(nx) < 0.16))
            'q' -> (nx * nx + ny * ny < 0.34) && !(abs(nx) < 0.12 && abs(ny) < 0.12)
            'k' -> (abs(nx) < 0.18 && abs(ny) < 0.65) || (abs(ny) < 0.18 && abs(nx) < 0.52)
            else -> false
        }
        val outline = !inside && when (piece.lowercaseChar()) {
            'p' -> (nx * nx + (ny - 0.1) * (ny - 0.1)) < 0.25
            'n' -> (ny > -0.62 && ny < 0.62 && nx > -0.52 && nx < 0.52 && (nx + ny) < 0.55 && (nx - ny) > -0.55)
            'b' -> (abs(nx) * 1.9 + abs(ny)) < 0.85
            'r' -> (abs(nx) < 0.54 && abs(ny) < 0.65)
            'q' -> (nx * nx + ny * ny < 0.42)
            'k' -> (abs(nx) < 0.25 && abs(ny) < 0.72) || (abs(ny) < 0.25 && abs(nx) < 0.60)
            else -> false
        }
        return when {
            inside -> fg
            outline -> border
            else -> bg
        }
    }

    @Test
    fun startingPositionDetectionBothOrientations() {
        for (orientation in listOf("white", "black")) {
            val layout = BoardDetector.getStartingLayout(orientation)
            val boardImg = renderBoard(layout)

            val detector = BoardDetector(matchThreshold = 0.72)
            val saved = detector.extractAndLoadFromStartingImage(boardImg, orientation)
            assertTrue("Expected templates saved for $orientation", saved.size >= 14)
            assertTrue(detector.loaded)

            val det = detector.detect(boardImg)
            assertTrue("Expected confident detection (min=${det.minConfidence})", det.isConfident)
            val placement = FenBuilder.matrixToPlacement(det.matrix, orientation)
            assertEquals(ChessBoard.STARTING_BOARD_FEN, placement)
        }
    }

    @Test
    fun turnTrackerFollowsLegalOpeningMoves() {
        val tracker = TurnTracker()
        val startLayout = BoardDetector.getStartingLayout("white")
        val res0 = tracker.buildFen(startLayout, orientation = "white", sideToPlay = "auto")
        assertTrue(res0.valid)
        assertEquals("w", res0.turn)

        // Play 1. e4
        val afterE4 = startLayout.map { it.toMutableList() }
        afterE4[6][4] = null
        afterE4[4][4] = 'P'
        val res1 = tracker.buildFen(afterE4, orientation = "white", sideToPlay = "auto")
        assertTrue(res1.valid)
        assertEquals("b", res1.turn)
        assertEquals("e2e4", res1.lastMoveUci)

        // Play 1... e5
        val afterE5 = afterE4.map { it.toMutableList() }
        afterE5[1][4] = null
        afterE5[3][4] = 'p'
        val res2 = tracker.buildFen(afterE5, orientation = "white", sideToPlay = "auto")
        assertTrue(res2.valid)
        assertEquals("w", res2.turn)
        assertEquals("e7e5", res2.lastMoveUci)
    }

    @Test
    fun frameDiffSkipsUnchangedAndDetectsSingleMove() {
        val startLayout = BoardDetector.getStartingLayout("white")
        val img1 = renderBoard(startLayout)
        val afterE4 = startLayout.map { it.toMutableList() }
        afterE4[6][4] = null
        afterE4[4][4] = 'P'
        val img2 = renderBoard(afterE4)

        val fd = FrameDiff(diffThreshold = 2.5)
        assertTrue(fd.hasChanged(img1))
        assertFalse(fd.hasChanged(img1))
        assertTrue(fd.hasChanged(img2))
        assertFalse(fd.hasChanged(img2))
    }

    @Test
    fun rejectsInvalidMissingKing() {
        val broken = BoardDetector.getStartingLayout("white").map { it.toMutableList() }
        broken[7][4] = null // Remove White king
        val res = TurnTracker().buildFen(broken, orientation = "white", sideToPlay = "auto")
        assertFalse(res.valid)
    }

    @Test
    fun chessBoardLegalMovesAndSan() {
        val start = ChessBoard.fromFen(ChessBoard.STARTING_FEN)
        assertEquals(20, start.legalMoves().size)
        val e4 = ChessMove.fromUci("e2e4")!!
        assertEquals("e4", start.san(e4))

        val matePos = ChessBoard.fromFen("rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3")
        assertTrue(matePos.isCheckmate())
        assertTrue(matePos.isGameOver())
    }

    @Test
    fun uciParserNormalizesScoreFromWhitePerspective() {
        val boardBlackTurn = ChessBoard.fromFen("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1")
        val infos = listOf(
            "info depth 10 multipv 1 score cp -35 pv e7e5 g1f3 b8c6",
            "info depth 10 multipv 2 score cp -42 pv c7c5 g1f3 d7d6"
        )
        val res = UciParser.parseAnalysisOutput(boardBlackTurn, infos, "bestmove e7e5")
        assertEquals("e7e5", res.bestMoveUci)
        assertEquals("e5", res.bestMoveSan)
        // Black reports -35 cp -> White perspective is +0.35
        assertEquals("+0.35", res.scoreText)
        assertEquals(2, res.lines.size)
        assertTrue(res.lines[0].formatDisplay().contains("e5 Nf3 Nc6"))
    }

    @Test
    fun squareToVisualRcHandlesFlip() {
        val e1 = makeSquare(4, 0)
        assertEquals(7 to 4, squareToVisualRc(e1, "white"))
        assertEquals(0 to 3, squareToVisualRc(e1, "black"))
    }

    @Test
    fun appConfigClampsOutOfRangeValues() {
        val cfg = AppConfig(
            boardRegion = BoardRegion(left = -10, top = -5, width = 200, height = 200),
            orientation = "INVALID",
            sideToPlay = "x",
            timeLimitSec = 999.0,
            depthLimit = 100
        ).normalized()
        assertEquals(0, cfg.boardRegion.left)
        assertEquals(0, cfg.boardRegion.top)
        assertEquals("white", cfg.orientation)
        assertEquals("auto", cfg.sideToPlay)
        assertEquals(30.0, cfg.timeLimitSec, 1e-6)
        assertEquals(30, cfg.depthLimit)
    }

    @Test
    fun lowConfidenceNoiseFrameIsRejected() {
        val layout = BoardDetector.getStartingLayout("white")
        val startImg = renderBoard(layout)
        val detector = BoardDetector(matchThreshold = 0.80)
        detector.extractAndLoadFromStartingImage(startImg, "white")

        // Corrupt a single square with high-frequency checkerboard noise (simulating mid-drag artifact)
        val noisyPx = startImg.pixels.copyOf()
        val sq = 48
        for (y in 0 until sq) {
            for (x in 0 until sq) {
                noisyPx[(4 * sq + y) * startImg.width + (4 * sq + x)] =
                    if ((x / 2 + y / 2) % 2 == 0) rgb(255, 0, 255) else rgb(0, 255, 0)
            }
        }
        val det = detector.detect(ImageBuffer(startImg.width, startImg.height, noisyPx))
        assertFalse(det.isConfident)
        assertNotNull(det.lowConfidenceSquares.firstOrNull { it == (4 to 4) })
    }
}
