package com.chessmate.analyzer.config

import android.content.Context
import org.json.JSONObject

data class BoardRegion(
    val left: Int = 0,
    val top: Int = 0,
    val width: Int = 0,
    val height: Int = 0
) {
    fun isValid(): Boolean = width >= 64 && height >= 64

    fun normalized(): BoardRegion = BoardRegion(
        left = left.coerceAtLeast(0),
        top = top.coerceAtLeast(0),
        width = width.coerceAtLeast(0),
        height = height.coerceAtLeast(0)
    )

    fun formatLabel(): String {
        if (!isValid()) return "Board Region: Not selected"
        return "Board Region: ${width}×${height} px at ($left, $top)"
    }
}

data class AppConfig(
    val boardRegion: BoardRegion = BoardRegion(),
    val orientation: String = "white", // "white" | "black"
    val sideToPlay: String = "auto",   // "auto" | "w" | "b"
    val limitMode: String = "time",    // "time" | "depth"
    val timeLimitSec: Double = 0.3,
    val depthLimit: Int = 14,
    val multiPv: Int = 2,
    val matchThreshold: Double = 0.72,
    val frameDiffThreshold: Double = 2.5,
    val pollIntervalMs: Long = 250L,
    val showOverlay: Boolean = true,
    val showFloatingPill: Boolean = true
) {
    fun normalized(): AppConfig {
        val normOrient = if (orientation.lowercase() == "black") "black" else "white"
        val normTurn = sideToPlay.lowercase().let { if (it in setOf("auto", "w", "b")) it else "auto" }
        val normMode = if (limitMode.lowercase() == "depth") "depth" else "time"
        return copy(
            boardRegion = boardRegion.normalized(),
            orientation = normOrient,
            sideToPlay = normTurn,
            limitMode = normMode,
            timeLimitSec = timeLimitSec.coerceIn(0.05, 30.0),
            depthLimit = depthLimit.coerceIn(1, 30),
            multiPv = multiPv.coerceIn(1, 5),
            matchThreshold = matchThreshold.coerceIn(0.1, 0.99),
            frameDiffThreshold = frameDiffThreshold.coerceIn(0.0, 50.0),
            pollIntervalMs = pollIntervalMs.coerceIn(80L, 2000L)
        )
    }

    fun toJsonString(): String {
        val n = normalized()
        val reg = JSONObject()
            .put("left", n.boardRegion.left)
            .put("top", n.boardRegion.top)
            .put("width", n.boardRegion.width)
            .put("height", n.boardRegion.height)

        return JSONObject()
            .put("board_region", reg)
            .put("orientation", n.orientation)
            .put("side_to_play", n.sideToPlay)
            .put("limit_mode", n.limitMode)
            .put("time_limit_sec", n.timeLimitSec)
            .put("depth_limit", n.depthLimit)
            .put("multipv", n.multiPv)
            .put("match_threshold", n.matchThreshold)
            .put("frame_diff_threshold", n.frameDiffThreshold)
            .put("poll_interval_ms", n.pollIntervalMs)
            .put("show_overlay", n.showOverlay)
            .put("show_floating_pill", n.showFloatingPill)
            .toString()
    }

    companion object {
        fun fromJsonString(raw: String?): AppConfig {
            if (raw.isNullOrBlank()) return AppConfig()
            return try {
                val obj = JSONObject(raw)
                val reg = obj.optJSONObject("board_region")
                val region = if (reg != null) {
                    BoardRegion(
                        left = reg.optInt("left", 0),
                        top = reg.optInt("top", 0),
                        width = reg.optInt("width", 0),
                        height = reg.optInt("height", 0)
                    )
                } else {
                    BoardRegion()
                }
                AppConfig(
                    boardRegion = region,
                    orientation = obj.optString("orientation", "white"),
                    sideToPlay = obj.optString("side_to_play", "auto"),
                    limitMode = obj.optString("limit_mode", "time"),
                    timeLimitSec = obj.optDouble("time_limit_sec", 0.3),
                    depthLimit = obj.optInt("depth_limit", 14),
                    multiPv = obj.optInt("multipv", 2),
                    matchThreshold = obj.optDouble("match_threshold", 0.72),
                    frameDiffThreshold = obj.optDouble("frame_diff_threshold", 2.5),
                    pollIntervalMs = obj.optLong("poll_interval_ms", 250L),
                    showOverlay = obj.optBoolean("show_overlay", true),
                    showFloatingPill = obj.optBoolean("show_floating_pill", true)
                ).normalized()
            } catch (_: Exception) {
                AppConfig()
            }
        }
    }
}

class ConfigStore(context: Context) {
    private val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    fun load(): AppConfig = AppConfig.fromJsonString(prefs.getString(KEY_CONFIG, null))

    fun save(config: AppConfig) {
        prefs.edit().putString(KEY_CONFIG, config.normalized().toJsonString()).apply()
    }

    companion object {
        private const val PREFS_NAME = "chessmate_config"
        private const val KEY_CONFIG = "app_config_json"
    }
}
