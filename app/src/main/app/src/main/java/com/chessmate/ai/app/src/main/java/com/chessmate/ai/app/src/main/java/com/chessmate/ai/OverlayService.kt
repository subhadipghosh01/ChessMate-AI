
package com.chessmate.ai

import android.app.Service
import android.content.Intent
import android.graphics.PixelFormat
import android.os.Build
import android.os.IBinder
import android.view.Gravity
import android.view.MotionEvent
import android.view.WindowManager
import android.widget.LinearLayout
import android.widget.TextView

class OverlayService : Service() {

    private lateinit var windowManager: WindowManager
    private var panel: LinearLayout? = null

    override fun onCreate() {
        super.onCreate()

        windowManager = getSystemService(WINDOW_SERVICE) as WindowManager

        val title = TextView(this).apply {
            text = "♟ ChessMate AI"
            textSize = 18f
            setTextColor(0xFFFFFFFF.toInt())
            setPadding(20, 16, 20, 10)
        }

        val status = TextView(this).apply {
            text = "Training & review mode ready"
            textSize = 14f
            setTextColor(0xFFE0E0E0.toInt())
            setPadding(20, 8, 20, 16)
        }

        panel = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(0xFF202A38.toInt())
            addView(title)
            addView(status)
        }

        val params = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.WRAP_CONTENT,
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O)
                WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
            else
                WindowManager.LayoutParams.TYPE_PHONE,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = 30
            y = 150
        }

        panel?.setOnTouchListener(object :
            android.view.View.OnTouchListener {

            private var initialX = 0
            private var initialY = 0
            private var touchX = 0f
            private var touchY = 0f

            override fun onTouch(
                view: android.view.View,
                event: MotionEvent
            ): Boolean {
                when (event.action) {
                    MotionEvent.ACTION_DOWN -> {
                        initialX = params.x
                        initialY = params.y
                        touchX = event.rawX
                        touchY = event.rawY
                        return true
                    }

                    MotionEvent.ACTION_MOVE -> {
                        params.x = initialX +
                            (event.rawX - touchX).toInt()
                        params.y = initialY +
                            (event.rawY - touchY).toInt()

                        windowManager.updateViewLayout(
                            panel,
                            params
                        )
                        return true
                    }
                }
                return false
            }
        })

        windowManager.addView(panel, params)
    }

    override fun onDestroy() {
        panel?.let {
            if (it.isAttachedToWindow) {
                windowManager.removeView(it)
            }
        }
        panel = null
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
