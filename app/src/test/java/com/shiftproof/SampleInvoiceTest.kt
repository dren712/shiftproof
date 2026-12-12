package com.shiftproof

import com.funkatronics.encoders.Base58
import java.io.File
import java.security.KeyFactory
import java.security.Signature
import java.security.spec.PKCS8EncodedKeySpec
import java.time.Instant
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SampleInvoiceTest {
    private fun hex(value: String) = value.chunked(2).map { it.toInt(16).toByte() }.toByteArray()

    private fun sample(): Pair<String, ByteArray> {
        val seed = hex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60")
        val prefix = byteArrayOf(
            0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06,
            0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
        )
        val privateKey = KeyFactory.getInstance("Ed25519")
            .generatePrivate(PKCS8EncodedKeySpec(prefix + seed))
        val wallet = Base58.encodeToString(
            hex("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a"),
        )
        val start = Instant.parse("2026-12-12T18:13:26Z").epochSecond
        val end = Instant.parse("2026-12-12T18:21:40Z").epochSecond
        val reference = Base58.encodeToString(ByteArray(32) { (it + 1).toByte() })
        val invoice = Invoice(
            job = "Event photography",
            currency = "USD",
            hourly = "36.00".toBigDecimal(),
            start = start,
            end = end,
            opening = Mark("57.57".toBigDecimal(), start, "USD"),
            closing = Mark("57.4".toBigDecimal(), end, "USD"),
            photoHash = "none",
            reference = reference,
            billTo = "Northstar Events",
        )
        val message = invoice.message(wallet, "devnet")
        val signer = Signature.getInstance("Ed25519")
        signer.initSign(privateKey)
        signer.update(message.toByteArray(Charsets.UTF_8))
        val signature = signer.sign()
        return "$message\nSignature: ${Base58.encodeToString(signature)}" to signature
    }

    @Test fun testKeySignsTheRealInvoiceModelAndMatchesTheVerifierFixture() {
        val (receipt, signature) = sample()
        val message = receipt.substringBefore("\nSignature: ")
        val wallet = message.substringAfterLast("\nWallet: ")
        assertTrue(receipt.startsWith("Shiftproof v2\nJob: Event photography\n"))
        assertTrue(verifyEd25519Signature(wallet, message.toByteArray(Charsets.UTF_8), signature))
        assertFalse(verifyEd25519Signature(wallet, message.toByteArray(Charsets.UTF_8), signature.copyOf().also {
            it[it.lastIndex] = (it.last().toInt() xor 1).toByte()
        }))

        val output = System.getenv("SHIFT_SAMPLE_OUTPUT")
        if (output != null) {
            File(output).writeText("$receipt\n")
        } else {
            var root = File(requireNotNull(System.getProperty("user.dir"))).absoluteFile
            while (!File(root, "settings.gradle.kts").isFile) {
                root = requireNotNull(root.parentFile)
            }
            assertEquals(receipt, File(root, "sample-receipt.txt").readText().removeSuffix("\n"))
        }
    }
}
