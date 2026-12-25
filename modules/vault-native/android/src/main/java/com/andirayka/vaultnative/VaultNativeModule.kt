package com.andirayka.vaultnative

import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.PersistableBundle
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyInfo
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import android.view.WindowManager
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_STRONG
import androidx.biometric.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.security.KeyStore
import java.security.SecureRandom
import java.util.concurrent.atomic.AtomicLong
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.GCMParameterSpec

private const val KEYSTORE = "AndroidKeyStore"
private const val ALIAS = "vault-device-secret"
private const val IV_BYTES = 12
private const val LOCK_AFTER_MS = 30_000L
private const val AUTH = BIOMETRIC_STRONG or DEVICE_CREDENTIAL

class KeyLostException :
  CodedException("ERR_KEY_LOST", "Android disabled the key of this vault, or it is gone", null)

class VaultNativeModule : Module() {
  private val random = SecureRandom()
  private val served = AtomicLong(0)
  private val main = Handler(Looper.getMainLooper())
  private val lock = Runnable { sendEvent("onBackgroundTimeout") }
  private val clearClipboard = Runnable { clipboard().clearPrimaryClip() }

  override fun definition() = ModuleDefinition {
    Name("VaultNative")
    Events("onBackgroundTimeout")

    // ---- randomness: the only source in the app ----

    Function("randomBytes") { count: Int ->
      ByteArray(count).also {
        random.nextBytes(it)
        served.addAndGet(count.toLong())
      }
    }

    // `served` lets the app prove that a call really came here.
    Function("randomInfo") {
      mapOf("algorithm" to random.algorithm, "provider" to random.provider.name, "served" to served.get().toDouble())
    }

    // ---- the device secret, encrypted with a Keystore key that needs the person ----

    Function("canAuthenticate") {
      BiometricManager.from(context()).canAuthenticate(AUTH) == BiometricManager.BIOMETRIC_SUCCESS
    }

    Function("hasSecret") { secretFile().baseFile.exists() }

    AsyncFunction("saveSecret") { secret: ByteArray, title: String, promise: Promise ->
      val cipher = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, createKey()) }
      authenticate(title, cipher, promise) {
        val box = it.iv + it.doFinal(secret)
        secret.fill(0)
        write(secretFile(), box)
        promise.resolve(null)
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("loadSecret") { title: String, promise: Promise ->
      val box = secretFile().readFully()
      val spec = GCMParameterSpec(128, box, 0, IV_BYTES)
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      try {
        cipher.init(Cipher.DECRYPT_MODE, existingKey(), spec)
      } catch (e: KeyPermanentlyInvalidatedException) {
        throw KeyLostException()
      }
      authenticate(title, cipher, promise) {
        promise.resolve(it.doFinal(box, IV_BYTES, box.size - IV_BYTES))
      }
    }.runOnQueue(Queues.MAIN)

    /** What Android says about the key. This is a report, not a proof. */
    Function("keyInfo") {
      val key = keyStore().getKey(ALIAS, null) as? SecretKey ?: return@Function null
      val info = SecretKeyFactory.getInstance(key.algorithm, KEYSTORE).getKeySpec(key, KeyInfo::class.java) as KeyInfo
      mapOf(
        "securityLevel" to when (info.securityLevel) {
          KeyProperties.SECURITY_LEVEL_STRONGBOX -> "strongbox"
          KeyProperties.SECURITY_LEVEL_TRUSTED_ENVIRONMENT -> "trusted_environment"
          KeyProperties.SECURITY_LEVEL_SOFTWARE -> "software"
          KeyProperties.SECURITY_LEVEL_UNKNOWN_SECURE -> "unknown_secure"
          else -> "unknown"
        },
        "authRequired" to info.isUserAuthenticationRequired,
        "exportable" to (key.encoded != null),
      )
    }

    // ---- the state file: written completely or not at all ----

    AsyncFunction("readState") {
      val file = stateFile()
      if (file.baseFile.exists()) file.readFully().toString(Charsets.UTF_8) else null
    }

    AsyncFunction("writeState") { text: String -> write(stateFile(), text.toByteArray()) }

    AsyncFunction("eraseAll") {
      keyStore().deleteEntry(ALIAS)
      secretFile().delete()
      stateFile().delete()
    }

    // ---- hygiene ----

    AsyncFunction("setScreenSecure") { secure: Boolean ->
      val window = activity().window
      if (secure && !BuildConfig.ALLOW_SCREENSHOTS) {
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
      } else {
        window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("copySecret") { text: String, clearAfterMs: Int ->
      val clip = ClipData.newPlainText("Vault", text)
      clip.description.extras = PersistableBundle().apply {
        putBoolean(ClipDescription.EXTRA_IS_SENSITIVE, true)
      }
      clipboard().setPrimaryClip(clip)
      // Clears whatever is there by then: an app in the background may not look at the clipboard.
      main.removeCallbacks(clearClipboard)
      main.postDelayed(clearClipboard, clearAfterMs.toLong())
    }.runOnQueue(Queues.MAIN)

    // JS timers stop in the background, so the lock timer runs here.
    OnActivityEntersBackground { main.postDelayed(lock, LOCK_AFTER_MS) }
    OnActivityEntersForeground { main.removeCallbacks(lock) }
  }

  private fun context(): Context = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  private fun activity() =
    appContext.currentActivity as? FragmentActivity ?: throw Exceptions.MissingActivity()

  private fun clipboard() = context().getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager

  private fun secretFile() = AtomicFile(File(context().noBackupFilesDir, "device-secret"))

  private fun stateFile() = AtomicFile(File(context().noBackupFilesDir, "state"))

  /** AtomicFile syncs the new file to disk before it replaces the old one. */
  private fun write(file: AtomicFile, bytes: ByteArray) {
    val out = file.startWrite()
    try {
      out.write(bytes)
      file.finishWrite(out)
    } catch (e: Exception) {
      file.failWrite(out)
      throw e
    }
  }

  private fun keyStore() = KeyStore.getInstance(KEYSTORE).apply { load(null) }

  private fun existingKey() = keyStore().getKey(ALIAS, null) as? SecretKey ?: throw KeyLostException()

  /** Not exportable, and every single use needs a strong biometric or the screen lock. */
  private fun createKey(): SecretKey {
    val spec = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
      .setKeySize(256)
      .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
      .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
      .setUserAuthenticationRequired(true)
      .setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG or KeyProperties.AUTH_DEVICE_CREDENTIAL)
      .build()
    return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE).apply { init(spec) }.generateKey()
  }

  /** The prompt unlocks this one cipher, once. A "yes" without the cipher would open nothing. */
  private fun authenticate(title: String, cipher: Cipher, promise: Promise, use: (Cipher) -> Unit) {
    val activity = activity()
    val callback = object : BiometricPrompt.AuthenticationCallback() {
      override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
        try {
          use(result.cryptoObject!!.cipher!!)
        } catch (e: Exception) {
          promise.reject("ERR_SECRET", "The device secret could not be used", e)
        }
      }

      override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
        val cancelled = errorCode == BiometricPrompt.ERROR_USER_CANCELED || errorCode == BiometricPrompt.ERROR_CANCELED
        promise.reject(if (cancelled) "ERR_CANCELLED" else "ERR_AUTH", errString.toString(), null)
      }
    }
    val info = BiometricPrompt.PromptInfo.Builder().setTitle(title).setAllowedAuthenticators(AUTH).build()
    BiometricPrompt(activity, ContextCompat.getMainExecutor(activity), callback)
      .authenticate(info, BiometricPrompt.CryptoObject(cipher))
  }
}
