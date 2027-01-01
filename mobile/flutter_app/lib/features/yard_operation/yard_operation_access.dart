import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'yard_operation_access_stub.dart'
    if (dart.library.io) 'yard_operation_access_native.dart'
    as platform;

/// Projeção de access.yard do bootstrap. Não deriva acesso de papel ou nome.
class YardOperationAccess {
  const YardOperationAccess({
    this.enabled = false,
    this.reason,
    this.yards = const [],
  });

  final bool enabled;
  final String? reason;
  final List<({String id, String name})> yards;

  factory YardOperationAccess.fromJson(Object? value) {
    if (value is! Map) return const YardOperationAccess();
    return YardOperationAccess(
      enabled: value['enabled'] == true,
      reason: value['reason'] is String ? value['reason'] as String : null,
      yards: [
        if (value['yards'] is List)
          for (final yard in value['yards'] as List)
            if (yard is Map && yard['id'] is String && yard['name'] is String)
              (id: yard['id'] as String, name: yard['name'] as String),
      ],
    );
  }
}

/// No app, a resposta do bootstrap é sempre da sessão viva. Campo ausente
/// mantém fechado até a junção com patsrv. Na web, patweb injeta a projeção da
/// sessão em memória. Testes usam dublê do mesmo contrato.
final yardOperationAccessProvider = Provider<YardOperationAccess>(
  platform.createYardOperationAccess,
);

String fieldOperationHome({required bool tow, required bool yard}) => yard
    ? (tow ? '/field-operations' : '/yard-operation')
    : (tow ? '/' : '/web-only');
