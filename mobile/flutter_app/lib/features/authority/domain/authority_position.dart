import 'dart:math' as math;

/// Onde o celular está, lido na hora. Vive só na memória da tela: não vai para
/// a guarda do aparelho.
class AuthorityFix {
  const AuthorityFix({
    required this.latitude,
    required this.longitude,
    required this.accuracy,
  });

  final double latitude;
  final double longitude;

  /// Margem de erro em metros.
  final double accuracy;

  /// A posição em texto, para o local do pedido quando não há endereço.
  String get readable {
    final margin = accuracy > 0 ? ' (margem de ${accuracy.round()} m)' : '';
    return 'Posição do celular: ${latitude.toStringAsFixed(6)}, '
        '${longitude.toStringAsFixed(6)}$margin';
  }

  /// Distância aproximada em metros (basta para trechos curtos).
  double metersTo(AuthorityFix other) {
    const perDegree = 111320.0;
    final north = (other.latitude - latitude) * perDegree;
    final east =
        (other.longitude - longitude) *
        perDegree *
        math.cos(latitude * math.pi / 180);
    return math.sqrt(north * north + east * east);
  }
}

/// Até esta distância o endereço já consultado continua valendo.
const double kAuthoritySamePlaceMeters = 30;

/// Por que não há posição agora.
enum AuthorityPositionProblem {
  serviceOff,
  denied,
  deniedForever,
  unavailable,

  /// Este aparelho não usa a posição (na web).
  unsupported,
}
