package com.chessmate.analyzer.chess

data class FenResult(
    val valid: Boolean,
    val fen: String? = null,
    val placement: String = "",
    val board: ChessBoard? = null,
    val turn: String = "w",
    val lastMoveUci: String? = null,
    val reason: String = ""
)

object FenBuilder {
    private val VALID_PIECES = setOf('P', 'N', 'B', 'R', 'Q', 'K', 'p', 'n', 'b', 'r', 'q', 'k')

    /**
     * Convert visual 8x8 matrix (row 0 = top of screen) into FEN piece placement.
     * Rotates 180° when [orientation] == "black" so output always runs rank 8 -> 1, file a -> h.
     */
    fun matrixToPlacement(matrix: List<List<Char?>>, orientation: String = "white"): String {
        require(matrix.size == 8 && matrix.all { it.size == 8 }) {
            "Board matrix must be exactly 8x8."
        }
        val grid = if (orientation == "black") {
            matrix.asReversed().map { it.asReversed() }
        } else {
            matrix
        }

        return grid.joinToString("/") { row ->
            val sb = StringBuilder(8)
            var empty = 0
            for (cell in row) {
                if (cell == null) {
                    empty++
                } else {
                    require(cell in VALID_PIECES) { "Unknown piece symbol: '$cell'" }
                    if (empty > 0) {
                        sb.append(empty)
                        empty = 0
                    }
                    sb.append(cell)
                }
            }
            if (empty > 0) sb.append(empty)
            sb.toString()
        }
    }

    /** Conservatively infer castling rights strictly from king/rook home-square occupancy. */
    fun inferCastlingRights(boardPlacement: String): String {
        val tmp = try {
            ChessBoard.fromFen("$boardPlacement w - - 0 1")
        } catch (_: Exception) {
            return "-"
        }
        val sb = StringBuilder(4)
        if (tmp.pieceAt(ChessBoard.E1) == 'K') {
            if (tmp.pieceAt(ChessBoard.H1) == 'R') sb.append('K')
            if (tmp.pieceAt(ChessBoard.A1) == 'R') sb.append('Q')
        }
        if (tmp.pieceAt(ChessBoard.E8) == 'k') {
            if (tmp.pieceAt(ChessBoard.H8) == 'r') sb.append('k')
            if (tmp.pieceAt(ChessBoard.A8) == 'r') sb.append('q')
        }
        return if (sb.isEmpty()) "-" else sb.toString()
    }

    private fun validateBasics(placement: String): String? {
        val ranks = placement.split("/")
        if (ranks.size != 8) return "Board does not have 8 ranks."
        val wk = placement.count { it == 'K' }
        val bk = placement.count { it == 'k' }
        if (wk != 1 || bk != 1) {
            return "Expected 1 white & 1 black king (found K=$wk, k=$bk)."
        }
        if ('P' in ranks[0] || 'p' in ranks[0] || 'P' in ranks[7] || 'p' in ranks[7]) {
            return "Invalid pawn detected on rank 1 or rank 8."
        }
        return null
    }

    fun validateFenPosition(placement: String, turn: String, castling: String = "-"): FenResult {
        validateBasics(placement)?.let { err ->
            return FenResult(valid = false, placement = placement, turn = turn, reason = err)
        }
        val fen = "$placement $turn $castling - 0 1"
        val board = try {
            ChessBoard.fromFen(fen)
        } catch (exc: Exception) {
            return FenResult(valid = false, placement = placement, turn = turn, reason = "Invalid FEN: ${exc.message}")
        }
        board.validationError()?.let { err ->
            return FenResult(valid = false, placement = placement, turn = turn, reason = err)
        }
        return FenResult(
            valid = true,
            fen = board.fen(),
            placement = placement,
            board = board,
            turn = turn
        )
    }
}

/**
 * Tracks board history to infer whose turn it is across legal live moves.
 * Port of Python `fen_builder.TurnTracker`.
 */
class TurnTracker(private val defaultTurn: String = "w") {
    private var prevBoard: ChessBoard? = null

    fun reset() {
        prevBoard = null
    }

    private fun findSingleLegalMove(prev: ChessBoard, targetPlacement: String): ChessMove? {
        val matches = mutableListOf<ChessMove>()
        for (move in prev.legalMoves()) {
            val candidate = prev.applyMoveUnchecked(move)
            if (candidate.boardFen() == targetPlacement) {
                matches.add(move)
                if (matches.size > 1) break
            }
        }
        if (matches.size == 1) return matches[0]
        if (matches.size > 1) {
            return matches.firstOrNull { it.promotion == 'q' } ?: matches[0]
        }
        return null
    }

    fun buildFen(
        matrix: List<List<Char?>>,
        orientation: String = "white",
        sideToPlay: String = "auto"
    ): FenResult {
        val placement = try {
            FenBuilder.matrixToPlacement(matrix, orientation)
        } catch (exc: Exception) {
            return FenResult(valid = false, reason = exc.message ?: "Invalid board matrix.")
        }

        val wk = placement.count { it == 'K' }
        val bk = placement.count { it == 'k' }
        if (wk != 1 || bk != 1) {
            return FenResult(
                valid = false,
                placement = placement,
                reason = "Expected 1 white & 1 black king (found K=$wk, k=$bk)."
            )
        }

        // Explicit turn override
        if (sideToPlay == "w" || sideToPlay == "b") {
            val castling = FenBuilder.inferCastlingRights(placement)
            val res = FenBuilder.validateFenPosition(placement, sideToPlay, castling)
            if (res.valid && res.board != null) {
                prevBoard = res.board.copy()
            }
            return res
        }

        // Auto turn inference
        val prev = prevBoard
        if (prev != null) {
            if (prev.boardFen() == placement) {
                return FenResult(
                    valid = true,
                    fen = prev.fen(),
                    placement = placement,
                    board = prev.copy(),
                    turn = if (prev.whiteToMove) "w" else "b"
                )
            }

            val mv = findSingleLegalMove(prev, placement)
            if (mv != null) {
                val nextBoard = prev.applyMoveUnchecked(mv)
                prevBoard = nextBoard.copy()
                return FenResult(
                    valid = true,
                    fen = nextBoard.fen(),
                    placement = placement,
                    board = nextBoard,
                    turn = if (nextBoard.whiteToMove) "w" else "b",
                    lastMoveUci = mv.uci()
                )
            }
        }

        // Starting position reset or brand-new puzzle jump
        if (placement == ChessBoard.STARTING_BOARD_FEN) {
            val start = ChessBoard.fromFen(ChessBoard.STARTING_FEN)
            prevBoard = start.copy()
            return FenResult(
                valid = true,
                fen = start.fen(),
                placement = placement,
                board = start,
                turn = "w"
            )
        }

        val castling = FenBuilder.inferCastlingRights(placement)
        val preferred = if (defaultTurn == "b") "b" else "w"
        val fallback = if (preferred == "w") "b" else "w"

        var res = FenBuilder.validateFenPosition(placement, preferred, castling)
        if (!res.valid) {
            val alt = FenBuilder.validateFenPosition(placement, fallback, castling)
            if (alt.valid) res = alt
        }
        val board = res.board
        if (res.valid && board != null) {
            prevBoard = board.copy()
        }
        return res
    }
}
