
package com.chessmate.ai

import android.app.Activity
import android.os.Bundle
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import android.view.Gravity
import android.view.ViewGroup

class MainActivity : Activity() {

    private lateinit var statusText: TextView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(40, 40, 40, 40)
        }

        val title = TextView(this).apply {
            text = "ChessMate AI"
            textSize = 30f
            gravity = Gravity.CENTER
        }

        statusText = TextView(this).apply {
            text = "Your chess companion is ready."
            textSize = 16f
            gravity = Gravity.CENTER
            setPadding(0, 30, 0, 30)
        }

        val permissionButton = Button(this).apply {
            text = "Enable Floating Window"
            setOnClickListener {
                requestOverlayPermission()
            }
        }

        val info = TextView(this).apply {
            text = "Chessboard recognition and training analysis coming soon."
            textSize = 14f
            gravity = Gravity.CENTER
            setPadding(0, 25, 0, 0)
        }

        layout.addView(title)
        layout.addView(statusText)
        layout.addView(
            permissionButton,
            LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
        )
        layout.addView(info)

        setContentView(layout)
    }

    private fun requestOverlayPermission() {
        if (Settings.canDrawOverlays(this)) {
            statusText.text = "Floating window permission granted!"
        } else {
            val intent = Intent(
                Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                Uri.parse("package:$packageName")
            )
            startActivity(intent)
        }
    }

    override fun onResume() {
        super.onResume()

        if (::statusText.isInitialized &&
            Settings.canDrawOverlays(this)
        ) {
            statusText.text = "Floating window permission granted!"
        }
    }
}
