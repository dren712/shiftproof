package com.shiftproof

import java.math.BigDecimal
import java.math.RoundingMode.HALF_UP
import java.time.Instant

data class Mark(val price: BigDecimal, val time: Long) {
    init { require(price.signum() > 0 && time > 0) }
    fun validAt(stamp: Long) = time in (stamp-300)..(stamp+30)
    override fun toString() = "${price.toPlainString()} @ ${Instant.ofEpochSecond(time)}"
}

data class Invoice(
    val job: String, val currency: String, val hourly: BigDecimal,
    val start: Long, val end: Long, val opening: Mark, val closing: Mark,
    val photoHash: String
) {
    init {
        require(job.isNotBlank() && job.none { it.isISOControl() || it == '\u2028' || it == '\u2029' })
        require(currency in listOf("USD","INR","GBP","EUR"))
        require(hourly.signum() > 0 && hourly.scale() in 0..2)
        require(end > start && start > 0)
        require(opening.validAt(start) && closing.validAt(end))
        require(photoHash.matches(Regex("[a-f0-9]{64}|none")))
    }
    val total = hourly.multiply((end-start).toBigDecimal()).divide(3600.toBigDecimal(),2,HALF_UP)
    val due = total.divide(closing.price,9,HALF_UP)
    val atOpen = total.divide(opening.price,9,HALF_UP)
    fun message(wallet: String): String {
        require(wallet.matches(Regex("[1-9A-HJ-NP-Za-km-z]{32,44}")))
        require(due.signum()>0)
        return """
            Shiftproof v1
            Job: $job
            Start: ${Instant.ofEpochSecond(start)}
            End: ${Instant.ofEpochSecond(end)}
            Hourly: $currency ${hourly.toPlainString()}
            Total: $currency ${total.toPlainString()}
            CoinGecko API / SOL in $currency
            Open: $opening
            Close: $closing
            Due at close: ${due.toPlainString()} SOL
            Photo SHA256: $photoHash
            Invoice only. Not a payment.
            Wallet: $wallet
        """.trimIndent()
    }
}
