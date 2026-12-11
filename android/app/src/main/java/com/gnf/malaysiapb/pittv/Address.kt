package com.gnf.malaysiapb.pittv

/**
 * Turns what the crew typed into the pit screen's URL.
 * "192.168.100.23" -> "http://192.168.100.23:3000/pitside"; a full URL is kept as typed.
 * Returns null when there is nothing usable.
 */
fun pitsideUrl(typed: String): String? {
    val text = typed.trim()
    if (text.isEmpty() || text.any { it.isWhitespace() }) return null
    val withScheme = if (text.contains("://")) text else "http://$text"
    val afterScheme = withScheme.substringAfter("://")
    val host = afterScheme.substringBefore('/').substringBefore(':')
    if (host.isEmpty()) return null
    val hostAndPort = afterScheme.substringBefore('/')
    val port = if (hostAndPort.contains(':')) "" else ":3000"
    val path = afterScheme.substringAfter('/', "")
    val scheme = withScheme.substringBefore("://")
    return "$scheme://$hostAndPort$port/" + path.ifEmpty { "pitside" }
}
