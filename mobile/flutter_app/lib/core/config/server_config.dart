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

/// Identifica hosts locais em ambas as configurações de produção.
bool isLocalServerHost(String host) {
  var normalized = host.toLowerCase();
  if (normalized.endsWith('.')) {
    normalized = normalized.substring(0, normalized.length - 1);
  }
  if (normalized == 'localhost') return true;

  List<int> bytes;
  try {
    bytes = Uri.parseIPv4Address(normalized);
  } on FormatException {
    try {
      final ipv6 = Uri.parseIPv6Address(normalized);
      if (ipv6.take(15).every((byte) => byte == 0) && ipv6[15] == 1) {
        return true;
      }
      if (ipv6.take(10).every((byte) => byte == 0) &&
          ipv6[10] == 255 &&
          ipv6[11] == 255) {
        bytes = ipv6.sublist(12);
      } else {
        return false;
      }
    } on FormatException {
      return false;
    }
  }
  return bytes[0] == 127 ||
      bytes.every((byte) => byte == 0) ||
      (bytes[0] == 10 &&
          bytes[1] == 0 &&
          (bytes[2] == 2 || bytes[2] == 3) &&
          bytes[3] == 2);
}

final serverConfigurationErrorProvider = Provider<String?>((ref) {
  if (!kIsRemoteAuth) return null;
  if (!isValidServerAddress(kDefaultApiBaseUrl)) return kServerAddressError;
  if (!kIsDevMode) {
    final api = Uri.parse(kDefaultApiBaseUrl);
    if (api.scheme != 'https' ||
        isLocalServerHost(api.host) ||
        (api.path.isNotEmpty && api.path != '/')) {
      return kServerAddressError;
    }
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
    if (portal.scheme != 'https' || isLocalServerHost(portal.host)) {
      return kServerAddressError;
    }
  }
  return null;
});
