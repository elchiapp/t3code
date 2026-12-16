package expo.modules.t3attestation

import android.hardware.biometrics.BiometricPrompt
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.security.spec.X509EncodedKeySpec

internal object ApprovalKey {
  private const val alias = "t3-attested.approval.v2"
  private fun encode(b: ByteArray) = Base64.encodeToString(b, Base64.NO_WRAP)
  private fun store() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

  fun publicKey(create: Boolean): String {
    require(Build.VERSION.SDK_INT >= Build.VERSION_CODES.R)
    if (!store().containsAlias(alias)) {
      require(create)
      val options = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
        .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
        .setDigests(KeyProperties.DIGEST_SHA256)
        .setUserAuthenticationRequired(true)
        .setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG or KeyProperties.AUTH_DEVICE_CREDENTIAL)
        .build()
      KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC,"AndroidKeyStore").apply {
        initialize(options)
      }.generateKeyPair()
    }
    val encoded = store().getCertificate(alias).publicKey.encoded
    require(encoded.size == 91 && encoded[26] == 4.toByte())
    return encode(encoded.copyOfRange(26,91))
  }
  fun signer(): Signature = Signature.getInstance("SHA256withECDSA").apply {
    initSign(store().getKey(alias, null) as PrivateKey)
  }
  fun sign(crypto: BiometricPrompt.CryptoObject, text: String): String {
    val signature = requireNotNull(crypto.signature)
    signature.update(text.toByteArray(Charsets.UTF_8))
    return encode(signature.sign())
  }
  fun verify(peer: String, text: String, value: String): Boolean = try {
    val prefix = Base64.decode("MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgA=", Base64.DEFAULT)
    val raw = Base64.decode(peer, Base64.NO_WRAP)
    require(raw.size == 65 && raw[0] == 4.toByte())
    val key = KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(prefix + raw))
    Signature.getInstance("SHA256withECDSA").run {
      initVerify(key)
      update(text.toByteArray(Charsets.UTF_8))
      verify(Base64.decode(value,Base64.NO_WRAP))
    }
  } catch (_: Exception) { false }
}
