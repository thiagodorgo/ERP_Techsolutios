package br.com.erptechsolutions.flutter_app

import android.content.pm.PackageManager
import android.content.pm.Signature
import android.os.Build
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import java.security.MessageDigest

class MainActivity : FlutterActivity() {
    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "erp_techsolutions/app_identity")
            .setMethodCallHandler { call, result ->
                if (call.method != "read") {
                    result.notImplemented()
                } else {
                    val certificate = signingCertificateSha1()
                    if (certificate == null) {
                        result.error("identity_unavailable", null, null)
                    } else {
                        result.success(mapOf("package" to packageName, "certificate" to certificate))
                    }
                }
            }
    }

    // SHA-1 da assinatura do app instalado, maiúsculo e com dois-pontos. Nulo quando não dá para ler.
    private fun signingCertificateSha1(): String? = try {
        currentSignature()?.let { signature ->
            MessageDigest.getInstance("SHA-1").digest(signature.toByteArray())
                .joinToString(":") { "%02X".format(it.toInt() and 0xff) }
        }
    } catch (_: Exception) {
        null
    }

    private fun currentSignature(): Signature? =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            packageManager.getPackageInfo(packageName, PackageManager.GET_SIGNING_CERTIFICATES)
                .signingInfo?.apkContentsSigners?.firstOrNull()
        } else {
            @Suppress("DEPRECATION")
            packageManager.getPackageInfo(packageName, PackageManager.GET_SIGNATURES)
                .signatures?.firstOrNull()
        }
}
