package com.shiftproof

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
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
import androidx.core.content.FileProvider
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.solanamobile.seekerconnect.compose.SeekerConnectDialogs
import kotlinx.coroutines.*
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.time.Instant
import java.util.Locale

private val ink = Color(0xff103d34)
private val paper = Color(0xfffaf7ed)
private val lime = Color(0xffcef884)
private fun now() = Instant.now().epochSecond
private suspend fun rate(unit: String) = withContext(Dispatchers.IO) {
    val conn = URL("${BuildConfig.SERVER}/rates").openConnection() as HttpURLConnection
    try {
        conn.connectTimeout = 8000
        conn.readTimeout = 12000
        conn.instanceFollowRedirects = false
        check(conn.responseCode == 200)
        val data = JSONObject(conn.inputStream.bufferedReader().use { it.readText() })
        val mark = Mark(data.getString(unit.lowercase()).toBigDecimal(), data.getLong("last_updated_at"))
        check(mark.validAt(now()))
        mark
    } finally { conn.disconnect() }
}

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        androidx.activity.SystemBarStyle.light(0, 0).let { enableEdgeToEdge(it, it) }
        setContent {
            MaterialTheme(colorScheme = lightColorScheme(primary=ink, background=paper, onBackground=ink, surface=paper)) {
                val vm: MainViewModel = viewModel()
                val state by vm.uiState.collectAsStateWithLifecycle()
                var version by remember { mutableIntStateOf(0) }
                key(version) { Shift(vm,state) { version++ } }
                SeekerConnectDialogs(vm.dialogs)
            }
        }
    }

    @Composable
    private fun Shift(vm: MainViewModel, state: WalletUiState, reset: () -> Unit) {
        val prefs = remember { getSharedPreferences("shift",0) }
        val scope = rememberCoroutineScope()
        val uri = LocalUriHandler.current
        val folder = remember { File(filesDir,"evidence").apply { mkdirs() } }
        val photo = remember { File(folder,"shift.jpg") }
        val pending = remember { File(folder,"pending.jpg") }
        fun content(f: File) = FileProvider.getUriForFile(this,"$packageName.photos", f)
        var job by rememberSaveable { mutableStateOf(prefs.getString("job","")!!) }
        var unit by rememberSaveable { mutableStateOf(prefs.getString("unit","USD")!!) }
        var hourly by rememberSaveable { mutableStateOf(prefs.getString("hourly","30")!!) }
        var start by remember { mutableLongStateOf(prefs.getLong("start",0L)) }
        var end by remember { mutableLongStateOf(prefs.getLong("end",0L)) }
        var hash by remember { mutableStateOf(prefs.getString("hash","none")!!) }
        fun mark(key: String) = prefs.getString(key,null)?.let { Mark(it.toBigDecimal(),prefs.getLong(key+"At",0)) }
        var open by remember { mutableStateOf(mark("open")) }
        var close by remember { mutableStateOf(mark("close")) }
        var clock by remember { mutableLongStateOf(now()) }
        var loading by remember { mutableStateOf(false) }
        var error by remember { mutableStateOf("") }
        var confirm by remember { mutableStateOf(false) }
        var example by rememberSaveable { mutableStateOf(false) }
        val idle = start == 0L
        val done = end != 0L
        val enabled = !state.isLoading && !loading
        val signed = prefs.getString("signed",null)
        val address = state.address
        val elapsed = if(idle) 0L else ((if(done) end else clock)-start).coerceAtLeast(0)
        val amount = hourly.toBigDecimalOrNull()?.times(elapsed.toBigDecimal())?.divide(3600.toBigDecimal(),2,java.math.RoundingMode.HALF_UP)
        val camera = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { ok ->
            if(ok && !done) {
                loading=true
                scope.launch {
                    try {
                        val digest = withContext(Dispatchers.IO) {
                            check(pending.length()>0)
                            val sha = MessageDigest.getInstance("SHA-256")
                            pending.inputStream().use { source ->
                                val bytes = ByteArray(65536)
                                while(true) {
                                    val n = source.read(bytes)
                                    if(n < 0) break
                                    sha.update(bytes,0,n)
                                }
                            }
                            check(pending.renameTo(photo))
                            sha.digest().joinToString("") { "%02x".format(it) }
                        }
                        hash=digest
                        prefs.edit().putString("hash",digest).apply()
                    } catch (_: Exception) { error="Could not save photo. Try again." }
                    finally { loading=false }
                }
            } else pending.delete()
        }
        LaunchedEffect(start,end) {
            while(!idle && !done) { clock=now(); delay(1000) }
        }
        fun punch() {
            if(!enabled || done) return
            loading=true
            error=""
            val stamp=now()
            scope.launch {
                try {
                    val value=rate(unit)
                    check(value.validAt(stamp))
                    val k=if(idle) "open" else "close"
                    val edit=prefs.edit().putString(k,value.price.toPlainString()).putLong(k+"At",value.time)
                    if(idle) {
                        open=value
                        start=stamp
                        edit.putString("job",job).putString("unit",unit).putString("hourly",hourly).putLong("start",stamp)
                    } else {
                        require(stamp>start)
                        end=stamp
                        close=value
                        edit.putLong("end",stamp)
                    }
                    edit.apply()
                } catch (_: Exception) {
                    error=if(idle) "No fresh SOL rate. Check the rate server and clock, then retry. Timer not started."
                          else "Clock-out failed. Timer still running. Check the rate server and device clock before retrying."
                }
                finally { loading=false }
            }
        }
        Column(Modifier.fillMaxSize().background(paper).safeDrawingPadding().imePadding()
            .verticalScroll(rememberScrollState()).padding(22.dp),verticalArrangement=Arrangement.spacedBy(14.dp)) {
            Row(Modifier.fillMaxWidth(),verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.SpaceBetween) {
                Text("Shiftproof",fontWeight=FontWeight.Black,fontSize=27.sp,letterSpacing=(-1).sp,color=ink)
                if(address!=null) OutlinedButton(enabled=enabled,onClick={vm.disconnect()}) { Text("Disconnect") }
            }
            Text(if(BuildConfig.SERVER.startsWith("http:"))"Local demo · requires a linked rate server" else "Devnet · signed messages only",
                fontSize=13.sp,color=ink)
            if(idle) Text("Track a job in local currency. Send a signed SOL invoice.",fontSize=22.sp,lineHeight=27.sp,fontWeight=FontWeight.Bold,color=ink)
            Column(Modifier.fillMaxWidth().background(ink,RoundedCornerShape(24.dp)).padding(22.dp),
                verticalArrangement=Arrangement.spacedBy(8.dp)) {
                Text(when {signed!=null->"SIGNED / NOT PAID"; done->"CLOCKED OUT"; idle->"NEW SHIFT"; else->"ON THE CLOCK"},
                    color=lime,fontFamily=FontFamily.Monospace,letterSpacing=2.sp)
                Text(String.format(Locale.US,"%02d:%02d:%02d",elapsed/3600,elapsed/60%60,elapsed%60),
                    color=Color.White,fontSize=45.sp,fontWeight=FontWeight.Bold,fontFamily=FontFamily.Monospace)
                Text(if(idle) "No wallet needed to clock in." else "$unit ${amount?.toPlainString()}  ·  $hourly / hr",color=lime,fontSize=17.sp)
            }
            if(idle) {
                OutlinedTextField(job,{ if(it.length<=45 && it.none { c->c.isISOControl() || c=='\u2028' || c=='\u2029' }) job=it },
                    enabled=enabled,label={Text("Job or client")},placeholder={Text("Event photography")},modifier=Modifier.fillMaxWidth(),singleLine=true)
                Row(Modifier.fillMaxWidth(), horizontalArrangement=Arrangement.SpaceBetween) {
                    listOf("USD","INR","EUR","GBP").forEach {
                        FilterChip(selected=unit==it,onClick={unit=it},enabled=enabled,label={Text(it)})
                    }
                }
                OutlinedTextField(hourly,{if(it.matches(Regex("[0-9]{0,7}(\\.[0-9]{0,2})?")))hourly=it},
                    label={Text("Hourly rate · $unit")},modifier=Modifier.fillMaxWidth(),enabled=enabled,
                    singleLine=true,keyboardOptions=KeyboardOptions(keyboardType=KeyboardType.Decimal))
                if(hourly.toBigDecimalOrNull()?.signum()!=1) Text("Enter a rate above zero, with up to two decimals.",color=MaterialTheme.colorScheme.error)
                else if(job.isBlank()) Text("Add a job name to start the timer.",fontSize=14.sp)
                Button(modifier=Modifier.fillMaxWidth().height(54.dp),onClick={punch()},
                    enabled=enabled && job.isNotBlank() && hourly.toBigDecimalOrNull()?.signum()==1) {
                    Text(if(loading) "Getting rate…" else "Clock in")
                }
                TextButton(onClick={example=true},enabled=enabled){ Text("See a sample invoice") }
                Text("We record SOL at both ends of your shift. The closing rate sets your invoice. You’ll sign a message, never a transfer.")
            } else {
                Text(job,fontWeight=FontWeight.Bold,fontSize=24.sp)
                Text("Open · $unit $open",fontSize=13.sp)
                if(!done) {
                    OutlinedButton(modifier=Modifier.fillMaxWidth(),enabled=enabled,onClick={
                        try { camera.launch(content(pending)) }
                        catch (_: Exception) { error="Camera unavailable. A photo is optional." }
                    }) { Text(if(hash=="none")"Add work photo" else "Replace photo · ${hash.take(8)}…") }
                    Text("The photo stays on your phone. Only its fingerprint goes on the invoice.",fontSize=14.sp)
                    if(amount?.signum()!=1) Text("Clock-out unlocks when the total reaches one cent.",fontSize=14.sp)
                    Button(modifier=Modifier.fillMaxWidth().height(54.dp),enabled=enabled && (amount?.signum()?:0)>0,onClick={punch()}) {
                        Text(if(loading)"Getting rate…" else "Clock out & quote")
                    }
                } else {
                    val invoice=Invoice(job,unit,hourly.toBigDecimal(),start,end,open!!,close!!,hash)
                    Text("Close · $unit $close",fontSize=13.sp)
                    Text("${invoice.due.toPlainString()} SOL",color=ink,fontSize=28.sp,fontWeight=FontWeight.Bold)
                    Text("At the opening rate: ${invoice.atOpen.toPlainString()} SOL. Your $unit total stays fixed.")
                    if(signed!=null) {
                        Button(modifier=Modifier.fillMaxWidth(),onClick={
                            startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).apply {
                                type="text/plain";putExtra(Intent.EXTRA_TEXT,signed)
                            },"Share signed invoice"))
                        }) { Text("Share signed invoice") }
                        if(hash!="none") OutlinedButton(onClick={
                            startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).apply {
                                type="image/jpeg"; putExtra(Intent.EXTRA_STREAM,content(photo))
                                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                            },"Send original image including metadata"))
                        }) { Text("Share photo separately · includes metadata") }
                        SelectionContainer { Text(signed,fontFamily=FontFamily.Monospace,fontSize=12.sp) }
                    } else if(address==null) {
                        Text("Connect a Solana wallet to sign this invoice. No funds move. The signature is not proof of payment.")
                        Button(onClick={vm.connect(this@MainActivity)},enabled=enabled){Text("Connect to sign")}
                    } else if(invoice.due.signum()>0) {
                        val message=invoice.message(address)
                        Text(message,fontFamily=FontFamily.Monospace,fontSize=12.sp)
                        Button(onClick={vm.signInvoice(this@MainActivity,invoice)},enabled=enabled,modifier=Modifier.fillMaxWidth()){
                            Text("Sign invoice · no funds move")
                        }
                    } else Text("Amount below one lamport. Start again.")
                }
            }
            val status=Modifier.semantics { liveRegion=LiveRegionMode.Polite }
            if(error.isNotBlank()) Text(error,modifier=status,color=MaterialTheme.colorScheme.error)
            if(state.isLoading) Text("Waiting for your wallet…",modifier=status)
            if(done) state.message?.takeUnless { it.startsWith("Shiftproof v1") }?.let { Text(it,modifier=status) }
            TextButton(onClick={uri.openUri("https://www.coingecko.com/en/api")}){Text("Rates by CoinGecko API ↗")}
            if(!idle)TextButton(enabled=enabled,onClick={confirm=true}){Text("Clear shift & start over")}
        }
        if(example) AlertDialog(onDismissRequest={example=false},title={Text("Sample · event photography")},
            text={Text("8 min 14 sec at USD 36/hour = USD 4.94.\n\nAt clock-in: 0.085808581 SOL\nAt clock-out: 0.086062718 SOL\n\nThe closing rate sets the invoice. SOL fell from USD 57.57 to 57.40, so the client owes more SOL for the same work. If SOL rises, they owe less.\n\nFictional shift · CoinGecko API, 12 Dec 2026, 18:13–18:21 UTC. No payment.")},
            confirmButton={ TextButton(onClick={example=false}){Text("Back to my shift")} })
        if(confirm) AlertDialog(onDismissRequest={confirm=false},title={Text("Delete this shift?")},
            text={Text("Save a copy first. The invoice and original photo will be removed from this phone.")},
            confirmButton={ TextButton(onClick={prefs.edit().clear().apply();photo.delete();pending.delete();reset()}){Text("Delete")} },
            dismissButton={ TextButton(onClick={confirm=false}){Text("Keep")} })
    }
}
