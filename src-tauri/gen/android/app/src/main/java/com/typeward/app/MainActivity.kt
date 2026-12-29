package com.typeward.app

import android.content.Intent
import android.content.res.Configuration
import android.os.Bundle
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
  private var webView: WebView? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    // Android repeats the old intent when it brings the app back after a restart
    // or from the recent apps. A file opened yesterday would be offered again.
    val fromHistory = intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0
    if (savedInstanceState != null || fromHistory) intent = Intent(Intent.ACTION_MAIN)
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    // The page paints under the gesture bar itself. Without this the system
    // covers the strip with its own scrim, in the wrong color.
    window.isNavigationBarContrastEnforced = false
  }

  override fun onWebViewCreate(webView: WebView) {
    this.webView = webView
    webView.addJavascriptInterface(Shell(), "TypewardShell")
    makeRoomForKeyboard(webView)
  }

  /**
   * A WebView follows a new display size by itself, but it reads the system's
   * font size only once, when it is made. The calculation is the one it uses.
   */
  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    val webView = webView ?: return
    val zoom = (newConfig.fontScale * 100).toInt()
    if (webView.settings.textZoom == zoom) return
    webView.settings.textZoom = zoom
    // The page keeps its size, so nothing else tells the editor to measure its
    // lines again.
    webView.evaluateJavascript("window.dispatchEvent(new Event('resize'))", null)
  }

  /**
   * An edge-to-edge WebView keeps its size when the keyboard opens and scrolls
   * the page instead, which hides the lower half of an editor that fills the
   * screen. So the WebView is made smaller here, and never learns why; the page
   * is told, because it cannot tell a keyboard from a smaller window.
   */
  private fun makeRoomForKeyboard(webView: WebView) {
    var open = false
    val content = findViewById<View>(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
      val keyboard = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
      view.setPadding(0, 0, 0, keyboard)
      // Lower than that is the toolbar a hardware keyboard brings up.
      val now = keyboard > 100 * resources.displayMetrics.density
      if (now != open) {
        open = now
        webView.evaluateJavascript(
          "window.dispatchEvent(new CustomEvent('typeward:keyboard', { detail: $now }))",
          null
        )
      }
      if (keyboard == 0) return@setOnApplyWindowInsetsListener insets
      val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
      WindowInsetsCompat.Builder(insets)
        .setInsets(WindowInsetsCompat.Type.ime(), Insets.NONE)
        .setInsets(
          WindowInsetsCompat.Type.systemBars(),
          Insets.of(bars.left, bars.top, bars.right, 0)
        )
        .build()
    }
  }

  /** What the page may ask of the activity. Its methods run on a WebView thread. */
  private inner class Shell {
    @JavascriptInterface
    fun setDarkBars(dark: Boolean) = runOnUiThread {
      val bars = WindowCompat.getInsetsController(window, window.decorView)
      bars.isAppearanceLightStatusBars = !dark
      bars.isAppearanceLightNavigationBars = !dark
    }

    /** Leaves the app the way the system's own back gesture does. */
    @JavascriptInterface
    fun leave() = runOnUiThread { moveTaskToBack(true) }
  }
}
