import 'package:flutter_riverpod/flutter_riverpod.dart';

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

/// Ponto de junção com patsrv/patweb: sobrescrever com a resposta da sessão
/// viva. Até a junção, fechado em produção e substituído só nos testes.
final yardOperationAccessProvider = Provider<YardOperationAccess>(
  (_) => const YardOperationAccess(),
);

String fieldOperationHome({required bool tow, required bool yard}) => yard
    ? (tow ? '/field-operations' : '/yard-operation')
    : (tow ? '/' : '/web-only');
