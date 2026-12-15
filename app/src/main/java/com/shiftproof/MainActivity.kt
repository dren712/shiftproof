package com.shiftproof

import android.Manifest
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.MultiFormatWriter
import com.solanamobile.seekerconnect.compose.SeekerConnectDialogs
import java.math.BigDecimal
import java.math.RoundingMode.HALF_UP
import java.net.HttpURLConnection
import java.net.URL
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.time.Instant
import java.util.Base64
import java.util.Currency
import java.util.Locale
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File

private val ink = Color(0xff103d34)
private val paper = Color(0xfffaf7ed)
private val lime = Color(0xffcef884)
private val supportedUnits = listOf("USD", "EUR", "GBP", "INR", "NGN", "PHP", "VND", "AED")
private val labelDraftPattern = Regex("[A-Za-z0-9 .,&/()#-]*")
private fun now() = Instant.now().epochSecond

private fun localTotal(hourly: BigDecimal, seconds: Long, currency: String) =
    hourly.multiply(seconds.toBigDecimal()).divide(
        3600.toBigDecimal(),
        Currency.getInstance(currency).defaultFractionDigits,
        HALF_UP,
    )

private suspend fun rate(unit: String) = withContext(Dispatchers.IO) {
    val conn = URL("${BuildConfig.SERVER}/rates").openConnection() as HttpURLConnection
    try {
        conn.connectTimeout = 8000
        conn.readTimeout = 12000
        conn.instanceFollowRedirects = false
        check(conn.responseCode == 200)
        val data = JSONObject(conn.inputStream.bufferedReader().use { it.readText() })
        val mark = Mark(data.getString(unit.lowercase()).toBigDecimal(), data.getLong("last_updated_at"), unit)
        check(mark.validAt(now()))
        mark
    } finally { conn.disconnect() }
}

private suspend fun paymentStatus(invoice: Invoice, payTo: String, cluster: String) = withContext(Dispatchers.IO) {
    fun query(value: String) = java.net.URLEncoder.encode(value, StandardCharsets.UTF_8.name())
    val amount = invoice.skr?.let { "mint=$SKR_MINT&atomicAmount=${it.movePointRight(6).toBigIntegerExact()}" }
        ?: "lamports=${invoice.lamports}"
    val target = "${BuildConfig.SERVER}/payment?reference=${query(invoice.reference)}" +
        "&payTo=${query(payTo)}&$amount&cluster=$cluster"
    val conn = URL(target).openConnection() as HttpURLConnection
    try {
        conn.requestMethod = "GET"
        conn.connectTimeout = 10000
        conn.readTimeout = 15000
        conn.instanceFollowRedirects = false
        val status = conn.responseCode
        val stream = if (status in 200..299) conn.inputStream else conn.errorStream
        val body = stream?.bufferedReader()?.use { it.readText() }.orEmpty()
        val response = runCatching { JSONObject(body) }.getOrNull()
        if (status !in 200..299 && response?.optString("state") != "unavailable") {
            throw IllegalStateException(body.ifBlank { "Payment check unavailable ($status)" })
        }
        response ?: throw IllegalStateException("Payment server returned invalid JSON.")
    } finally { conn.disconnect() }
}

private suspend fun genesisStatus(wallet: String): String = withContext(Dispatchers.IO) {
    val connection = URL("${BuildConfig.SERVER}/genesis?wallet=${Uri.encode(wallet)}").openConnection() as HttpURLConnection
    try {
        connection.instanceFollowRedirects = false
        connection.connectTimeout = 8000
        connection.readTimeout = 10000
        if (connection.responseCode != 200) return@withContext "Check unavailable"
        val body = JSONObject(connection.inputStream.bufferedReader().use { it.readText() })
        when (body.optString("state")) {
            "holder" -> "Found in connected wallet"
            "not_found" -> "Not found in connected wallet"
            else -> "Check unavailable"
        }
    } catch (failure: java.io.IOException) {
        "Check unavailable"
    } catch (failure: org.json.JSONException) {
        "Check unavailable"
    } finally { connection.disconnect() }
}

private fun verifierLink(receipt: String): String {
    val encoded = Base64.getUrlEncoder().withoutPadding().encodeToString(receipt.toByteArray(StandardCharsets.UTF_8))
    return "${BuildConfig.SERVER.trimEnd('/')}/#r=$encoded"
}

private fun sharedInvoice(receipt: String) = "$receipt\nVerifier: ${verifierLink(receipt)}"

private fun qrCode(value: String): Bitmap {
    val size = 600
    val matrix = MultiFormatWriter().encode(
        value,
        BarcodeFormat.QR_CODE,
        size,
        size,
        mapOf(EncodeHintType.MARGIN to 1),
    )
    return Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888).also { bitmap ->
        for (x in 0 until size) for (y in 0 until size) {
            bitmap.setPixel(x, y, if (matrix[x, y]) android.graphics.Color.BLACK else android.graphics.Color.WHITE)
        }
    }
}

private fun explorerTransaction(cluster: String, signature: String) =
    "https://explorer.solana.com/tx/$signature" + if (cluster == "devnet") "?cluster=devnet" else "?cluster=mainnet-beta"

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val saved = getSharedPreferences("shift", 0)
        if (saved.getLong("start", 0L) > 0L && saved.getLong("end", 0L) == 0L) {
            startShiftNotification(saved.getString("job", "Active shift")!!, saved.getLong("start", 0L))
        }
        setContent {
            val dark = isSystemInDarkTheme()
            SideEffect {
                val barStyle = if (dark) SystemBarStyle.dark(0) else SystemBarStyle.light(0, 0)
                enableEdgeToEdge(barStyle, barStyle)
            }
            val colors = if (dark) {
                darkColorScheme(
                    primary=lime, onPrimary=ink, background=Color(0xff101f19),
                    onBackground=Color(0xffedf7eb), surface=Color(0xff1b2b23),
                    onSurface=Color(0xffedf7eb),
                )
            } else {
                lightColorScheme(primary=ink, background=paper, onBackground=ink, surface=paper, onSurface=ink)
            }
            MaterialTheme(colorScheme = colors) {
                val settings = remember { getSharedPreferences("settings", 0) }
                val shift = remember { getSharedPreferences("shift", 0) }
                var cluster by remember {
                    mutableStateOf(shiftCluster(if (shift.getLong("start", 0L) > 0L)
                        shift.getString("cluster", "devnet") else settings.getString("cluster", null)))
                }
                val factory = remember(cluster) { viewModelFactory { initializer { MainViewModel(application, cluster) } } }
                val vm: MainViewModel = viewModel(key = "wallet-$cluster", factory = factory)
                val state by vm.uiState.collectAsStateWithLifecycle()
                var version by remember { mutableIntStateOf(0) }
                CompositionLocalProvider(LocalContentColor provides colors.onBackground) {
                    key(version, cluster) { Shift(vm, state, cluster, {
                        settings.edit().putString("cluster", it).apply()
                        cluster = it
                    }) { version++ } }
                }
                SeekerConnectDialogs(vm.dialogs)
            }
        }
    }

    private fun startShiftNotification(job: String, start: Long) {
        val intent = Intent(this, ShiftNotificationService::class.java)
            .putExtra(ShiftNotificationService.EXTRA_JOB, job)
            .putExtra(ShiftNotificationService.EXTRA_START, start)
        ContextCompat.startForegroundService(this, intent)
    }

    private fun stopShiftNotification() {
        stopService(Intent(this, ShiftNotificationService::class.java))
    }

    @Composable
    private fun Shift(vm: MainViewModel, state: WalletUiState, cluster: String, selectCluster: (String) -> Unit, reset: () -> Unit) {
        val foreground = MaterialTheme.colorScheme.onBackground
        val prefs = remember { getSharedPreferences("shift", 0) }
        val scope = rememberCoroutineScope()
        val uri = LocalUriHandler.current
        val folder = remember { File(filesDir, "evidence").apply { mkdirs() } }
        val photo = remember { File(folder, "shift.jpg") }
        val pending = remember { File(folder, "pending.jpg") }
        fun content(file: File) = FileProvider.getUriForFile(this, "$packageName.photos", file)

        var job by rememberSaveable { mutableStateOf(prefs.getString("job", "")!!) }
        var billTo by rememberSaveable { mutableStateOf(prefs.getString("billTo", "")!!) }
        var unit by rememberSaveable { mutableStateOf(prefs.getString("unit", "USD")!!) }
        var hourly by rememberSaveable { mutableStateOf(prefs.getString("hourly", "30")!!) }
        var start by remember { mutableLongStateOf(prefs.getLong("start", 0L)) }
        var end by remember { mutableLongStateOf(prefs.getLong("end", 0L)) }
        var hash by remember { mutableStateOf(prefs.getString("hash", "none")!!) }
        var reference by remember {
            mutableStateOf(restoreInvoiceReference { key -> prefs.getString(key, null) } ?: "")
        }
        fun mark(key: String) = prefs.getString(key, null)?.let {
            Mark(it.toBigDecimal(), prefs.getLong(key + "At", 0), prefs.getString("unit", "USD")!!)
        }
        var open by remember { mutableStateOf(mark("open")) }
        var close by remember { mutableStateOf(mark("close")) }
        var clock by remember { mutableLongStateOf(now()) }
        var loading by remember { mutableStateOf(false) }
        var error by remember { mutableStateOf("") }
        var jobError by remember { mutableStateOf("") }
        var billToError by remember { mutableStateOf("") }
        var confirm by remember { mutableStateOf(false) }
        var example by rememberSaveable { mutableStateOf(false) }
        var paymentLoading by remember { mutableStateOf(false) }
        var paymentError by remember { mutableStateOf("") }
        var paymentState by remember { mutableStateOf(prefs.getString("paymentState", "none") ?: "none") }
        var paymentMissing by remember { mutableStateOf(prefs.getString("paymentMissing", null)) }
        var paymentSignature by remember { mutableStateOf(prefs.getString("paymentSignature", null)) }
        var paymentIgnoredFailed by remember { mutableStateOf(0) }
        var clipboardMessage by remember { mutableStateOf("") }
        val notificationPermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { }
        val idle = start == 0L
        val done = end != 0L
        val enabled = !state.isLoading && !loading && !paymentLoading
        val signed = prefs.getString("signed", null)
        var useSkr by remember(reference) { mutableStateOf(false) }
        var skrInput by remember(reference) { mutableStateOf("") }
        val skr = if (signed != null) prefs.getString("signedSkr", null)?.let(::agreedSkrAmount)
            else if (cluster == "mainnet" && useSkr) agreedSkrAmount(skrInput) else null
        val validSettlement = !useSkr || skr != null
        val address = state.address
        var genesis by remember(address) { mutableStateOf<String?>(null) }
        val payTo = prefs.getString("payTo", null) ?: address
        val elapsed = if (idle) 0L else ((if (done) end else clock) - start).coerceAtLeast(0)
        val amount = hourly.toBigDecimalOrNull()?.let { runCatching { localTotal(it, elapsed, unit) }.getOrNull() }
        val invoice = if (done && open != null && close != null && reference.isNotBlank()) {
            runCatching {
                Invoice(job.trim(), unit, hourly.toBigDecimal(), start, end, open!!, close!!, hash, reference, billTo.trim(), skr)
            }.getOrNull()
        } else null
        val camera = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { ok ->
            if (ok && !done) {
                loading = true
                scope.launch {
                    try {
                        val digest = withContext(Dispatchers.IO) {
                            check(pending.length() > 0)
                            val sha = MessageDigest.getInstance("SHA-256")
                            pending.inputStream().use { source ->
                                val bytes = ByteArray(65536)
                                while (true) {
                                    val n = source.read(bytes)
                                    if (n < 0) break
                                    sha.update(bytes, 0, n)
                                }
                            }
                            check(pending.renameTo(photo))
                            sha.digest().joinToString("") { "%02x".format(it) }
                        }
                        hash = digest
                        prefs.edit().putString("hash", digest).apply()
                    } catch (_: Exception) {
                        error = "Could not save photo. Try again."
                    } finally {
                        loading = false
                    }
                }
            } else pending.delete()
        }
        LaunchedEffect(start, end) {
            while (!idle && !done) {
                clock = now()
                delay(1000)
            }
        }

        fun labelDraftAllowed(value: String) =
            value.length <= 45 && labelDraftPattern.matches(value) && "  " !in value

        fun punch() {
            if (!enabled || done) return
            val cleanJob = job.trim()
            val cleanBillTo = billTo.trim()
            if (idle && !isValidInvoiceLabel(cleanJob)) {
                jobError = "Use 1–45 letters or numbers, single spaces, and - . , & / ( ) #."
                return
            }
            if (idle && cleanBillTo.isNotEmpty() && !isValidInvoiceLabel(cleanBillTo)) {
                billToError = "Use 1–45 letters or numbers, single spaces, and - . , & / ( ) #."
                return
            }
            if (idle && Build.VERSION.SDK_INT >= 33 &&
                ContextCompat.checkSelfPermission(this@MainActivity, Manifest.permission.POST_NOTIFICATIONS) !=
                android.content.pm.PackageManager.PERMISSION_GRANTED &&
                !prefs.getBoolean("notificationPermissionAsked", false)) {
                prefs.edit().putBoolean("notificationPermissionAsked", true).apply()
                notificationPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
            if (idle) {
                job = cleanJob
                billTo = cleanBillTo
            }
            loading = true
            error = ""
            val stamp = now()
            scope.launch {
                try {
                    val value = rate(unit)
                    check(value.validAt(stamp))
                    val edit = prefs.edit()
                    if (idle) {
                        open = value
                        start = stamp
                        edit.putString("open", value.price.toPlainString())
                            .putLong("openAt", value.time)
                            .putString("job", cleanJob)
                            .putString("billTo", cleanBillTo)
                            .putString("unit", unit)
                            .putString("cluster", cluster)
                            .putString("hourly", hourly)
                            .putLong("start", stamp)
                        edit.apply()
                        startShiftNotification(cleanJob, stamp)
                    } else {
                        require(stamp > start)
                        val payReference = newInvoiceReference()
                        end = stamp
                        close = value
                        reference = payReference
                        paymentIgnoredFailed = 0
                        edit.putString("close", value.price.toPlainString())
                            .putLong("closeAt", value.time)
                            .putLong("end", stamp)
                        persistInvoiceReference(payReference) { key, savedValue -> edit.putString(key, savedValue) }
                        edit.apply()
                        stopShiftNotification()
                    }
                } catch (_: Exception) {
                    error = if (idle) {
                        "No fresh SOL rate. Check the rate server and clock, then retry. Timer not started."
                    } else {
                        "Clock-out failed. Timer still running. Check the rate server and device clock before retrying."
                    }
                } finally {
                    loading = false
                }
            }
        }

        fun checkPayment() {
            val currentInvoice = invoice ?: return
            val recipient = payTo ?: return
            paymentLoading = true
            paymentError = ""
            scope.launch {
                try {
                    val response = paymentStatus(currentInvoice, recipient, cluster)
                    val ignoredFailed = response.optInt("ignoredFailed", -1)
                    if (ignoredFailed >= 0) {
                        paymentIgnoredFailed = ignoredFailed
                    }
                    when (response.optString("state")) {
                        "paid" -> {
                            paymentState = "paid"
                            paymentSignature = response.getString("signature")
                            paymentMissing = null
                            prefs.edit().putString("paymentState", paymentState)
                                .putString("paymentSignature", paymentSignature).remove("paymentMissing").apply()
                        }
                        "short" -> {
                            paymentState = "short"
                            paymentMissing = response.getString("missing")
                            paymentSignature = null
                            prefs.edit().putString("paymentState", paymentState)
                                .putString("paymentMissing", paymentMissing).remove("paymentSignature").apply()
                        }
                        "pending" -> paymentError = "Payment found, waiting for finalization. It is not paid yet."
                        "none" -> paymentError = "Not paid yet."
                        "refused" -> paymentError = "Payment refused: ${response.optString("reason", "transaction is not a valid transfer.")}"
                        "unavailable" -> paymentError = response.optString("reason", "Payment check unavailable.")
                        else -> paymentError = "The payment server returned an unknown state."
                    }
                } catch (failure: Exception) {
                    paymentError = "Payment check failed: ${failure.message ?: "network error"}. Previous status kept."
                } finally {
                    paymentLoading = false
                }
            }
        }

        Column(
            Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background).safeDrawingPadding().imePadding()
                .verticalScroll(rememberScrollState()).padding(horizontal=20.dp, vertical=16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Row(
                Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text("Shiftproof", fontWeight=FontWeight.Black, fontSize=27.sp, letterSpacing=(-1).sp, color=foreground)
                if (address != null) OutlinedButton(enabled=enabled, onClick={vm.disconnect()}) { Text("Disconnect") }
            }
            Text(
                if (BuildConfig.SERVER.startsWith("http:")) "Local demo · requires a linked rate server"
                else "$cluster · signed messages and SOL payments",
                fontSize=13.sp,
                color=foreground,
            )
            if (idle && BuildConfig.SERVER.startsWith("https:")) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilterChip(selected=cluster=="mainnet", enabled=enabled, onClick={selectCluster("mainnet")}, label={Text("Mainnet")})
                    FilterChip(selected=cluster=="devnet", enabled=enabled, onClick={selectCluster("devnet")}, label={Text("Devnet")})
                }
                if (cluster == "mainnet") Text("Mainnet requests use real SOL or SKR. Switch to Devnet to practice.", fontSize=13.sp)
            }
            if (idle) Text(
                "Track a job in local currency. Send a signed SOL invoice.",
                fontSize=22.sp,
                lineHeight=27.sp,
                fontWeight=FontWeight.Bold,
                color=foreground,
            )
            Column(
                Modifier.fillMaxWidth().background(ink, RoundedCornerShape(24.dp)).padding(22.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    when {
                        signed != null && paymentState == "paid" -> "PAID"
                        signed != null && paymentState == "short" -> "SHORT"
                        signed != null -> "SIGNED / NOT PAID"
                        done -> "CLOCKED OUT"
                        idle -> "NEW SHIFT"
                        else -> "ON THE CLOCK"
                    },
                    color=lime,
                    fontFamily=FontFamily.Monospace,
                    letterSpacing=2.sp,
                )
                Text(
                    String.format(Locale.US, "%02d:%02d:%02d", elapsed/3600, elapsed/60%60, elapsed%60),
                    color=Color.White,
                    fontSize=45.sp,
                    fontWeight=FontWeight.Bold,
                    fontFamily=FontFamily.Monospace,
                )
                Text(
                    if (idle) "No wallet needed to clock in." else "$unit ${amount?.toPlainString()}  ·  $hourly / hr",
                    color=lime,
                    fontSize=17.sp,
                )
            }
            if (loading) {
                LinearProgressIndicator(modifier=Modifier.fillMaxWidth().semantics { liveRegion = LiveRegionMode.Polite })
            }
            address?.let { wallet ->
                if (cluster == "mainnet") {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text("Seeker Genesis Token", fontSize=13.sp)
                        TextButton(enabled=genesis != "Checking…", onClick={
                            genesis = "Checking…"
                            scope.launch { genesis = genesisStatus(wallet) }
                        }) { Text(if (genesis == null) "Check" else "Check again") }
                    }
                    genesis?.let { Text(it, fontSize=13.sp, modifier=Modifier.semantics { liveRegion = LiveRegionMode.Polite }) }
                }
                Row(
                    Modifier.fillMaxWidth(),
                    horizontalArrangement=Arrangement.SpaceBetween,
                    verticalAlignment=Alignment.CenterVertically,
                ) {
                    TextButton(onClick={
                        uri.openUri("https://explorer.solana.com/address/$wallet" + if (cluster == "devnet") "?cluster=devnet" else "")
                    }) { Text("Wallet ${wallet.take(4)}…${wallet.takeLast(4)} ↗") }
                    TextButton(onClick={
                        val clipboard = getSystemService(CLIPBOARD_SERVICE) as ClipboardManager
                        clipboard.setPrimaryClip(ClipData.newPlainText("Wallet address", wallet))
                        clipboardMessage = "Wallet address copied."
                    }) { Text("Copy address") }
                }
            }
            if (idle) {
                OutlinedTextField(
                    job,
                    { candidate ->
                        if (labelDraftAllowed(candidate)) {
                            job = candidate
                            jobError = ""
                        } else jobError = "Use 1–45 letters or numbers, single spaces, and - . , & / ( ) #."
                    },
                    enabled=enabled,
                    label={Text("Job or client")},
                    placeholder={Text("Event photography")},
                    modifier=Modifier.fillMaxWidth(),
                    singleLine=true,
                )
                if (jobError.isNotBlank()) Text(jobError, color=MaterialTheme.colorScheme.error)
                OutlinedTextField(
                    billTo,
                    { candidate ->
                        if (labelDraftAllowed(candidate)) {
                            billTo = candidate
                            billToError = ""
                        } else billToError = "Use 1–45 letters or numbers, single spaces, and - . , & / ( ) #."
                    },
                    enabled=enabled,
                    label={Text("Bill to (optional)")},
                    placeholder={Text("Client name")},
                    modifier=Modifier.fillMaxWidth(),
                    singleLine=true,
                )
                if (billToError.isNotBlank()) Text(billToError, color=MaterialTheme.colorScheme.error)
                Row(
                    Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    supportedUnits.forEach { currency ->
                        FilterChip(selected=unit==currency, onClick={unit=currency}, enabled=enabled, label={Text(currency)})
                    }
                }
                OutlinedTextField(
                    hourly,
                    { if (it.matches(Regex("[0-9]{0,7}(\\.[0-9]{0,2})?"))) hourly=it },
                    label={Text("Hourly rate · $unit")},
                    modifier=Modifier.fillMaxWidth(),
                    enabled=enabled,
                    singleLine=true,
                    keyboardOptions=KeyboardOptions(keyboardType=KeyboardType.Decimal),
                )
                if (hourly.toBigDecimalOrNull()?.signum()!=1) {
                    Text("Enter a rate above zero, with up to two decimals.", color=MaterialTheme.colorScheme.error)
                } else if (job.isBlank()) {
                    Text("Add a job name to start the timer.", fontSize=14.sp)
                }
                Button(
                    modifier=Modifier.fillMaxWidth().height(54.dp),
                    onClick={punch()},
                    enabled=enabled && job.isNotBlank() && hourly.toBigDecimalOrNull()?.signum()==1,
                ) { Text(if (loading) "Getting rate…" else "Clock in") }
                TextButton(onClick={example=true}, enabled=enabled) { Text("See a sample invoice") }
                Text("Rates use the latest CoinGecko mark, at most 5 minutes old. The closing mark sets your invoice.")
            } else {
                Text(job, fontWeight=FontWeight.Bold, fontSize=24.sp)
                if (billTo.isNotBlank()) Text("Bill to · $billTo")
                Text("Open · $unit $open", fontSize=13.sp)
                if (!done) {
                    OutlinedButton(
                        modifier=Modifier.fillMaxWidth(),
                        enabled=enabled,
                        onClick={
                            try { camera.launch(content(pending)) }
                            catch (_: Exception) { error="Camera unavailable. A photo is optional." }
                        },
                    ) { Text(if (hash=="none") "Add work photo" else "Replace photo · ${hash.take(8)}…") }
                    Text("The photo stays on your phone. Only its fingerprint goes on the invoice.", fontSize=14.sp)
                    val minimum = BigDecimal.ONE.scaleByPowerOfTen(-Currency.getInstance(unit).defaultFractionDigits)
                    if (amount == null || amount < minimum) {
                        Text("Clock-out unlocks when the total reaches $unit ${minimum.toPlainString()}.", fontSize=14.sp)
                    }
                    Button(
                        modifier=Modifier.fillMaxWidth().height(54.dp),
                        enabled=enabled && amount != null && amount >= minimum,
                        onClick={punch()},
                    ) { Text(if (loading) "Getting rate…" else "Clock out & quote") }
                } else if (invoice != null) {
                    Text("Close · $unit $close", fontSize=13.sp)
                    Text("${invoice.due.toPlainString()} SOL", color=foreground, fontSize=28.sp, fontWeight=FontWeight.Bold)
                    Text("At the opening rate: ${invoice.atOpen.toPlainString()} SOL. Your $unit total stays fixed.")
                    if (cluster == "mainnet" && signed == null) {
                        Row(horizontalArrangement=Arrangement.spacedBy(8.dp)) {
                            FilterChip(selected=!useSkr, enabled=enabled, onClick={useSkr=false}, label={Text("Settle in SOL")})
                            FilterChip(selected=useSkr, enabled=enabled, onClick={useSkr=true}, label={Text("Settle in SKR")})
                        }
                        if (useSkr) OutlinedTextField(
                            value=skrInput, onValueChange={skrInput=it}, enabled=enabled, singleLine=true,
                            label={Text("Agreed SKR amount")},
                            supportingText={Text("Enter the amount agreed with your client. The SOL quote is a reference, not an SKR exchange rate.")},
                            keyboardOptions=KeyboardOptions(keyboardType=KeyboardType.Decimal),
                        )
                    }
                    if (signed != null) {
                        val due = if (invoice.skr != null) "${invoice.skr.toPlainString()} SKR" else "${invoice.due.toPlainString()} SOL"
                        if (invoice.skr != null) Text("Pay $due · agreed settlement", fontWeight=FontWeight.Bold)
                        val payLink = payTo?.let { invoice.solanaPayLink(it, cluster) }
                        if (payLink != null) {
                            Image(
                                bitmap=remember(payLink) { qrCode(payLink).asImageBitmap() },
                                contentDescription="Solana Pay QR code for $due",
                                modifier=Modifier.fillMaxWidth().heightIn(max=300.dp).padding(vertical=8.dp),
                            )
                            OutlinedButton(
                                modifier=Modifier.fillMaxWidth(),
                                onClick={
                                    val clipboard = getSystemService(CLIPBOARD_SERVICE) as ClipboardManager
                                    clipboard.setPrimaryClip(ClipData.newPlainText("Solana Pay", payLink))
                                    clipboardMessage = "Payment link copied."
                                },
                            ) { Text("Copy payment link") }
                        }
                        if (paymentState == "paid") {
                            Text("PAID · finalized on $cluster.", fontWeight=FontWeight.Bold, color=foreground)
                            paymentSignature?.let { signature ->
                                TextButton(onClick={uri.openUri(explorerTransaction(cluster, signature))}) {
                                    Text("View transaction on Solana Explorer ↗")
                                }
                            }
                        } else if (paymentState == "short") {
                            val missing = paymentMissing?.toBigDecimalOrNull()
                            val localMissing = missing?.divide(BigDecimal("1000000000"), 18, HALF_UP)
                                ?.multiply(invoice.closing.price)
                                ?.setScale(Currency.getInstance(unit).defaultFractionDigits, HALF_UP)
                            Text(
                                if (invoice.skr != null) "SHORT by ${missing?.movePointLeft(6)?.toPlainString() ?: "—"} SKR."
                                else "SHORT by $unit ${localMissing?.toPlainString() ?: "—"} at the closing mark.",
                                fontWeight=FontWeight.Bold,
                            )
                        }
                        Button(
                            modifier=Modifier.fillMaxWidth(),
                            enabled=!paymentLoading,
                            onClick={checkPayment()},
                        ) { Text(if (paymentLoading) "Checking payment…" else "Check payment") }
                        if (paymentError.isNotBlank()) {
                            Text(paymentError, color=if (paymentState=="paid") foreground else MaterialTheme.colorScheme.error)
                        }
                        if (paymentIgnoredFailed > 0) {
                            Text("$paymentIgnoredFailed failed attempts ignored", fontSize=14.sp)
                        }
                        val shared = sharedInvoice(signed)
                        Button(
                            modifier=Modifier.fillMaxWidth(),
                            onClick={
                                startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).apply {
                                    type="text/plain"
                                    putExtra(Intent.EXTRA_TEXT, shared)
                                }, "Share signed invoice"))
                            },
                        ) { Text("Share signed invoice") }
                        if (hash!="none") OutlinedButton(onClick={
                            startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).apply {
                                type="image/jpeg"
                                putExtra(Intent.EXTRA_STREAM, content(photo))
                                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                            }, "Send original image including metadata"))
                        }) { Text("Share photo separately · includes metadata") }
                        SelectionContainer { Text(shared, fontFamily=FontFamily.Monospace, fontSize=12.sp) }
                    } else if (address == null) {
                        Text("Connect a Solana wallet to sign this invoice. No funds move. The signature is not proof of payment.")
                        Button(onClick={vm.connect(this@MainActivity)}, enabled=enabled) { Text("Connect to sign") }
                    } else if (invoice.lamports > MAX_SOLANA_LAMPORTS) {
                        Text("This invoice exceeds Solana's maximum lamport amount. Reduce the rate or shift duration.")
                    } else if (invoice.due.signum()>0) {
                        if (validSettlement) Text(invoice.message(address, cluster), fontFamily=FontFamily.Monospace, fontSize=12.sp)
                        Button(
                            onClick={vm.signInvoice(this@MainActivity, invoice)},
                            enabled=enabled && validSettlement,
                            modifier=Modifier.fillMaxWidth(),
                        ) { Text("Sign invoice · no funds move") }
                    } else Text("Amount below one lamport. Start again.")
                } else {
                    Text("This saved shift predates payment references or has invalid details. Clear it to create a new invoice.")
                    signed?.let { SelectionContainer { Text(it, fontFamily=FontFamily.Monospace, fontSize=12.sp) } }
                }
            }
            val live = Modifier.semantics { liveRegion = LiveRegionMode.Polite }
            if (clipboardMessage.isNotBlank()) Text(clipboardMessage, modifier=live)
            if (error.isNotBlank()) Text(error, modifier=live, color=MaterialTheme.colorScheme.error)
            if (state.isLoading) Text("Waiting for your wallet…", modifier=live)
            if (done) state.message?.takeUnless { it.startsWith("Shiftproof v2") || it.startsWith("Shiftproof v1") }
                ?.let { Text(it, modifier=live) }
            TextButton(onClick={uri.openUri("https://www.coingecko.com/en/api")}) { Text("Rates by CoinGecko API ↗") }
            if (!idle) TextButton(enabled=enabled, onClick={confirm=true}) { Text("Clear shift & start over") }
        }
        if (example) AlertDialog(
            onDismissRequest={example=false},
            title={Text("Sample · event photography")},
            text={Text("8 min 14 sec at USD 36/hour = USD 4.94.\n\nAt clock-in: 0.085808581 SOL\nAt clock-out: 0.086062718 SOL\n\nThe closing rate sets the invoice. SOL fell from USD 57.57 to 57.40, so the client owes more SOL for the same work. If SOL rises, they owe less.\n\nFictional shift · recorded CoinGecko marks, 12 Dec 2026. No payment.")},
            confirmButton={TextButton(onClick={example=false}) { Text("Back to my shift") }},
        )
        if (confirm) AlertDialog(
            onDismissRequest={confirm=false},
            title={Text("Delete this shift?")},
            text={Text("Save a copy first. The invoice and original photo will be removed from this phone.")},
            confirmButton={
                TextButton(onClick={
                    prefs.edit().clear().apply()
                    photo.delete()
                    pending.delete()
                    stopShiftNotification()
                    reset()
                }) { Text("Delete") }
            },
            dismissButton={TextButton(onClick={confirm=false}) { Text("Keep") }},
        )
    }
}
