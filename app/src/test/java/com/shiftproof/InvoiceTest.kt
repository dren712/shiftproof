package com.shiftproof

import org.junit.Assert.*
import org.junit.Test

class InvoiceTest {
    private val shift=Invoice("Camera","USD","30.00".toBigDecimal(),1000L,2800L,
        Mark(50.toBigDecimal(),990),Mark(60.toBigDecimal(),2790),"none")
    @Test fun halfHourAtClose() {
        assertEquals("15.00",shift.total.toPlainString())
        assertEquals("0.250000000",shift.due.toPlainString())
        assertEquals("0.300000000",shift.atOpen.toPlainString())
        assertTrue(shift.message("1".repeat(32)).endsWith("Wallet: "+"1".repeat(32)))
    }
    @Test fun rejectInvalidInput() {
        assertThrows(IllegalArgumentException::class.java) { shift.copy(job="job\nPay to: other") }
        assertThrows(IllegalArgumentException::class.java) { shift.copy(end=990) }
        assertThrows(IllegalArgumentException::class.java) { shift.copy(photoHash="123") }
        assertThrows(IllegalArgumentException::class.java) { Mark(0.toBigDecimal(),200) }
    }
    @Test fun exactAgeBoundaries() {
        assertTrue(shift.opening.validAt(1290))
        assertFalse(shift.opening.validAt(1291))
        assertThrows(IllegalArgumentException::class.java) { shift.copy(closing=Mark(60.toBigDecimal(),2499)) }
        assertThrows(IllegalArgumentException::class.java) { shift.copy(opening=Mark(50.toBigDecimal(),1031)) }
    }
    @Test fun sampleParity() {
        val example=shift.copy(start=1797099206,end=1797099700,hourly="36.00".toBigDecimal(),
            opening=Mark("57.57".toBigDecimal(),1797099206),closing=Mark("57.4".toBigDecimal(),1797099700))
        assertEquals("4.94",example.total.toPlainString())
        assertEquals("0.086062718",example.due.toPlainString())
        assertEquals("0.085808581",example.atOpen.toPlainString())
    }
}
