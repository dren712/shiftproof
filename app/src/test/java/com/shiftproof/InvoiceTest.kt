package com.shiftproof

import com.funkatronics.encoders.Base58
import java.math.BigDecimal
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class InvoiceTest {
    @Test fun storedNetworkOverridesReleaseDefault() {
        assertEquals("devnet", shiftCluster("devnet"))
        assertEquals("mainnet", shiftCluster("mainnet"))
        assertEquals(BuildConfig.CLUSTER, shiftCluster("unknown"))
    }

    private val wallet = Base58.encodeToString(ByteArray(32) { 3 })
    private val reference = Base58.encodeToString(ByteArray(32) { 5 })
    private val shift = Invoice(
        job = "Camera",
        currency = "USD",
        hourly = "30.00".toBigDecimal(),
        start = 1000L,
        end = 2800L,
        opening = Mark(50.toBigDecimal(), 990L),
        closing = Mark(60.toBigDecimal(), 2790L),
        photoHash = "none",
        reference = reference,
    )

    @Test fun skrSettlementIsSignedAndOnlyAvailableOnMainnet() {
        val invoice = shift.copy(skr = agreedSkrAmount("12.345678"))
        assertTrue(invoice.message(wallet, "mainnet").startsWith("Shiftproof v3\n"))
        assertTrue(invoice.message(wallet, "mainnet").contains("\nAgreed settlement: 12.345678 SKR\n"))
        assertThrows(IllegalArgumentException::class.java) { invoice.message(wallet, "devnet") }
        assertThrows(IllegalArgumentException::class.java) { invoice.solanaPayLink(wallet, "devnet") }
        assertEquals(
            "solana:$wallet?amount=12.345678&reference=$reference&spl-token=$SKR_MINT&label=Shiftproof&message=Camera",
            invoice.solanaPayLink(wallet, "mainnet"),
        )
        assertEquals(
            "solana:$wallet?amount=0.250000000&reference=$reference&label=Shiftproof&message=Camera",
            shift.solanaPayLink(wallet, "devnet"),
        )
        for (bad in listOf("0", "1e2", "1.0000001", "-1", "18446744073709.551616")) {
            assertEquals(null, agreedSkrAmount(bad))
        }
    }

    @Test fun v2TextHasExactGoldenLineOrder() {
        assertEquals(
            """
                Shiftproof v2
                Job: Camera
                Invoice ID: $reference
                Start: 1970-01-01T00:16:40Z
                End: 1970-01-01T00:46:40Z
                Hourly: USD 30.00
                Total: USD 15.00
                Pay to: $wallet
                Cluster: devnet
                Reference: $reference
                Rate source: CoinGecko API / SOL in USD; opening 1970-01-01T00:16:30Z, closing 1970-01-01T00:46:30Z
                Open: 50 @ 1970-01-01T00:16:30Z
                Due at open: 0.300000000 SOL
                Close: 60 @ 1970-01-01T00:46:30Z
                Due at close: 0.250000000 SOL
                Photo SHA256: none
                Invoice only. Not a payment.
                Wallet: $wallet
            """.trimIndent(),
            shift.message(wallet, "devnet"),
        )
    }

    @Test fun vndAndInrUseCurrencyFractionDigitsAndHalfUp() {
        val vnd = Invoice(
            job = "Camera",
            currency = "VND",
            hourly = BigDecimal("0.50"),
            start = 1000L,
            end = 4600L,
            opening = Mark(BigDecimal("100000"), 990L, "VND"),
            closing = Mark(BigDecimal("200000"), 4590L, "VND"),
            photoHash = "none",
            reference = reference,
        )
        val inr = Invoice(
            job = "Camera",
            currency = "INR",
            hourly = BigDecimal("0.01"),
            start = 1000L,
            end = 2800L,
            opening = Mark(BigDecimal("4800"), 990L, "INR"),
            closing = Mark(BigDecimal("4800"), 2790L, "INR"),
            photoHash = "none",
            reference = reference,
        )
        assertEquals("1", vnd.total.toPlainString())
        assertEquals("0.01", inr.total.toPlainString())
    }

    @Test fun lamportsAreExactlyTheNineDecimalSolDue() {
        assertEquals("250000000", shift.lamports.toString())
        assertEquals(shift.due.movePointRight(9).toBigIntegerExact(), shift.lamports)
        assertEquals(9, shift.due.scale())
    }

    @Test fun referenceIsPersistedAndRestoredAsAFullBase58PublicKey() {
        val values = mutableMapOf<String, String>()
        persistInvoiceReference(reference) { key, value -> values[key] = value }
        assertEquals(reference, restoreInvoiceReference(values::get))
        values[INVOICE_REFERENCE_PREF] = "not a key"
        assertEquals(null, restoreInvoiceReference(values::get))
        assertThrows(IllegalArgumentException::class.java) {
            persistInvoiceReference("0".repeat(32)) { key, value -> values[key] = value }
        }
    }

    @Test fun clockOutReferencesAreFreshRandom32ByteKeys() {
        val first = newInvoiceReference()
        val second = newInvoiceReference()
        assertEquals(32, decodeBase58Key(first)?.size)
        assertEquals(32, decodeBase58Key(second)?.size)
        assertNotEquals(first, second)
    }

    @Test fun labelsAreShortSingleSpacedAndFreeOfSpoofingCharacters() {
        assertTrue(isValidInvoiceLabel("Studio / Camera #3"))
        assertTrue(isValidInvoiceLabel("Client & Co."))
        assertFalse(isValidInvoiceLabel("Camera: Total USD 940.00"))
        assertFalse(isValidInvoiceLabel("Two  spaces"))
        assertFalse(isValidInvoiceLabel("Bidirectional \u202e text"))
        assertFalse(isValidInvoiceLabel("Zero\u200bWidth"))
        assertFalse(isValidInvoiceLabel("x".repeat(46)))
        assertFalse(isValidInvoiceLabel(" Camera"))
    }

    @Test fun billToUsesTheSameLabelAllowlist() {
        assertEquals("Northstar Events", shift.copy(billTo="Northstar Events").billTo)
        assertThrows(IllegalArgumentException::class.java) { shift.copy(billTo="Client: fake") }
    }

    @Test fun markPricesAreBoundedByCurrency() {
        val bounds = mapOf(
            "USD" to ("1" to "10000"),
            "EUR" to ("1" to "10000"),
            "GBP" to ("1" to "10000"),
            "INR" to ("100" to "1000000"),
            "NGN" to ("1000" to "20000000"),
            "PHP" to ("100" to "200000"),
            "VND" to ("20000" to "300000000"),
            "AED" to ("5" to "100000"),
        )
        for ((currency, values) in bounds) {
            val minimum = BigDecimal(values.first)
            val maximum = BigDecimal(values.second)
            assertEquals(minimum, Mark(minimum, 100L, currency).price)
            assertEquals(maximum, Mark(maximum, 100L, currency).price)
            assertThrows(IllegalArgumentException::class.java) {
                Mark(minimum.subtract(BigDecimal.ONE), 100L, currency)
            }
            assertThrows(IllegalArgumentException::class.java) {
                Mark(maximum.add(BigDecimal.ONE), 100L, currency)
            }
        }
    }

    @Test fun rejectInvalidInputAndStrictWalletEncoding() {
        assertThrows(IllegalArgumentException::class.java) { shift.copy(job="job\nPay to: other") }
        assertThrows(IllegalArgumentException::class.java) { shift.copy(end=990L) }
        assertThrows(IllegalArgumentException::class.java) { shift.copy(photoHash="123") }
        assertThrows(IllegalArgumentException::class.java) { Mark(0.toBigDecimal(), 200L) }
        assertEquals(null, decodeBase58Key("z".repeat(32)))
        assertEquals(null, decodeBase58Key("1".repeat(31)))
        assertEquals(32, decodeBase58Key(wallet)?.size)
    }

    @Test fun inAppRejectsSmallOrderWalletAndSignaturePoint() {
        val identity = ByteArray(32).also { it[0] = 1 }
        val identityWallet = Base58.encodeToString(identity)
        val signature = ByteArray(64).also { it[0] = 1 }
        assertFalse(verifyEd25519Signature(identityWallet, "forged".toByteArray(), signature))
        val validWalletBytes = "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a"
            .chunked(2).map { it.toInt(16).toByte() }.toByteArray()
        assertFalse(verifyEd25519Signature(Base58.encodeToString(validWalletBytes), "forged".toByteArray(), signature))
    }

    @Test fun exactMarkAgeBoundaries() {
        assertTrue(shift.opening.validAt(1290L))
        assertFalse(shift.opening.validAt(1291L))
        assertThrows(IllegalArgumentException::class.java) { shift.copy(closing=Mark(60.toBigDecimal(),2499L)) }
        assertThrows(IllegalArgumentException::class.java) { shift.copy(opening=Mark(50.toBigDecimal(),1031L)) }
    }

    @Test fun fixedRecordedSampleKeepsOpeningAndClosingComparisons() {
        val example = shift.copy(
            start = 1797099206L,
            end = 1797099700L,
            hourly = "36.00".toBigDecimal(),
            opening = Mark("57.57".toBigDecimal(), 1797099206L),
            closing = Mark("57.4".toBigDecimal(), 1797099700L),
        )
        assertEquals("4.94", example.total.toPlainString())
        assertEquals("0.086062718", example.due.toPlainString())
        assertEquals("0.085808581", example.atOpen.toPlainString())
        assertNotEquals(example.due, example.atOpen)
    }
}
