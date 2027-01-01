import 'package:flutter/services.dart';

/// O único endereço que recebe a identificação do app: o mapa da AWS.
const String awsMapAddress =
    r'^https://maps\.geo\.[a-z0-9-]+\.amazonaws\.com(?::443)?/';

bool isAwsMapStyle(String style) => RegExp(awsMapAddress).hasMatch(style);

typedef NavMapIdentity = Future<Map<String, String>> Function();

const MethodChannel _channel = MethodChannel('erp_techsolutions/app_identity');
final RegExp _certificate = RegExp(r'^(?:[0-9A-F]{2}:){19}[0-9A-F]{2}$');

/// Pacote e assinatura do app instalado, lidos do próprio aparelho. A AWS recusa
/// o bloco de mapa sem eles; leitura falha ou fora do formato é erro.
Future<Map<String, String>> readNavMapIdentity() async {
  final value = await _channel.invokeMapMethod<String, String>('read');
  final package = value?['package'] ?? '';
  final certificate = value?['certificate'] ?? '';
  if (package.isEmpty || !_certificate.hasMatch(certificate)) {
    throw StateError('app_identity_unavailable');
  }
  return {'X-Android-Package': package, 'X-Android-Cert': certificate};
}
