package com.chessmate.analyzer.chess

import kotlin.math.abs

/**
 * Pure-Kotlin chess position & legal move engine.
 * Covers placement/FEN parsing, legal move generation, castling, en passant,
 * promotion, check/checkmate/stalemate checks, and SAN formatting.
 */
data class ChessMove(
    val from: Int, // 0..63 where 0=a1, 7=h1, 56=a8, 63=h8
    val to: Int,
    val promotion: Char? = null // lowercase 'q', 'r', 'b', 'n'
) {
    fun uci(): String {
        val base = "${squareName(from)}${squareName(to)}"
        return if (promotion != null) "$base${promotion.lowercaseChar()}" else base
    }

    companion object {
        fun fromUci(raw: String): ChessMove? {
            val s = raw.trim().lowercase()
            if (s.length !in 4..5) return null
            val from = parseSquare(s.substring(0, 2)) ?: return null
            val to = parseSquare(s.substring(2, 4)) ?: return null
            val promo = if (s.length == 5) {
                val p = s[4]
                if (p in "qrbn") p else return null
            } else {
                null
            }
            return ChessMove(from, to, promo)
        }
    }
}

fun squareFile(sq: Int): Int = sq and 7
fun squareRank(sq: Int): Int = sq ushr 3
fun makeSquare(file: Int, rank: Int): Int = (rank shl 3) or file

fun squareName(sq: Int): String {
    val file = ('a'.code + squareFile(sq)).toChar()
    val rank = ('1'.code + squareRank(sq)).toChar()
    return "$file$rank"
}

fun parseSquare(name: String): Int? {
    if (name.length != 2) return null
    val f = name[0] - 'a'
    val r = name[1] - '1'
    if (f !in 0..7 || r !in 0..7) return null
    return makeSquare(f, r)
}

fun squareToVisualRc(sq: Int, orientation: String = "white"): Pair<Int, Int> {
    val f = squareFile(sq)
    val r = squareRank(sq)
    return if (orientation == "black") {
        r to (7 - f)
    } else {
        (7 - r) to f
    }
}

class ChessBoard(
    private val squares: CharArray = CharArray(64), // '\u0000' for empty, else PNBRQKpnbrqk
    val whiteToMove: Boolean = true,
    val castling: String = "-",
    val enPassantSquare: Int = -1,
    val halfmoveClock: Int = 0,
    val fullmoveNumber: Int = 1
) {
    fun pieceAt(sq: Int): Char? = squares[sq].takeIf { it != '\u0000' }

    fun boardFen(): String {
        val sb = StringBuilder(72)
        for (rank in 7 downTo 0) {
            var empty = 0
            for (file in 0..7) {
                val p = squares[makeSquare(file, rank)]
                if (p == '\u0000') {
                    empty++
                } else {
                    if (empty > 0) {
                        sb.append(empty)
                        empty = 0
                    }
                    sb.append(p)
                }
            }
            if (empty > 0) sb.append(empty)
            if (rank > 0) sb.append('/')
        }
        return sb.toString()
    }

    fun fen(): String {
        val turn = if (whiteToMove) "w" else "b"
        val ep = if (enPassantSquare in 0..63) squareName(enPassantSquare) else "-"
        val cr = castling.ifEmpty { "-" }
        return "${boardFen()} $turn $cr $ep $halfmoveClock $fullmoveNumber"
    }

    fun findKing(white: Boolean): Int {
        val target = if (white) 'K' else 'k'
        for (sq in 0..63) {
            if (squares[sq] == target) return sq
        }
        return -1
    }

    fun isSquareAttacked(sq: Int, byWhite: Boolean): Boolean {
        val tf = squareFile(sq)
        val tr = squareRank(sq)

        // Pawn attacks
        val pawnChar = if (byWhite) 'P' else 'p'
        val pawnFromRank = if (byWhite) tr - 1 else tr + 1
        if (pawnFromRank in 0..7) {
            if (tf > 0 && squares[makeSquare(tf - 1, pawnFromRank)] == pawnChar) return true
            if (tf < 7 && squares[makeSquare(tf + 1, pawnFromRank)] == pawnChar) return true
        }

        // Knight attacks
        val knightChar = if (byWhite) 'N' else 'n'
        for ((df, dr) in KNIGHT_DELTAS) {
            val f = tf + df
            val r = tr + dr
            if (f in 0..7 && r in 0..7 && squares[makeSquare(f, r)] == knightChar) return true
        }

        // King attacks
        val kingChar = if (byWhite) 'K' else 'k'
        for (dr in -1..1) {
            for (df in -1..1) {
                if (df == 0 && dr == 0) continue
                val f = tf + df
                val r = tr + dr
                if (f in 0..7 && r in 0..7 && squares[makeSquare(f, r)] == kingChar) return true
            }
        }

        // Sliding bishops/queens
        val bChar = if (byWhite) 'B' else 'b'
        val qChar = if (byWhite) 'Q' else 'q'
        for ((df, dr) in BISHOP_DIRS) {
            var f = tf + df
            var r = tr + dr
            while (f in 0..7 && r in 0..7) {
                val p = squares[makeSquare(f, r)]
                if (p != '\u0000') {
                    if (p == bChar || p == qChar) return true
                    break
                }
                f += df
                r += dr
            }
        }

        // Sliding rooks/queens
        val rChar = if (byWhite) 'R' else 'r'
        for ((df, dr) in ROOK_DIRS) {
            var f = tf + df
            var r = tr + dr
            while (f in 0..7 && r in 0..7) {
                val p = squares[makeSquare(f, r)]
                if (p != '\u0000') {
                    if (p == rChar || p == qChar) return true
                    break
                }
                f += df
                r += dr
            }
        }

        return false
    }

    fun isInCheck(white: Boolean = whiteToMove): Boolean {
        val k = findKing(white)
        if (k < 0) return false
        return isSquareAttacked(k, byWhite = !white)
    }

    fun validationError(): String? {
        var wk = 0
        var bk = 0
        var wp = 0
        var bp = 0
        for (sq in 0..63) {
            val p = squares[sq]
            val r = squareRank(sq)
            when (p) {
                'K' -> wk++
                'k' -> bk++
                'P' -> {
                    wp++
                    if (r == 0 || r == 7) return "Invalid pawn detected on rank 1 or rank 8."
                }
                'p' -> {
                    bp++
                    if (r == 0 || r == 7) return "Invalid pawn detected on rank 1 or rank 8."
                }
            }
        }
        if (wk != 1 || bk != 1) {
            return "Expected 1 white & 1 black king (found K=$wk, k=$bk)."
        }
        if (wp > 8 || bp > 8) {
            return "Too many pawns detected (P=$wp, p=$bp)."
        }
        val whiteKing = findKing(true)
        val blackKing = findKing(false)
        if (abs(squareFile(whiteKing) - squareFile(blackKing)) <= 1 &&
            abs(squareRank(whiteKing) - squareRank(blackKing)) <= 1
        ) {
            return "Kings cannot be adjacent."
        }
        // Side NOT to move cannot already be in check
        if (isInCheck(white = !whiteToMove)) {
            return "Opponent king is left in check (likely wrong turn)."
        }
        return null
    }

    fun isValid(): Boolean = validationError() == null

    fun applyMoveUnchecked(move: ChessMove): ChessBoard {
        val next = squares.copyOf()
        val piece = next[move.from]
        val captured = next[move.to]
        val isWhite = piece.isUpperCase()
        val lower = piece.lowercaseChar()

        next[move.from] = '\u0000'
        next[move.to] = if (move.promotion != null) {
            if (isWhite) move.promotion.uppercaseChar() else move.promotion.lowercaseChar()
        } else {
            piece
        }

        var nextEp = -1
        if (lower == 'p') {
            val fromR = squareRank(move.from)
            val toR = squareRank(move.to)
            val fromF = squareFile(move.from)
            val toF = squareFile(move.to)

            // Double pawn push sets en passant square
            if (abs(toR - fromR) == 2) {
                nextEp = makeSquare(fromF, (fromR + toR) / 2)
            } else if (move.to == enPassantSquare && fromF != toF && captured == '\u0000') {
                // En passant capture removes adjacent pawn
                val capRank = if (isWhite) toR - 1 else toR + 1
                next[makeSquare(toF, capRank)] = '\u0000'
            }
        }

        // Castling rook shift
        if (lower == 'k') {
            val fromF = squareFile(move.from)
            val toF = squareFile(move.to)
            val rank = squareRank(move.from)
            if (abs(toF - fromF) == 2) {
                if (toF == 6) {
                    // Kingside
                    next[makeSquare(5, rank)] = next[makeSquare(7, rank)]
                    next[makeSquare(7, rank)] = '\u0000'
                } else if (toF == 2) {
                    // Queenside
                    next[makeSquare(3, rank)] = next[makeSquare(0, rank)]
                    next[makeSquare(0, rank)] = '\u0000'
                }
            }
        }

        val cr = StringBuilder()
        if ('K' in castling && move.from != E1 && move.from != H1 && move.to != H1 && next[E1] == 'K' && next[H1] == 'R') cr.append('K')
        if ('Q' in castling && move.from != E1 && move.from != A1 && move.to != A1 && next[E1] == 'K' && next[A1] == 'R') cr.append('Q')
        if ('k' in castling && move.from != E8 && move.from != H8 && move.to != H8 && next[E8] == 'k' && next[H8] == 'r') cr.append('k')
        if ('q' in castling && move.from != E8 && move.from != A8 && move.to != A8 && next[E8] == 'k' && next[A8] == 'r') cr.append('q')

        val isCapture = captured != '\u0000' || (lower == 'p' && move.to == enPassantSquare && squareFile(move.from) != squareFile(move.to))
        val nextHalf = if (lower == 'p' || isCapture) 0 else halfmoveClock + 1
        val nextFull = if (!whiteToMove) fullmoveNumber + 1 else fullmoveNumber

        return ChessBoard(
            squares = next,
            whiteToMove = !whiteToMove,
            castling = if (cr.isEmpty()) "-" else cr.toString(),
            enPassantSquare = nextEp,
            halfmoveClock = nextHalf,
            fullmoveNumber = nextFull
        )
    }

    fun legalMoves(): List<ChessMove> {
        val pseudo = mutableListOf<ChessMove>()
        for (sq in 0..63) {
            val p = squares[sq]
            if (p == '\u0000') continue
            if (p.isUpperCase() != whiteToMove) continue
            generatePseudoMovesFrom(sq, p, pseudo)
        }
        return pseudo.filter { mv ->
            val after = applyMoveUnchecked(mv)
            !after.isInCheck(white = whiteToMove)
        }
    }

    private fun generatePseudoMovesFrom(sq: Int, piece: Char, out: MutableList<ChessMove>) {
        val f = squareFile(sq)
        val r = squareRank(sq)
        val isWhite = piece.isUpperCase()

        when (piece.lowercaseChar()) {
            'p' -> {
                val dir = if (isWhite) 1 else -1
                val startRank = if (isWhite) 1 else 6
                val promoRank = if (isWhite) 7 else 0
                val nr = r + dir
                if (nr in 0..7) {
                    val fwd = makeSquare(f, nr)
                    if (squares[fwd] == '\u0000') {
                        addPawnMove(sq, fwd, nr == promoRank, out)
                        if (r == startRank) {
                            val fwd2 = makeSquare(f, r + 2 * dir)
                            if (squares[fwd2] == '\u0000') {
                                out.add(ChessMove(sq, fwd2))
                            }
                        }
                    }
                    for (df in intArrayOf(-1, 1)) {
                        val nf = f + df
                        if (nf !in 0..7) continue
                        val targetSq = makeSquare(nf, nr)
                        val target = squares[targetSq]
                        if (target != '\u0000' && target.isUpperCase() != isWhite) {
                            addPawnMove(sq, targetSq, nr == promoRank, out)
                        } else if (targetSq == enPassantSquare) {
                            out.add(ChessMove(sq, targetSq))
                        }
                    }
                }
            }
            'n' -> {
                for ((df, dr) in KNIGHT_DELTAS) {
                    val nf = f + df
                    val nr = r + dr
                    if (nf !in 0..7 || nr !in 0..7) continue
                    val targetSq = makeSquare(nf, nr)
                    val t = squares[targetSq]
                    if (t == '\u0000' || t.isUpperCase() != isWhite) out.add(ChessMove(sq, targetSq))
                }
            }
            'b' -> addSlidingMoves(sq, f, r, isWhite, BISHOP_DIRS, out)
            'r' -> addSlidingMoves(sq, f, r, isWhite, ROOK_DIRS, out)
            'q' -> {
                addSlidingMoves(sq, f, r, isWhite, BISHOP_DIRS, out)
                addSlidingMoves(sq, f, r, isWhite, ROOK_DIRS, out)
            }
            'k' -> {
                for (dr in -1..1) {
                    for (df in -1..1) {
                        if (df == 0 && dr == 0) continue
                        val nf = f + df
                        val nr = r + dr
                        if (nf !in 0..7 || nr !in 0..7) continue
                        val targetSq = makeSquare(nf, nr)
                        val t = squares[targetSq]
                        if (t == '\u0000' || t.isUpperCase() != isWhite) out.add(ChessMove(sq, targetSq))
                    }
                }
                // Castling
                if (!isInCheck(isWhite)) {
                    if (isWhite && sq == E1) {
                        if ('K' in castling &&
                            squares[F1] == '\u0000' && squares[G1] == '\u0000' && squares[H1] == 'R' &&
                            !isSquareAttacked(F1, false) && !isSquareAttacked(G1, false)
                        ) {
                            out.add(ChessMove(E1, G1))
                        }
                        if ('Q' in castling &&
                            squares[D1] == '\u0000' && squares[C1] == '\u0000' && squares[B1] == '\u0000' && squares[A1] == 'R' &&
                            !isSquareAttacked(D1, false) && !isSquareAttacked(C1, false)
                        ) {
                            out.add(ChessMove(E1, C1))
                        }
                    } else if (!isWhite && sq == E8) {
                        if ('k' in castling &&
                            squares[F8] == '\u0000' && squares[G8] == '\u0000' && squares[H8] == 'r' &&
                            !isSquareAttacked(F8, true) && !isSquareAttacked(G8, true)
                        ) {
                            out.add(ChessMove(E8, G8))
                        }
                        if ('q' in castling &&
                            squares[D8] == '\u0000' && squares[C8] == '\u0000' && squares[B8] == '\u0000' && squares[A8] == 'r' &&
                            !isSquareAttacked(D8, true) && !isSquareAttacked(C8, true)
                        ) {
                            out.add(ChessMove(E8, C8))
                        }
                    }
                }
            }
        }
    }

    private fun addPawnMove(from: Int, to: Int, isPromo: Boolean, out: MutableList<ChessMove>) {
        if (isPromo) {
            for (p in charArrayOf('q', 'r', 'b', 'n')) {
                out.add(ChessMove(from, to, p))
            }
        } else {
            out.add(ChessMove(from, to))
        }
    }

    private fun addSlidingMoves(
        from: Int,
        startF: Int,
        startR: Int,
        isWhite: Boolean,
        dirs: Array<IntArray>,
        out: MutableList<ChessMove>
    ) {
        for ((df, dr) in dirs) {
            var f = startF + df
            var r = startR + dr
            while (f in 0..7 && r in 0..7) {
                val targetSq = makeSquare(f, r)
                val t = squares[targetSq]
                if (t == '\u0000') {
                    out.add(ChessMove(from, targetSq))
                } else {
                    if (t.isUpperCase() != isWhite) out.add(ChessMove(from, targetSq))
                    break
                }
                f += df
                r += dr
            }
        }
    }

    fun isGameOver(): Boolean = legalMoves().isEmpty()

    fun isCheckmate(): Boolean = legalMoves().isEmpty() && isInCheck(whiteToMove)

    fun isStalemate(): Boolean = legalMoves().isEmpty() && !isInCheck(whiteToMove)

    fun san(move: ChessMove): String {
        val piece = squares[move.from]
        if (piece == '\u0000') return move.uci()
        val lower = piece.lowercaseChar()
        val fromF = squareFile(move.from)
        val fromR = squareRank(move.from)
        val toF = squareFile(move.to)

        val body = StringBuilder()
        if (lower == 'k' && abs(toF - fromF) == 2) {
            body.append(if (toF == 6) "O-O" else "O-O-O")
        } else {
            val isCapture = squares[move.to] != '\u0000' ||
                (lower == 'p' && move.to == enPassantSquare && fromF != toF)

            if (lower == 'p') {
                if (isCapture) body.append(('a'.code + fromF).toChar())
            } else {
                body.append(lower.uppercaseChar())
                val peers = legalMoves().filter {
                    it.to == move.to && it.from != move.from && squares[it.from] == piece
                }
                if (peers.isNotEmpty()) {
                    val sameFile = peers.any { squareFile(it.from) == fromF }
                    val sameRank = peers.any { squareRank(it.from) == fromR }
                    if (!sameFile) {
                        body.append(('a'.code + fromF).toChar())
                    } else if (!sameRank) {
                        body.append(('1'.code + fromR).toChar())
                    } else {
                        body.append(('a'.code + fromF).toChar())
                        body.append(('1'.code + fromR).toChar())
                    }
                }
            }
            if (isCapture) body.append('x')
            body.append(squareName(move.to))
            if (move.promotion != null) {
                body.append('=').append(move.promotion.uppercaseChar())
            }
        }

        val after = applyMoveUnchecked(move)
        if (after.isInCheck(after.whiteToMove)) {
            body.append(if (after.legalMoves().isEmpty()) '#' else '+')
        }
        return body.toString()
    }

    fun copy(): ChessBoard = ChessBoard(
        squares = squares.copyOf(),
        whiteToMove = whiteToMove,
        castling = castling,
        enPassantSquare = enPassantSquare,
        halfmoveClock = halfmoveClock,
        fullmoveNumber = fullmoveNumber
    )

    companion object {
        const val STARTING_BOARD_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR"
        const val STARTING_FEN = "$STARTING_BOARD_FEN w KQkq - 0 1"

        val A1 = makeSquare(0, 0)
        val B1 = makeSquare(1, 0)
        val C1 = makeSquare(2, 0)
        val D1 = makeSquare(3, 0)
        val E1 = makeSquare(4, 0)
        val F1 = makeSquare(5, 0)
        val G1 = makeSquare(6, 0)
        val H1 = makeSquare(7, 0)

        val A8 = makeSquare(0, 7)
        val B8 = makeSquare(1, 7)
        val C8 = makeSquare(2, 7)
        val D8 = makeSquare(3, 7)
        val E8 = makeSquare(4, 7)
        val F8 = makeSquare(5, 7)
        val G8 = makeSquare(6, 7)
        val H8 = makeSquare(7, 7)

        private val KNIGHT_DELTAS = arrayOf(
            intArrayOf(1, 2), intArrayOf(2, 1), intArrayOf(2, -1), intArrayOf(1, -2),
            intArrayOf(-1, -2), intArrayOf(-2, -1), intArrayOf(-2, 1), intArrayOf(-1, 2)
        )
        private val BISHOP_DIRS = arrayOf(
            intArrayOf(1, 1), intArrayOf(1, -1), intArrayOf(-1, 1), intArrayOf(-1, -1)
        )
        private val ROOK_DIRS = arrayOf(
            intArrayOf(1, 0), intArrayOf(-1, 0), intArrayOf(0, 1), intArrayOf(0, -1)
        )

        fun fromFen(fen: String): ChessBoard {
            val parts = fen.trim().split(Regex("\\s+"))
            require(parts.isNotEmpty()) { "Empty FEN string" }
            val ranks = parts[0].split("/")
            require(ranks.size == 8) { "FEN placement must have 8 ranks" }

            val board = CharArray(64)
            for (rIdx in 0..7) {
                val rank = 7 - rIdx
                var file = 0
                for (ch in ranks[rIdx]) {
                    when {
                        ch in '1'..'8' -> file += ch - '0'
                        ch in "PNBRQKpnbrqk" -> {
                            require(file in 0..7) { "Rank overflow in FEN: ${ranks[rIdx]}" }
                            board[makeSquare(file, rank)] = ch
                            file++
                        }
                        else -> throw IllegalArgumentException("Invalid FEN char '$ch'")
                    }
                }
                require(file == 8) { "Rank width != 8 in FEN: ${ranks[rIdx]}" }
            }

            val turn = parts.getOrNull(1) ?: "w"
            require(turn == "w" || turn == "b") { "Invalid turn '$turn'" }
            val castling = parts.getOrNull(2)?.takeIf { it.isNotEmpty() } ?: "-"
            val epRaw = parts.getOrNull(3) ?: "-"
            val ep = if (epRaw == "-") -1 else (parseSquare(epRaw) ?: -1)
            val half = parts.getOrNull(4)?.toIntOrNull()?.coerceAtLeast(0) ?: 0
            val full = parts.getOrNull(5)?.toIntOrNull()?.coerceAtLeast(1) ?: 1

            return ChessBoard(
                squares = board,
                whiteToMove = turn == "w",
                castling = castling,
                enPassantSquare = ep,
                halfmoveClock = half,
                fullmoveNumber = full
            )
        }
    }
}
