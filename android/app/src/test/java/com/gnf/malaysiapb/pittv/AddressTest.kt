package com.gnf.malaysiapb.pittv

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class AddressTest {
    @Test fun bareIpGetsPortAndPage() =
        assertEquals("http://192.168.100.23:3000/pitside", pitsideUrl(" 192.168.100.23 "))

    @Test fun keepsGivenPort() =
        assertEquals("http://192.168.100.23:3300/pitside", pitsideUrl("192.168.100.23:3300"))

    @Test fun keepsFullUrl() =
        assertEquals("http://10.0.0.5:3000/pitside?inset=3", pitsideUrl("http://10.0.0.5:3000/pitside?inset=3"))

    @Test fun rejectsNothingUsable() {
        assertNull(pitsideUrl(""))
        assertNull(pitsideUrl("192.168 .1.2"))
        assertNull(pitsideUrl("http://"))
    }
}
