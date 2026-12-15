package com.shiftproof

import android.app.Application
import androidx.activity.ComponentActivity
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.viewModelScope
import com.funkatronics.encoders.Base58
import com.solanamobile.seekerconnect.DappIdentity
import com.solanamobile.seekerconnect.SeekerConnect
import com.solanamobile.seekerconnect.SeekerConnectConfig
import com.solanamobile.seekerconnect.SeekerConnectException
import com.solanamobile.seekerconnect.android.MwaSeekerLink
import com.solanamobile.seekerconnect.android.SharedPreferencesAuthorizationCache
import com.solanamobile.seekerconnect.compose.SeekerConnectDialogState
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.launchIn
import kotlinx.coroutines.flow.onEach
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class WalletUiState(
    val address: String? = null,
    val isLoading: Boolean = false,
    val message: String? = null,
)

private class InvalidWalletSignatureException :
    Exception("The wallet returned an invalid signature. Try signing again.")

class MainViewModel(application: Application, private val cluster: String) : AndroidViewModel(application) {

    val dialogs = SeekerConnectDialogState()

    private val seekerConnect = SeekerConnect(
        SeekerConnectConfig(
            identity = DappIdentity("Shiftproof", if (BuildConfig.SERVER.startsWith("https:")) BuildConfig.SERVER else "https://localhost", "favicon.ico"),
            chain = "solana:$cluster",
        ),
        MwaSeekerLink(application),
        SharedPreferencesAuthorizationCache(application, "shiftproof-wallet-$cluster"),
        dialogs,
    )

    private val _uiState = MutableStateFlow(WalletUiState())
    val uiState: StateFlow<WalletUiState> = _uiState.asStateFlow()

    init {
        seekerConnect.authorization
            .onEach { authorization -> _uiState.update { it.copy(address = authorization?.accounts?.first()?.address) } }
            .launchIn(viewModelScope)
        viewModelScope.launch { seekerConnect.restore() }
    }

    fun connect(host: ComponentActivity) = host.lifecycleScope.launch {
        perform { seekerConnect.connect(host); null }
    }

    fun signInvoice(host: ComponentActivity, invoice: Invoice) = host.lifecycleScope.launch {
        perform {
            val address = checkNotNull(_uiState.value.address)
            val storage = getApplication<Application>().getSharedPreferences("shift",0)
            check(
                !storage.contains("signed") &&
                    shiftCluster(storage.getString("cluster", "devnet")) == cluster &&
                    storage.getLong("end",0)==invoice.end &&
                    storage.getString("reference",null)==invoice.reference,
            )
            val message = invoice.message(address, cluster)
            val bytes = message.encodeToByteArray()
            val signed = seekerConnect.signMessages(host, listOf(address), listOf(bytes)).single()
            // Wallets return either the bare signature or the message followed by it.
            if (!(signed.size==64 || (signed.size==bytes.size+64 && signed.copyOf(bytes.size).contentEquals(bytes)))) {
                throw InvalidWalletSignatureException()
            }
            val signature = signed.copyOfRange(signed.size-64, signed.size)
            if (!verifyEd25519Signature(address, bytes, signature)) throw InvalidWalletSignatureException()
            check(
                storage.getLong("end",0)==invoice.end &&
                    shiftCluster(storage.getString("cluster", "devnet")) == cluster &&
                    storage.getString("reference",null)==invoice.reference,
            )
            val receipt = "$message\nSignature: ${Base58.encodeToString(signature)}"
            storage.edit().putString("signed",receipt).putString("payTo",address)
                .putString("signedSkr", invoice.skr?.toPlainString()).apply()
            receipt
        }
    }

    fun disconnect() = viewModelScope.launch {
        perform { seekerConnect.disconnect(); null }
    }

    private suspend fun perform(action: suspend () -> String?) {
        if (_uiState.value.isLoading) return
        _uiState.update { it.copy(isLoading = true, message = null) }
        try {
            val message = action()
            _uiState.update { it.copy(message = message) }
        } catch (e: InvalidWalletSignatureException) {
            _uiState.update { it.copy(message = e.message) }
        } catch (e: SeekerConnectException) {
            val status = when (e.code) {
                SeekerConnectException.Code.REQUEST_DECLINED, SeekerConnectException.Code.CANCELLED,
                SeekerConnectException.Code.AUTHORIZATION_DECLINED -> "Cancelled. Your shift is unchanged. Retry when ready."
                SeekerConnectException.Code.NO_WALLET_FOUND -> "Install a compatible Solana wallet to sign. Your shift stays here."
                else -> "Wallet request incomplete. Check your wallet and try again."
            }
            _uiState.update { it.copy(message = status) }
        } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
        } catch (e: Exception) {
            _uiState.update { it.copy(message = "Wallet unavailable. Try connecting again.") }
        } finally {
            _uiState.update { it.copy(isLoading = false) }
        }
    }
}
