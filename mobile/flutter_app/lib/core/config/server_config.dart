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
  if (!kIsRemoteAuth || isValidServerAddress(kDefaultApiBaseUrl)) return null;
  return kServerAddressError;
});
