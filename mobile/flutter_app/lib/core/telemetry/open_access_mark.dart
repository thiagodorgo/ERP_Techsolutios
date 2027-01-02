import 'dart:convert';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';

/// O acesso aberto no aparelho e a última hora em que o app estava vivo.
typedef OpenAccess = ({String tenantId, String userId, DateTime lastSeenAt});

/// Fechar o app (ou o sistema encerrá-lo) não dá tempo de gravar a saída. A
/// marca fica no aparelho enquanto o acesso está aberto; a execução seguinte
/// encontra a que sobrou e registra a saída na última hora conhecida.
class OpenAccessMark {
  OpenAccessMark({FlutterSecureStorage storage = const FlutterSecureStorage()})
    : _storage = storage;

  static const _key = 'erp.telemetry.open_access';

  final FlutterSecureStorage _storage;
  Future<OpenAccess?>? _leftover;
  Future<void> _writes = Future<void>.value();

  /// O acesso que sobrou da execução anterior, entregue uma única vez.
  Future<OpenAccess?> takeLeftover() async {
    final reading = _leftover ??= _readLeftover();
    final left = await reading;
    if (!identical(reading, _leftover)) return null; // outro já levou
    _leftover = Future<OpenAccess?>.value();
    return left;
  }

  Future<OpenAccess?> _readLeftover() async {
    try {
      return _decode(await _storage.read(key: _key));
    } catch (_) {
      return null; // Armazenamento indisponível não atrapalha a captura.
    }
  }

  /// Guarda o acesso de agora; nulo apaga a marca. [current] é lido na vez da
  /// gravação: a última situação é a que fica.
  Future<void> write(OpenAccess? Function() current) =>
      _writes = _writes.then((_) async {
        try {
          // FlutterSecureStorage trata valor nulo como exclusão da chave.
          await _storage.write(key: _key, value: _encode(current()));
        } catch (_) {
          // Sem gravar agora, a próxima cadência tenta de novo.
        }
      });

  static String? _encode(OpenAccess? access) => access == null
      ? null
      : jsonEncode([
          access.tenantId,
          access.userId,
          access.lastSeenAt.millisecondsSinceEpoch,
        ]);

  static OpenAccess? _decode(String? raw) {
    if (raw == null) return null;
    try {
      if (jsonDecode(raw) case [String tenantId, String userId, int at]) {
        return (
          tenantId: tenantId,
          userId: userId,
          lastSeenAt: DateTime.fromMillisecondsSinceEpoch(at, isUtc: true),
        );
      }
    } on FormatException {
      // Marca ilegível: não há o que registrar.
    }
    return null;
  }
}
