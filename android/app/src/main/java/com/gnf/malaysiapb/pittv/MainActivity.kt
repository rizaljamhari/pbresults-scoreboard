package com.gnf.malaysiapb.pittv

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.graphics.Color
import android.graphics.Typeface
import android.net.ConnectivityManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.WindowInsets
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.TextView
import org.json.JSONArray
import org.json.JSONObject
import java.net.Inet4Address

/**
 * Finds the scoreboard laptop on the network and shows its pit screen.
 *
 * Two WebViews: [shell] draws the app's own screens from assets/shell (and is the only one with the PitTv bridge);
 * [pit] shows the laptop's /pitside page and never gets a bridge, so the network page can't call app code.
 */
class MainActivity : Activity() {
    private val prefs by lazy { getSharedPreferences("pit-tv", Context.MODE_PRIVATE) }
    private val main = Handler(Looper.getMainLooper())

    private lateinit var pit: WebView
    private lateinit var shell: WebView
    private lateinit var diag: TextView

    private var screen = "launch"
    private var shellReady = false
    private var server: Scoreboard? = null
    private var servers = emptyList<Scoreboard>()
    private var scan: Discovery.Scan? = null
    private var scanChecked = 0
    private var scanTotal = 0
    private var scanRange = ""
    private var lostHost: String? = null
    private var typed: String? = null
    private var typeError: String? = null
    private var typedPortValue = Discovery.DEFAULT_PORT
    private var retryIn = 0
    private var misses = 0
    private var pitUrl: String? = null

    /** The port of the last scoreboard that answered; scans use it, so a crew that changed PORT types it once. */
    private val port get() = prefs.getInt("port", Discovery.DEFAULT_PORT)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG) // chrome://inspect on test builds
        val root = FrameLayout(this).apply { setBackgroundColor(Color.parseColor("#07090d")) }
        pit = pitWebView().apply { visibility = View.GONE }
        shell = shellWebView()
        diag = TextView(this).apply {
            textSize = 15f
            setTextColor(Color.WHITE)
            typeface = Typeface.MONOSPACE
            setBackgroundColor(0xD0000000.toInt())
            setPadding(dp(16), dp(12), dp(16), dp(12))
            visibility = View.GONE
        }
        root.addView(pit, FrameLayout.LayoutParams(-1, -1))
        root.addView(shell, FrameLayout.LayoutParams(-1, -1))
        root.addView(diag, FrameLayout.LayoutParams(-2, -2, Gravity.TOP or Gravity.START).apply { setMargins(dp(24), dp(24), 0, 0) })
        setContentView(root)
        launch()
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

    // ---------- Flow ----------

    /** The splash shows while the app tries last time's laptop; at least [SPLASH_MS] so the credits can be read. */
    private fun launch() {
        screen = "launch"
        render()
        val started = SystemClock.uptimeMillis()
        val lastIp = prefs.getString("ip", null)
        background {
            val found = lastIp?.let { Discovery.probe(it, port, 1500) }
            val wait = (SPLASH_MS - (SystemClock.uptimeMillis() - started)).coerceAtLeast(0)
            main.postDelayed({ if (found != null) connect(found) else startScan(choose = false) }, wait)
        }
    }

    private fun startScan(choose: Boolean) {
        stopTimers()
        scan?.cancel()
        val tvIp = tvAddress()
        val hosts = tvIp?.let { Discovery.hostsToScan(it) }.orEmpty()
        if (hosts.isEmpty()) return notFound()
        scanChecked = 0
        scanTotal = hosts.size
        scanRange = tvIp!!.substringBeforeLast('.') + ".1 – 254 · port $port"
        screen = "searching"
        showShell()
        scan = Discovery.Scan(
            hosts,
            port,
            onProgress = { n -> if (n % 8 == 0 || n == hosts.size) main.post { if (screen == "searching") { scanChecked = n; render() } } },
            onDone = { found -> main.post { scanDone(found, choose) } },
        ).also { it.start() }
    }

    private fun scanDone(found: List<Scoreboard>, choose: Boolean) {
        if (screen != "searching") return
        servers = found
        val wanted = lostHost ?: prefs.getString("host", null)
        val same = found.firstOrNull { it.host == wanted }
        when {
            found.isEmpty() -> notFound()
            !choose && same != null -> connect(same)
            !choose && found.size == 1 -> connect(found[0])
            else -> { screen = "picker"; showShell() }
        }
    }

    private fun notFound() {
        screen = "notfound"
        retryIn = RETRY_S
        showShell()
        main.postDelayed(countdown, 1_000)
    }

    private val countdown: Runnable = object : Runnable {
        override fun run() {
            if (screen != "notfound") return
            retryIn -= 1
            if (retryIn <= 0) startScan(choose = false) else { render(); main.postDelayed(this, 1_000) }
        }
    }

    private fun connect(found: Scoreboard) {
        stopTimers()
        scan?.cancel()
        server = found
        lostHost = null
        typed = null
        prefs.edit().putString("ip", found.ip).putString("host", found.host).putInt("port", found.port).apply()
        screen = "found"
        showShell()
        background {
            Discovery.pitColors(found)?.let { (left, right) ->
                prefs.edit().putString("left", left).putString("right", right).apply()
            }
        }
        main.postDelayed({ if (screen == "found") showPit() }, FOUND_MS)
    }

    private fun showPit() {
        val target = server ?: return
        val url = "${target.base}/pitside"
        screen = "pit"
        if (pitUrl != url) {
            pitUrl = url
            pit.loadUrl(url)
        }
        pit.visibility = View.VISIBLE
        shell.visibility = View.GONE
        diag.visibility = if (prefs.getBoolean("diag", false)) View.VISIBLE else View.GONE
        misses = 0
        main.removeCallbacks(watchdog)
        main.postDelayed(watchdog, WATCH_MS)
        main.removeCallbacks(diagTick)
        main.post(diagTick)
    }

    /** Checks the laptop every 10 s; three misses in a row and the app goes looking for it again. */
    private val watchdog: Runnable = object : Runnable {
        override fun run() {
            val target = server ?: return
            if (screen != "pit" && screen != "menu") return
            background {
                val ok = Discovery.probe(target.ip, target.port, 2000) != null
                main.post {
                    if (screen != "pit" && screen != "menu") return@post
                    misses = if (ok) 0 else misses + 1
                    if (misses >= MISSES) lost() else main.postDelayed(this, WATCH_MS)
                }
            }
        }
    }

    private fun lost() {
        lostHost = server?.host
        pitUrl = null
        pit.loadUrl("about:blank") // never leave stale scores on screen
        pit.visibility = View.GONE
        startScan(choose = false)
    }

    private fun openMenu() {
        screen = "menu"
        showShell()
    }

    private fun closeMenu() {
        if (server != null) showPit()
    }

    private fun openType() {
        stopTimers()
        scan?.cancel()
        typed = server?.ip ?: prefs.getString("ip", null) ?: tvAddress()
        typedPortValue = server?.port ?: port
        typeError = null
        screen = "type"
        showShell()
    }

    private fun connectTyped(ip: String, typedPort: Int) {
        typed = ip
        typedPortValue = typedPort
        typeError = null
        if (!Discovery.validPort(typedPort)) {
            typeError = "The port must be between 1 and 65535"
            return render()
        }
        background {
            val found = Discovery.probe(ip, typedPort, 2500)?.let { Discovery.matchOf(it) }
            main.post {
                if (screen != "type") return@post
                if (found != null) connect(found) else {
                    typeError = "No scoreboard answered at $ip:$typedPort"
                    render()
                }
            }
        }
    }

    private fun stopTimers() {
        main.removeCallbacks(countdown)
        main.removeCallbacks(watchdog)
    }

    // ---------- Shell page ----------

    private fun showShell() {
        shell.visibility = View.VISIBLE
        if (screen != "menu") {
            pit.visibility = View.GONE
            diag.visibility = View.GONE
        }
        shell.requestFocus()
        render()
    }

    private fun render() {
        if (!shellReady) return
        val colors = JSONObject()
            .put("left", prefs.getString("left", null) ?: JSONObject.NULL)
            .put("right", prefs.getString("right", null) ?: JSONObject.NULL)
        val state = JSONObject()
            .put("screen", screen)
            .put("tv", JSONObject().put("name", Build.MODEL).put("ip", tvAddress() ?: JSONObject.NULL))
            .put("scan", JSONObject().put("checked", scanChecked).put("total", scanTotal).put("range", scanRange))
            .put("last", prefs.getString("host", null) ?: JSONObject.NULL)
            .put("lost", lostHost ?: JSONObject.NULL)
            .put("servers", JSONArray(servers.map { it.toJson() }))
            .put("server", server?.toJson() ?: JSONObject.NULL)
            .put("retryIn", retryIn)
            .put("typed", typed ?: JSONObject.NULL)
            .put("port", typedPortValue)
            .put("error", typeError ?: JSONObject.NULL)
            .put("diag", prefs.getBoolean("diag", false))
            .put("version", BuildConfig.VERSION_NAME)
            .put("colors", colors)
        shell.evaluateJavascript("render($state)", null)
    }

    private fun Scoreboard.toJson() = JSONObject()
        .put("ip", ip).put("port", port).put("host", host).put("version", version)
        .put("left", left).put("right", right).put("source", source)

    /** Messages from the shell page. Runs on a WebView thread, so everything hops to the main thread. */
    private inner class Bridge {
        @JavascriptInterface
        fun post(raw: String) {
            main.post {
                val msg = runCatching { JSONObject(raw) }.getOrNull() ?: return@post
                val ip = msg.optString("ip")
                when (msg.optString("do")) {
                    "ready" -> { shellReady = true; render() }
                    "connect" -> if (msg.optBoolean("typed")) connectTyped(ip, msg.optInt("port", port)) else servers.firstOrNull { it.ip == ip }?.let { connect(it) }
                    "rescan" -> { lostHost = null; startScan(choose = false) }
                    "choose" -> startScan(choose = true)
                    "type" -> openType()
                    "closeMenu" -> closeMenu()
                    "reload" -> { pit.reload(); closeMenu() }
                    "diag" -> {
                        prefs.edit().putBoolean("diag", !prefs.getBoolean("diag", false)).apply()
                        render()
                    }
                }
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled", "JavascriptInterface")
    private fun shellWebView() = WebView(this).apply {
        settings.javaScriptEnabled = true
        setBackgroundColor(Color.TRANSPARENT)
        isFocusable = true
        isFocusableInTouchMode = true
        addJavascriptInterface(Bridge(), "PitTv")
        webViewClient = object : WebViewClient() {
            // The shell only ever shows its own bundled page.
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true
        }
        loadUrl("file:///android_asset/shell/index.html")
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun pitWebView() = WebView(this).apply {
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.mediaPlaybackRequiresUserGesture = false
        setBackgroundColor(Color.BLACK)
        isFocusable = false // keys go to the activity: OK opens the menu
        webViewClient = object : WebViewClient() {
            override fun onPageFinished(view: WebView, loaded: String) {
                view.evaluateJavascript(FPS_PROBE, null)
            }

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame && (screen == "pit" || screen == "menu")) lost()
            }
        }
    }

    // ---------- Remote control ----------

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (event.keyCode == KeyEvent.KEYCODE_BACK) {
            // Hold BACK (about a second) to exit; a short press only closes the menu or the address screen.
            if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount >= EXIT_REPEATS) finish()
            if (event.action == KeyEvent.ACTION_UP && !event.isCanceled && event.repeatCount == 0) {
                when (screen) {
                    "menu" -> closeMenu()
                    "type" -> if (server != null && lostHost == null) openMenu() else startScan(choose = false)
                }
            }
            return true
        }
        if (screen == "pit") {
            when (event.keyCode) {
                KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_MENU -> {
                    if (event.action == KeyEvent.ACTION_UP) openMenu()
                    return true
                }
            }
        }
        return super.dispatchKeyEvent(event)
    }

    // ---------- Diagnostics ----------

    private val diagTick: Runnable = object : Runnable {
        override fun run() {
            if (screen != "pit" && screen != "menu") return
            val show = prefs.getBoolean("diag", false)
            diag.visibility = if (show) View.VISIBLE else View.GONE
            if (show) pit.evaluateJavascript("JSON.stringify(window.__pitDiag || null)") { raw -> diag.text = diagnostics(raw) }
            main.postDelayed(this, 1_000)
        }
    }

    private fun diagnostics(raw: String?): String {
        val page = try {
            (org.json.JSONTokener(raw ?: "null").nextValue() as? String)?.let { JSONObject(it) }
        } catch (_: Exception) {
            null
        }
        val frames = page?.optInt("frames") ?: 0
        val drops = page?.optInt("drops") ?: 0
        val metrics = resources.displayMetrics
        return listOf(
            "${Build.MANUFACTURER} ${Build.MODEL} · Android ${Build.VERSION.RELEASE}",
            "WebView ${webViewVersion()}",
            "Screen ${metrics.widthPixels}×${metrics.heightPixels} px · density ${metrics.density}",
            "Page ${page?.optString("view") ?: "-"}",
            "Frame rate ${page?.optInt("fps") ?: 0} fps · slow frames ${if (frames > 0) "%.1f%%".format(drops * 100.0 / frames) else "-"}",
            "${server?.host} · $pitUrl",
            "Pit TV ${BuildConfig.VERSION_NAME}",
        ).joinToString("\n")
    }

    private fun webViewVersion(): String =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) WebView.getCurrentWebViewPackage()?.versionName ?: "unknown" else "unknown (Android 7)"

    // ---------- Helpers ----------

    private fun tvAddress(): String? {
        val connectivity = getSystemService(ConnectivityManager::class.java) ?: return null
        val network = connectivity.activeNetwork ?: return null
        return connectivity.getLinkProperties(network)?.linkAddresses
            ?.map { it.address }
            ?.firstOrNull { it is Inet4Address && !it.isLoopbackAddress }
            ?.hostAddress
    }

    private fun background(work: () -> Unit) = Thread(work).start()

    override fun onResume() {
        super.onResume()
        pit.onResume()
        shell.onResume()
    }

    override fun onPause() {
        pit.onPause()
        shell.onPause()
        super.onPause()
    }

    override fun onDestroy() {
        main.removeCallbacksAndMessages(null)
        scan?.cancel()
        pit.destroy()
        shell.destroy()
        super.onDestroy()
    }

    private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()

    companion object {
        private const val SPLASH_MS = 1_800L
        private const val FOUND_MS = 1_200L
        private const val WATCH_MS = 10_000L
        private const val MISSES = 3
        private const val RETRY_S = 5
        private const val EXIT_REPEATS = 15

        /** Counts animation frames in the pit page; a frame over 25 ms (1.5× a 60 Hz frame) counts as slow. */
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
