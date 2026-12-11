package com.gnf.malaysiapb.pittv

import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

/** A scoreboard laptop that answered on the network. */
data class Scoreboard(
    val ip: String,
    val host: String,
    val version: String,
    val left: String = "",
    val right: String = "",
    val source: String = "",
    val port: Int = Discovery.DEFAULT_PORT,
) {
    val base get() = "http://$ip:$port"
}

object Discovery {
    const val DEFAULT_PORT = 3000
    private const val APP = "pbresults-scoreboard"

    /**
     * Every other address in the TV's /24.
     * shortcut: a venue on a bigger network (/16) is only scanned in the TV's own /24; Type address covers the rest.
     */
    fun hostsToScan(tvIp: String): List<String> {
        val parts = tvIp.split('.')
        if (parts.size != 4 || parts.any { it.toIntOrNull() !in 0..255 }) return emptyList()
        val prefix = parts.take(3).joinToString(".")
        return (1..254).map { "$prefix.$it" }.filter { it != tvIp }
    }

    /** Reads /api/health; only this app's server counts, so a printer or router on the same port is ignored. */
    fun parseHealth(ip: String, body: String, port: Int = DEFAULT_PORT): Scoreboard? = try {
        val json = JSONObject(body)
        if (json.optString("app") != APP) null
        else Scoreboard(ip, json.optString("host").ifBlank { ip }, json.optString("appVersion"), port = port)
    } catch (_: Exception) {
        null
    }

    /** Adds the current match from /api/live, for the picker. */
    fun withMatch(server: Scoreboard, body: String?): Scoreboard = try {
        val json = JSONObject(body ?: "")
        server.copy(
            left = json.optJSONObject("displayLeftTeam")?.optString("name").orEmpty(),
            right = json.optJSONObject("displayRightTeam")?.optString("name").orEmpty(),
            source = json.optString("source"),
        )
    } catch (_: Exception) {
        server
    }

    fun get(url: String, timeoutMs: Int): String? = try {
        val connection = URL(url).openConnection() as HttpURLConnection
        connection.connectTimeout = timeoutMs
        connection.readTimeout = timeoutMs * 3
        connection.useCaches = false
        try {
            if (connection.responseCode == 200) connection.inputStream.bufferedReader().use { it.readText() } else null
        } finally {
            connection.disconnect()
        }
    } catch (_: Exception) {
        null
    }

    fun validPort(port: Int) = port in 1..65535

    fun probe(ip: String, port: Int, timeoutMs: Int = 700): Scoreboard? =
        get("http://$ip:$port/api/health", timeoutMs)?.let { parseHealth(ip, it, port) }

    fun matchOf(server: Scoreboard): Scoreboard = withMatch(server, get("${server.base}/api/live", 1500))

    /** Pit colours set on the laptop (Settings → Pit TV), or null if unreadable. */
    fun pitColors(server: Scoreboard): Pair<String, String>? = try {
        val json = JSONObject(get("${server.base}/api/settings", 1500) ?: "")
        val left = json.optString("pitsideLeftColor"); val right = json.optString("pitsideRightColor")
        if (left.matches(HEX) && right.matches(HEX)) left to right else null
    } catch (_: Exception) {
        null
    }

    private val HEX = Regex("^#[0-9a-fA-F]{6}$")

    /** One scan of the /24 on one port. Call [cancel] to stop early; results come back on the calling thread's callbacks via [post]. */
    class Scan(
        private val hosts: List<String>,
        private val port: Int,
        private val onProgress: (checked: Int) -> Unit,
        private val onDone: (List<Scoreboard>) -> Unit,
    ) {
        private val cancelled = AtomicBoolean(false)
        private val pool = Executors.newFixedThreadPool(48)

        fun start() {
            Thread {
                val checked = AtomicInteger()
                val tasks = hosts.map { ip ->
                    Callable {
                        val found = if (cancelled.get()) null else probe(ip, port)
                        onProgress(checked.incrementAndGet())
                        found
                    }
                }
                val found = try {
                    pool.invokeAll(tasks).mapNotNull { runCatching { it.get() }.getOrNull() }
                } catch (_: InterruptedException) {
                    emptyList()
                } finally {
                    pool.shutdownNow()
                }
                if (!cancelled.get()) onDone(found.map { matchOf(it) }.sortedBy { it.host.lowercase() })
            }.start()
        }

        fun cancel() {
            cancelled.set(true)
            pool.shutdownNow()
        }
    }
}
