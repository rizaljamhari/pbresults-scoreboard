package com.gnf.malaysiapb.pittv

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.graphics.Color
import android.graphics.Typeface
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.WindowInsets
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import org.json.JSONObject

/**
 * Phase 1 test build: type the laptop's address once, then the pit screen runs full screen and awake.
 * OK on the remote shows diagnostics (WebView version, frame rate); BACK returns to the address screen.
 */
class MainActivity : Activity() {
    private val prefs by lazy { getSharedPreferences("pit-tv", Context.MODE_PRIVATE) }
    private val main = Handler(Looper.getMainLooper())
    private var webView: WebView? = null
    private var diag: TextView? = null
    private var status: TextView? = null
    private var url: String? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        val saved = prefs.getString("url", null)
        if (saved == null) showSetup("") else showPit(saved)
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) hideSystemBars()
    }

    @Suppress("DEPRECATION")
    private fun hideSystemBars() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            window.insetsController?.hide(WindowInsets.Type.systemBars())
        } else {
            window.decorView.systemUiVisibility = View.SYSTEM_UI_FLAG_FULLSCREEN or
                View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
        }
    }

    // ---------- Address screen ----------

    private fun showSetup(current: String) {
        teardownWebView()
        val column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setBackgroundColor(GROUND)
            setPadding(dp(48), dp(32), dp(48), dp(32))
        }
        column.addView(label("PIT TV", 40f, Color.WHITE, bold = true))
        column.addView(label("Type the scoreboard laptop's address", 18f, DIM).apply { setPadding(0, dp(8), 0, dp(20)) })
        val input = EditText(this).apply {
            setText(current.removePrefix("http://").removeSuffix(":3000/pitside"))
            hint = "192.168.100.23"
            textSize = 24f
            setTextColor(Color.WHITE)
            setHintTextColor(DIM)
            setSingleLine()
            imeOptions = EditorInfo.IME_ACTION_GO
            gravity = Gravity.CENTER
        }
        val error = label("", 16f, ERROR)
        val connect = Button(this).apply { text = "Connect"; textSize = 20f }
        val go = {
            val next = pitsideUrl(input.text.toString())
            if (next == null) {
                error.text = "That isn't an address. Example: 192.168.100.23"
            } else {
                prefs.edit().putString("url", next).apply()
                showPit(next)
            }
        }
        connect.setOnClickListener { go() }
        input.setOnEditorActionListener { _, _, _ -> go(); true }
        column.addView(input, LinearLayout.LayoutParams(dp(420), LinearLayout.LayoutParams.WRAP_CONTENT))
        column.addView(error)
        column.addView(connect)
        column.addView(label("It's under Pit TV on the laptop's Operations page. Test build $VERSION", 14f, DIM).apply { setPadding(0, dp(24), 0, 0) })
        setContentView(column)
        input.requestFocus()
    }

    // ---------- Pit screen ----------

    @SuppressLint("SetJavaScriptEnabled")
    private fun showPit(target: String) {
        url = target
        val root = FrameLayout(this).apply { setBackgroundColor(Color.BLACK) }
        val web = WebView(this).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.mediaPlaybackRequiresUserGesture = false
            setBackgroundColor(Color.BLACK)
            isFocusable = false // keys go to the activity: OK toggles diagnostics
            webViewClient = object : WebViewClient() {
                override fun onPageFinished(view: WebView, loaded: String) {
                    status?.visibility = View.GONE
                    view.evaluateJavascript(FPS_PROBE, null)
                }

                override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                    if (request.isForMainFrame) failed("${error.description}")
                }
            }
        }
        val overlay = label("", 15f, Color.WHITE).apply {
            typeface = Typeface.MONOSPACE
            gravity = Gravity.START
            setBackgroundColor(0xD0000000.toInt())
            setPadding(dp(16), dp(12), dp(16), dp(12))
            visibility = if (prefs.getBoolean("diag", false)) View.VISIBLE else View.GONE
        }
        val message = label("", 20f, Color.WHITE).apply { setBackgroundColor(GROUND); visibility = View.GONE }
        root.addView(web, FrameLayout.LayoutParams(-1, -1))
        root.addView(message, FrameLayout.LayoutParams(-1, -1))
        root.addView(overlay, FrameLayout.LayoutParams(-2, -2).apply { setMargins(dp(24), dp(24), 0, 0) })
        setContentView(root)
        webView = web
        diag = overlay
        status = message
        web.loadUrl(target)
        main.post(tick)
    }

    private fun failed(reason: String) {
        status?.apply {
            text = "Can't reach the scoreboard at\n$url\n($reason)\n\nTrying again in 5 s · BACK to change the address"
            visibility = View.VISIBLE
        }
        main.removeCallbacks(retry)
        main.postDelayed(retry, 5_000)
    }

    private val retry = Runnable { url?.let { webView?.loadUrl(it) } }

    /** Refreshes the diagnostics once a second while they're visible. */
    private val tick: Runnable = object : Runnable {
        override fun run() {
            val web = webView ?: return
            val box = diag
            if (box != null && box.visibility == View.VISIBLE) {
                web.evaluateJavascript("JSON.stringify(window.__pitDiag || null)") { raw -> box.text = diagnostics(raw) }
            }
            main.postDelayed(this, 1_000)
        }
    }

    private fun diagnostics(raw: String?): String {
        val page = try {
            // evaluateJavascript returns the JSON string itself JSON-encoded
            val inner = org.json.JSONTokener(raw ?: "null").nextValue() as? String
            inner?.let { JSONObject(it) }
        } catch (_: Exception) {
            null
        }
        val fps = page?.optInt("fps") ?: 0
        val frames = page?.optInt("frames") ?: 0
        val drops = page?.optInt("drops") ?: 0
        val dropPct = if (frames > 0) "%.1f%%".format(drops * 100.0 / frames) else "-"
        val metrics = resources.displayMetrics
        return listOf(
            "${Build.MANUFACTURER} ${Build.MODEL} · Android ${Build.VERSION.RELEASE}",
            "WebView ${webViewVersion()}",
            "Screen ${metrics.widthPixels}×${metrics.heightPixels} px · density ${metrics.density}",
            "Page ${page?.optString("view") ?: "-"}",
            "Frame rate $fps fps · slow frames $dropPct",
            "$url",
            "Pit TV $VERSION · OK hides this",
        ).joinToString("\n")
    }

    private fun webViewVersion(): String =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) WebView.getCurrentWebViewPackage()?.versionName ?: "unknown" else "unknown (Android 7)"

    // ---------- Remote control ----------

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (webView == null || event.action != KeyEvent.ACTION_UP) return super.dispatchKeyEvent(event)
        when (event.keyCode) {
            KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_MENU -> {
                val box = diag ?: return true
                val show = box.visibility != View.VISIBLE
                box.visibility = if (show) View.VISIBLE else View.GONE
                prefs.edit().putBoolean("diag", show).apply()
                return true
            }
            KeyEvent.KEYCODE_BACK -> {
                showSetup(url ?: "")
                return true
            }
        }
        return super.dispatchKeyEvent(event)
    }

    override fun onResume() {
        super.onResume()
        webView?.onResume()
    }

    override fun onPause() {
        webView?.onPause()
        super.onPause()
    }

    override fun onDestroy() {
        teardownWebView()
        super.onDestroy()
    }

    private fun teardownWebView() {
        main.removeCallbacksAndMessages(null)
        webView?.destroy()
        webView = null
        diag = null
        status = null
    }

    private fun label(text: String, size: Float, color: Int, bold: Boolean = false) = TextView(this).apply {
        this.text = text
        textSize = size
        setTextColor(color)
        gravity = Gravity.CENTER
        if (bold) typeface = Typeface.DEFAULT_BOLD
    }

    private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()

    companion object {
        private const val VERSION = BuildConfig.VERSION_NAME
        private val GROUND = Color.parseColor("#020916")
        private val DIM = Color.parseColor("#8b9ab3")
        private val ERROR = Color.parseColor("#ff5a4e")

        /** Counts animation frames in the page; a frame over 25 ms (1.5× a 60 Hz frame) counts as slow. */
        private const val FPS_PROBE = """
            (function () {
              if (window.__pitDiag) return;
              var d = window.__pitDiag = { fps: 0, frames: 0, drops: 0, view: '' };
              var count = 0, since = performance.now(), prev = since;
              function frame(t) {
                count++; d.frames++;
                if (t - prev > 25) d.drops++;
                prev = t;
                if (t - since >= 1000) {
                  d.fps = Math.round(count * 1000 / (t - since)); count = 0; since = t;
                  d.view = innerWidth + '×' + innerHeight + ' css px @' + devicePixelRatio + 'x';
                }
                requestAnimationFrame(frame);
              }
              requestAnimationFrame(frame);
            })();
        """
    }
}
