package com.gnf.malaysiapb.pittv

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DiscoveryTest {
    @Test fun scansTheRestOfTheSlash24() {
        val hosts = Discovery.hostsToScan("192.168.100.41")
        assertEquals(253, hosts.size)
        assertEquals("192.168.100.1", hosts.first())
        assertEquals("192.168.100.254", hosts.last())
        assertTrue("192.168.100.41" !in hosts)
    }

    @Test fun noAddressNoScan() {
        assertTrue(Discovery.hostsToScan("").isEmpty())
        assertTrue(Discovery.hostsToScan("fe80::1").isEmpty())
    }

    @Test fun onlyOurServerCounts() {
        val ours = """{"app":"pbresults-scoreboard","host":"MEDIA-LAPTOP","appVersion":"2.6.0","status":"ok"}"""
        assertEquals(Scoreboard("10.0.0.5", "MEDIA-LAPTOP", "2.6.0"), Discovery.parseHealth("10.0.0.5", ours))
        assertNull(Discovery.parseHealth("10.0.0.5", """{"status":"ok"}"""))
        assertNull(Discovery.parseHealth("10.0.0.5", "<html>router</html>"))
    }

    @Test fun olderServerWithoutHostShowsItsAddress() {
        val body = """{"app":"pbresults-scoreboard","appVersion":"2.6.0"}"""
        assertEquals("10.0.0.5", Discovery.parseHealth("10.0.0.5", body)?.host)
    }

    @Test fun readsTheCurrentMatch() {
        val live = """{"source":"pbresults","displayLeftTeam":{"name":"FIVESTAR","score":1},"displayRightTeam":{"name":"CAMPCARN","score":0}}"""
        val server = Discovery.withMatch(Scoreboard("10.0.0.5", "L", "2.6.0"), live)
        assertEquals("FIVESTAR", server.left)
        assertEquals("CAMPCARN", server.right)
        assertEquals("pbresults", server.source)
        assertEquals(Scoreboard("10.0.0.5", "L", "2.6.0"), Discovery.withMatch(Scoreboard("10.0.0.5", "L", "2.6.0"), null))
    }
}
