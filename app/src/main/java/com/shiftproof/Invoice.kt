package com.shiftproof

import java.math.BigInteger
import java.math.BigDecimal
import java.math.RoundingMode.HALF_UP
import java.net.URLEncoder
import java.time.Instant
import java.util.Currency
import java.security.SecureRandom
import com.funkatronics.encoders.Base58
import org.bouncycastle.crypto.params.Ed25519PublicKeyParameters
import org.bouncycastle.crypto.signers.Ed25519Signer

private val supportedCurrencies = listOf("USD", "EUR", "GBP", "INR", "NGN", "PHP", "VND", "AED")
private val priceBounds = mapOf(
    "USD" to (BigDecimal("1") to BigDecimal("10000")),
    "EUR" to (BigDecimal("1") to BigDecimal("10000")),
    "GBP" to (BigDecimal("1") to BigDecimal("10000")),
    "INR" to (BigDecimal("100") to BigDecimal("1000000")),
    "NGN" to (BigDecimal("1000") to BigDecimal("20000000")),
    "PHP" to (BigDecimal("100") to BigDecimal("200000")),
    "VND" to (BigDecimal("20000") to BigDecimal("300000000")),
    "AED" to (BigDecimal("5") to BigDecimal("100000")),
)
private val base58Alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
private val base58Pattern = Regex("[1-9A-HJ-NP-Za-km-z]{32,44}")
val MAX_SOLANA_LAMPORTS = BigInteger("18446744073709551615")
const val INVOICE_REFERENCE_PREF = "reference"
const val SKR_MINT = "SKRbvo6Gf7GondiT3BbTfuRDPqLWei4j2Qy2NPGZhW3"

fun agreedSkrAmount(value: String): BigDecimal? =
    value.takeIf { it.matches(Regex("(0|[1-9][0-9]{0,13})(\\.[0-9]{1,6})?")) }
        ?.toBigDecimalOrNull()?.takeIf {
            it.signum() > 0 && it.movePointRight(6).toBigIntegerExact() <= MAX_SOLANA_LAMPORTS
        }

fun Invoice.solanaPayLink(payTo: String, cluster: String): String {
    require(skr == null || cluster == "mainnet")
    val token = if (skr != null) "&spl-token=$SKR_MINT" else ""
    val label = URLEncoder.encode(job, "UTF-8").replace("+", "%20")
    return "solana:$payTo?amount=${(skr ?: due).toPlainString()}&reference=$reference$token" +
        "&label=Shiftproof&message=$label"
}

fun shiftCluster(saved: String?): String = saved?.takeIf { it == "devnet" || it == "mainnet" } ?: BuildConfig.CLUSTER

fun newInvoiceReference(random: SecureRandom = SecureRandom()): String =
    Base58.encodeToString(ByteArray(32).also(random::nextBytes))

fun isValidInvoiceLabel(value: String): Boolean =
    value.length in 1..45 &&
        value == value.trim() &&
        "  " !in value &&
        value.matches(Regex("[A-Za-z0-9 .,&/()#-]+"))

fun decodeBase58Key(value: String): ByteArray? {
    if (!value.matches(base58Pattern)) return null
    var number = BigInteger.ZERO
    val radix = BigInteger.valueOf(58)
    for (character in value) {
        val digit = base58Alphabet.indexOf(character)
        if (digit < 0) return null
        number = number.multiply(radix).add(BigInteger.valueOf(digit.toLong()))
    }
    val decoded = if (number.signum() == 0) byteArrayOf() else number.toByteArray().let {
        if (it.first() == 0.toByte()) it.copyOfRange(1, it.size) else it
    }
    val zeroes = value.takeWhile { it == '1' }.length
    if (zeroes + decoded.size != 32) return null
    return ByteArray(32).also { decoded.copyInto(it, zeroes) }
}

fun persistInvoiceReference(reference: String, write: (String, String) -> Unit) {
    require(decodeBase58Key(reference) != null)
    write(INVOICE_REFERENCE_PREF, reference)
}

fun restoreInvoiceReference(read: (String) -> String?): String? =
    read(INVOICE_REFERENCE_PREF)?.takeIf { decodeBase58Key(it) != null }

private val smallOrderY = setOf(
    "0000000000000000000000000000000000000000000000000000000000000000",
    "0100000000000000000000000000000000000000000000000000000000000000",
    "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05",
    "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a",
    "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
    "edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
    "eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
    "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
)

private fun isSmallOrderEncoding(bytes: ByteArray): Boolean {
    if (bytes.size != 32) return false
    val y = bytes.copyOf().also { it[31] = (it[31].toInt() and 0x7f).toByte() }
    return y.joinToString("") { (it.toInt() and 0xff).toString(16).padStart(2, '0') } in smallOrderY
}

fun verifyEd25519Signature(wallet: String, message: ByteArray, signature: ByteArray): Boolean {
    val publicKey = decodeBase58Key(wallet) ?: return false
    if (signature.size != 64 || isSmallOrderEncoding(publicKey) ||
        isSmallOrderEncoding(signature.copyOfRange(0, 32))) return false
    return runCatching {
        Ed25519Signer().apply {
            init(false, Ed25519PublicKeyParameters(publicKey, 0))
            update(message, 0, message.size)
        }.verifySignature(signature)
    }.getOrDefault(false)
}

data class Mark(val price: BigDecimal, val time: Long, val currency: String = "USD") {
    init {
        val bounds = priceBounds[currency]
        require(bounds != null && price >= bounds.first && price <= bounds.second && time > 0)
    }
    fun validAt(stamp: Long) = time in (stamp-300)..(stamp+30)
    override fun toString() = "${price.toPlainString()} @ ${Instant.ofEpochSecond(time)}"
}

data class Invoice(
    val job: String, val currency: String, val hourly: BigDecimal,
    val start: Long, val end: Long, val opening: Mark, val closing: Mark,
    val photoHash: String, val reference: String, val billTo: String = "",
    val skr: BigDecimal? = null,
) {
    init {
        require(isValidInvoiceLabel(job))
        require(billTo.isEmpty() || isValidInvoiceLabel(billTo))
        require(currency in supportedCurrencies)
        require(hourly.signum() > 0 && hourly.scale() in 0..2)
        require(end > start && start > 0)
        require(opening.currency == currency && closing.currency == currency)
        require(opening.validAt(start) && closing.validAt(end))
        require(photoHash.matches(Regex("[a-f0-9]{64}|none")))
        require(decodeBase58Key(reference) != null)
        require(skr == null || agreedSkrAmount(skr.toPlainString()) != null)
    }
    val total = hourly.multiply((end-start).toBigDecimal())
        .divide(3600.toBigDecimal(), Currency.getInstance(currency).defaultFractionDigits, HALF_UP)
    val due = total.divide(closing.price,9,HALF_UP)
    val atOpen = total.divide(opening.price,9,HALF_UP)
    val lamports = due.movePointRight(9).toBigIntegerExact()

    fun message(wallet: String, cluster: String): String {
        require(decodeBase58Key(wallet) != null)
        require(cluster in listOf("devnet", "mainnet"))
        require(skr == null || cluster == "mainnet")
        require(total.signum() > 0 && due.signum() > 0 && lamports <= MAX_SOLANA_LAMPORTS)
        val rateSource = "Rate source: CoinGecko API / SOL in $currency; opening ${Instant.ofEpochSecond(opening.time)}, closing ${Instant.ofEpochSecond(closing.time)}"
        return buildList {
            add(if (skr == null) "Shiftproof v2" else "Shiftproof v3")
            add("Job: $job")
            if (billTo.isNotEmpty()) add("Bill to: $billTo")
            add("Invoice ID: $reference")
            add("Start: ${Instant.ofEpochSecond(start)}")
            add("End: ${Instant.ofEpochSecond(end)}")
            add("Hourly: $currency ${hourly.toPlainString()}")
            add("Total: $currency ${total.toPlainString()}")
            add("Pay to: $wallet")
            add("Cluster: $cluster")
            add("Reference: $reference")
            add(rateSource)
            add("Open: $opening")
            add("Due at open: ${atOpen.toPlainString()} SOL")
            add("Close: $closing")
            add("Due at close: ${due.toPlainString()} SOL")
            if (skr != null) add("Agreed settlement: ${skr.setScale(6).toPlainString()} SKR")
            add("Photo SHA256: $photoHash")
            add("Invoice only. Not a payment.")
            add("Wallet: $wallet")
        }.joinToString("\n")
    }
}
