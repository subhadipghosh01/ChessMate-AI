package com.chessmate.analyzer.vision

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import java.io.File
import java.io.FileOutputStream

/** Android Bitmap <-> ImageBuffer helpers and template PNG persistence. */
object TemplateStorage {
    private const val DIR_NAME = "templates"

    fun templatesDir(context: Context): File = File(context.filesDir, DIR_NAME)

    fun bitmapToBuffer(bitmap: Bitmap): ImageBuffer {
        val w = bitmap.width
        val h = bitmap.height
        val pixels = IntArray(w * h)
        bitmap.getPixels(pixels, 0, w, 0, 0, w, h)
        return ImageBuffer(w, h, pixels)
    }

    fun bufferToBitmap(buffer: ImageBuffer): Bitmap {
        return Bitmap.createBitmap(buffer.pixels, buffer.width, buffer.height, Bitmap.Config.ARGB_8888)
    }

    fun saveTemplates(context: Context, templates: Map<String, ImageBuffer>): Int {
        val dir = templatesDir(context)
        if (!dir.exists()) dir.mkdirs()
        // Clear old template files before saving new theme
        dir.listFiles()?.forEach { if (it.isFile && it.extension == "png") it.delete() }

        var count = 0
        for ((name, img) in templates) {
            val outFile = File(dir, name)
            val bmp = bufferToBitmap(img)
            FileOutputStream(outFile).use { fos ->
                bmp.compress(Bitmap.CompressFormat.PNG, 100, fos)
            }
            bmp.recycle()
            count++
        }
        return count
    }

    fun loadTemplates(context: Context): Map<String, ImageBuffer> {
        val dir = templatesDir(context)
        if (!dir.isDirectory) return emptyMap()
        val map = LinkedHashMap<String, ImageBuffer>()
        dir.listFiles()?.filter { it.isFile && it.extension == "png" }?.sortedBy { it.name }?.forEach { file ->
            val bmp = BitmapFactory.decodeFile(file.absolutePath)
            if (bmp != null) {
                map[file.name] = bitmapToBuffer(bmp)
                bmp.recycle()
            }
        }
        return map
    }
}
