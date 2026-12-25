import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../network/http_client.dart';
import 'app_config.dart';

const kServerAddressError =
    'O endereço do servidor não está configurado corretamente. '
    'Procure o administrador do sistema.';

/// Aceita somente endereços HTTP absolutos, sem credenciais ou espaços.
bool isValidServerAddress(String address) {
  if (address.isEmpty || address.trim() != address || address.contains(' ')) {
    return false;
  }
  try {
    final uri = Uri.parse(address);
    return (uri.scheme == 'http' || uri.scheme == 'https') &&
        uri.hasAuthority &&
        uri.host.isNotEmpty &&
        uri.userInfo.isEmpty &&
        uri.port > 0 &&
        uri.port <= 65535 &&
        !uri.hasQuery &&
        !uri.hasFragment;
  } on FormatException {
    return false;
  }
}

final serverConfigurationErrorProvider = Provider<String?>((ref) {
  if (!kIsRemoteAuth) return null;
  if (!isValidServerAddress(kDefaultApiBaseUrl)) return kServerAddressError;
  if (!kIsDevMode && Uri.parse(kDefaultApiBaseUrl).scheme != 'https') {
    return kServerAddressError;
  }
  return null;
});

/// O portal é independente da API: sua ausência não bloqueia o técnico.
final authorityConfigurationErrorProvider = Provider<String?>((ref) {
  final apiError = ref.watch(serverConfigurationErrorProvider);
  if (apiError != null) return apiError;
  if (!isValidServerAddress(kDefaultPortalBaseUrl)) return kServerAddressError;
  if (!kIsDevMode) {
    final portal = Uri.parse(kDefaultPortalBaseUrl);
    final host = portal.host.toLowerCase();
    if (portal.scheme != 'https' ||
        host == '10.0.2.2' ||
        host == '10.0.3.2' ||
        host == 'localhost' ||
        host == '127.0.0.1' ||
        host == '::1' ||
        host == '[::1]') {
      return kServerAddressError;
    }
  }
  return null;
});
