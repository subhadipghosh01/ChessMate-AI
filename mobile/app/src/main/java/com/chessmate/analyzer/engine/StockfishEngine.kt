package com.chessmate.analyzer.engine

import android.content.Context
import com.chessmate.analyzer.chess.ChessBoard
import com.chessmate.analyzer.chess.ChessMove
import java.io.BufferedReader
import java.io.BufferedWriter
import java.io.File
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.util.Locale

class StockfishUnavailableException(message: String, cause: Throwable? = null) : RuntimeException(message, cause)

data class EngineLine(
    val rank: Int,
    val scoreText: String,
    val scoreCp: Int?,
    val mateIn: Int?,
    val pvSan: List<String>,
    val bestMoveUci: String,
    val bestMoveSan: String
) {
    fun formatDisplay(): String {
        val moves = pvSan.take(6).joinToString(" ")
        return "#$rank [$scoreText] $moves"
    }
}

data class AnalysisResult(
    val bestMoveUci: String,
    val bestMoveSan: String,
    val fromSquare: Int,
    val toSquare: Int,
    val scoreText: String,
    val scoreCp: Int?,
    val mateIn: Int?,
    val lines: List<EngineLine>
)

/**
 * Pure UCI parser helpers (isolated for JVM unit testing).
 */
object UciParser {
    private data class RawPv(
        val rank: Int,
        val depth: Int,
        val scoreCp: Int?,
        val mateIn: Int?,
        val pvMoves: List<String>
    )

    /** Format score consistently from White's perspective (matching Python `engine.py`). */
    fun formatScoreFromWhitePerspective(
        rawCp: Int?,
        rawMate: Int?,
        whiteToMove: Boolean
    ): Triple<String, Int?, Int?> {
        if (rawMate != null) {
            val whiteMate = if (whiteToMove) rawMate else -rawMate
            val prefix = if (whiteMate > 0) "M" else "-M"
            return Triple("$prefix${kotlin.math.abs(whiteMate)}", null, whiteMate)
        }
        val cp = if (rawCp != null) (if (whiteToMove) rawCp else -rawCp) else 0
        val text = String.format(Locale.US, "%+.2f", cp / 100.0)
        return Triple(text, cp, null)
    }

    fun parseAnalysisOutput(
        board: ChessBoard,
        infoLines: List<String>,
        bestMoveLine: String?
    ): AnalysisResult {
        val latestByRank = LinkedHashMap<Int, RawPv>()
        for (line in infoLines) {
            if (!line.startsWith("info ") || " pv " !in line) continue
            val tokens = line.trim().split(Regex("\\s+"))
            var rank = 1
            var depth = 0
            var cp: Int? = null
            var mate: Int? = null
            var pvIdx = -1

            var i = 1
            while (i < tokens.size) {
                when (tokens[i]) {
                    "multipv" -> if (i + 1 < tokens.size) {
                        rank = tokens[i + 1].toIntOrNull() ?: 1
                        i++
                    }
                    "depth" -> if (i + 1 < tokens.size) {
                        depth = tokens[i + 1].toIntOrNull() ?: 0
                        i++
                    }
                    "score" -> {
                        if (i + 2 < tokens.size) {
                            when (tokens[i + 1]) {
                                "cp" -> cp = tokens[i + 2].toIntOrNull()
                                "mate" -> mate = tokens[i + 2].toIntOrNull()
                            }
                            i += 2
                        }
                    }
                    "pv" -> {
                        pvIdx = i + 1
                        break
                    }
                }
                i++
            }
            if (pvIdx >= 0 && pvIdx < tokens.size) {
                val pvMoves = tokens.subList(pvIdx, tokens.size)
                val prev = latestByRank[rank]
                if (prev == null || depth >= prev.depth) {
                    latestByRank[rank] = RawPv(rank, depth, cp, mate, pvMoves)
                }
            }
        }

        val engineLines = latestByRank.entries
            .sortedBy { it.key }
            .mapNotNull { (_, raw) ->
                if (raw.pvMoves.isEmpty()) return@mapNotNull null
                val (scoreText, whiteCp, whiteMate) = formatScoreFromWhitePerspective(
                    raw.scoreCp,
                    raw.mateIn,
                    board.whiteToMove
                )
                val temp = board.copy()
                val pvSan = mutableListOf<String>()
                var cur = temp
                for (uci in raw.pvMoves.take(6)) {
                    val mv = ChessMove.fromUci(uci) ?: break
                    val legal = cur.legalMoves().firstOrNull {
                        it.from == mv.from && it.to == mv.to && it.promotion == mv.promotion
                    } ?: break
                    pvSan.add(cur.san(legal))
                    cur = cur.applyMoveUnchecked(legal)
                }
                val firstUci = raw.pvMoves.first()
                val firstSan = pvSan.firstOrNull() ?: firstUci
                EngineLine(
                    rank = raw.rank,
                    scoreText = scoreText,
                    scoreCp = whiteCp,
                    mateIn = whiteMate,
                    pvSan = pvSan,
                    bestMoveUci = firstUci,
                    bestMoveSan = firstSan
                )
            }

        val fallbackBestUci = bestMoveLine
            ?.trim()
            ?.split(Regex("\\s+"))
            ?.getOrNull(1)
            ?.takeIf { it != "(none)" }

        if (engineLines.isEmpty()) {
            val uci = fallbackBestUci ?: throw RuntimeException("Stockfish returned no principal variation lines.")
            val mv = ChessMove.fromUci(uci) ?: throw RuntimeException("Invalid bestmove from Stockfish: $uci")
            val san = board.legalMoves()
                .firstOrNull { it.from == mv.from && it.to == mv.to && it.promotion == mv.promotion }
                ?.let { board.san(it) } ?: uci
            val line = EngineLine(1, "0.00", 0, null, listOf(san), uci, san)
            return AnalysisResult(
                bestMoveUci = uci,
                bestMoveSan = san,
                fromSquare = mv.from,
                toSquare = mv.to,
                scoreText = "0.00",
                scoreCp = 0,
                mateIn = null,
                lines = listOf(line)
            )
        }

        val top = engineLines.first()
        val mv = ChessMove.fromUci(top.bestMoveUci)
            ?: throw RuntimeException("Invalid move UCI in PV: ${top.bestMoveUci}")
        return AnalysisResult(
            bestMoveUci = top.bestMoveUci,
            bestMoveSan = top.bestMoveSan,
            fromSquare = mv.from,
            toSquare = mv.to,
            scoreText = top.scoreText,
            scoreCp = top.scoreCp,
            mateIn = top.mateIn,
            lines = engineLines
        )
    }
}

/**
 * Thread-safe persistent UCI wrapper around a bundled Android Stockfish binary
 * (`nativeLibraryDir/libstockfish.so`, extracted via `useLegacyPackaging = true`).
 */
class StockfishEngine(private val context: Context) {
    private var process: Process? = null
    private var writer: BufferedWriter? = null
    private var reader: BufferedReader? = null
    private val lock = Any()

    fun findBinary(): File? {
        val libDir = File(context.applicationInfo.nativeLibraryDir)
        val candidates = listOf(
            File(libDir, "libstockfish.so"),
            File(libDir, "stockfish")
        )
        return candidates.firstOrNull { it.isFile }
    }

    fun isBinaryAvailable(): Boolean = findBinary() != null

    fun engineStatusText(): String {
        val bin = findBinary()
        return if (bin != null) {
            "Engine: Bundled Stockfish ready (${bin.name})"
        } else {
            "Engine: Stockfish binary not bundled in this build (GitHub Actions CI bundles arm64 Stockfish automatically)"
        }
    }

    private fun startLocked() {
        if (process != null && writer != null && reader != null) {
            try {
                process!!.exitValue()
                // Process already exited; restart below
                closeLocked()
            } catch (_: IllegalThreadStateException) {
                return // Still running
            }
        }

        val binary = findBinary()
            ?: throw StockfishUnavailableException(
                "Stockfish binary not found in nativeLibraryDir. Build via the GitHub Actions workflow to bundle Android Stockfish."
            )

        try {
            if (!binary.canExecute()) {
                binary.setExecutable(true)
            }
            val pb = ProcessBuilder(binary.absolutePath)
                .redirectErrorStream(true)
            val proc = pb.start()
            val w = BufferedWriter(OutputStreamWriter(proc.outputStream))
            val r = BufferedReader(InputStreamReader(proc.inputStream))

            process = proc
            writer = w
            reader = r

            sendLocked("uci")
            readUntilLocked("uciok")

            // Conservative mobile-friendly defaults
            sendLocked("setoption name Threads value 2")
            sendLocked("setoption name Hash value 32")

            // If separate NNUE file exists in assets/nnue, configure it
            configureNnueIfPresentLocked()

            sendLocked("isready")
            readUntilLocked("readyok")
        } catch (exc: Exception) {
            closeLocked()
            throw StockfishUnavailableException("Failed to start Stockfish: ${exc.message}", exc)
        }
    }

    private fun configureNnueIfPresentLocked() {
        try {
            val files = context.assets.list("nnue") ?: return
            val nnueName = files.firstOrNull { it.endsWith(".nnue") } ?: return
            val outDir = File(context.filesDir, "nnue").apply { mkdirs() }
            val outFile = File(outDir, nnueName)
            if (!outFile.exists() || outFile.length() == 0L) {
                context.assets.open("nnue/$nnueName").use { input ->
                    outFile.outputStream().use { output -> input.copyTo(output) }
                }
            }
            sendLocked("setoption name EvalFile value ${outFile.absolutePath}")
        } catch (_: Exception) {
            // Embedded NNUE builds require no EvalFile
        }
    }

    private fun sendLocked(cmd: String) {
        val w = writer ?: throw StockfishUnavailableException("Stockfish stdin not open.")
        w.write(cmd)
        w.newLine()
        w.flush()
    }

    private fun readUntilLocked(prefix: String): List<String> {
        val r = reader ?: throw StockfishUnavailableException("Stockfish stdout not open.")
        val collected = mutableListOf<String>()
        while (true) {
            val line = r.readLine() ?: throw StockfishUnavailableException("Stockfish terminated unexpectedly.")
            collected.add(line)
            if (line.startsWith(prefix)) break
        }
        return collected
    }

    fun analyse(
        board: ChessBoard,
        limitMode: String = "time",
        timeLimitSec: Double = 0.3,
        depthLimit: Int = 14,
        multiPv: Int = 2
    ): AnalysisResult {
        val legalCount = board.legalMoves().size
        require(legalCount > 0) { "Position is already game over; no legal move available." }
        val effMultiPv = multiPv.coerceIn(1, legalCount)

        synchronized(lock) {
            startLocked()
            try {
                sendLocked("setoption name MultiPV value $effMultiPv")
                sendLocked("isready")
                readUntilLocked("readyok")

                sendLocked("position fen ${board.fen()}")
                if (limitMode == "depth") {
                    sendLocked("go depth ${depthLimit.coerceIn(1, 30)}")
                } else {
                    val ms = (timeLimitSec.coerceIn(0.05, 30.0) * 1000.0).toInt()
                    sendLocked("go movetime $ms")
                }

                val lines = readUntilLocked("bestmove")
                val bestLine = lines.lastOrNull { it.startsWith("bestmove") }
                return UciParser.parseAnalysisOutput(board, lines, bestLine)
            } catch (exc: StockfishUnavailableException) {
                closeLocked()
                throw exc
            } catch (exc: Exception) {
                closeLocked()
                throw StockfishUnavailableException("Stockfish analysis error: ${exc.message}", exc)
            }
        }
    }

    private fun closeLocked() {
        try {
            writer?.apply {
                write("quit")
                newLine()
                flush()
            }
        } catch (_: Exception) {
        }
        try {
            writer?.close()
        } catch (_: Exception) {
        }
        try {
            reader?.close()
        } catch (_: Exception) {
        }
        try {
            process?.destroy()
        } catch (_: Exception) {
        }
        writer = null
        reader = null
        process = null
    }

    fun close() {
        synchronized(lock) {
            closeLocked()
        }
    }
}
