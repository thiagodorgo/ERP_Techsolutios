import 'dart:typed_data';

// B-APP-AUTORIDADE-b — pedido de remoção: o que a pessoa escreveu, o que o
// servidor devolve em "Meus pedidos" e o que a tela mostra. Nada aqui recusa um
// pedido por falta de dado (decisão do dono): o que falta é só AVISADO.

/// O formulário (placa, local, motivo). Todos opcionais.
class AuthorityRemovalDraft {
  const AuthorityRemovalDraft({
    this.plate = '',
    this.location = '',
    this.reason = '',
  });

  final String plate;
  final String location;
  final String reason;

  /// O que falta, em palavras de gente (só informa).
  List<String> get missingLabels => [
    if (plate.trim().isEmpty) 'placa',
    if (location.trim().isEmpty) 'local',
    if (reason.trim().isEmpty) 'motivo',
  ];

  /// O corpo do contrato, SEM `client_action_id`: o que não foi escrito não vai.
  Map<String, Object?> toPayload() => {
    if (plate.trim().isNotEmpty) 'plate': plate.trim(),
    if (location.trim().isNotEmpty) 'location': location.trim(),
    if (reason.trim().isNotEmpty) 'reason': reason.trim(),
  };
}

class AuthorityRemovalPhotoInput {
  const AuthorityRemovalPhotoInput(this.bytes, this.fileName, this.contentType);

  final Uint8List bytes;
  final String fileName;
  final String contentType;
}

/// Recibo confirmado. Servidores v2 legados podem omitir a referência.
class AuthorityRemovalReceipt {
  const AuthorityRemovalReceipt({this.photoTargetRef, this.joined = false});

  final String? photoTargetRef;

  /// Já havia um pedido desta credencial em andamento para a placa.
  final bool joined;
}

/// As situações da tela. `waiting` e `failed` são só do app.
enum AuthorityRequestSituation { waiting, failed, sent, received, closed }

/// Valor desconhecido do servidor: "Enviado".
AuthorityRequestSituation authoritySituationFromServer(Object? raw) =>
    switch (raw) {
      'received' => AuthorityRequestSituation.received,
      'closed' => AuthorityRequestSituation.closed,
      _ => AuthorityRequestSituation.sent,
    };

const Map<String, String> _kMissingFieldLabels = {
  'owner_name': 'nome do proprietário',
  'plate': 'placa',
  'vehicle_model': 'modelo',
  'vehicle_color': 'cor',
  'location': 'local',
};

/// Uma linha de "Meus pedidos".
class AuthorityRequestItem {
  const AuthorityRequestItem({
    required this.situation,
    required this.requestedAt,
    this.clientActionId,
    this.photoTargetRef,
    this.plate,
    this.location,
    this.reason,
    this.missingFields = const [],
    this.awaitingTow = false,
  });

  /// Aceito pelo pátio e ainda à espera do guincho.
  final bool awaitingTow;

  final String? clientActionId;

  /// A referência das fotos deste pedido (só o que o servidor já recebeu).
  final String? photoTargetRef;
  final String? plate;
  final String? location;
  final String? reason;
  final DateTime requestedAt;
  final AuthorityRequestSituation situation;
  final List<String> missingFields;

  List<String> get missingLabels => [
    for (final field in missingFields) ?_kMissingFieldLabels[field],
  ];

  static AuthorityRequestItem fromServer(Map<dynamic, dynamic> json) {
    String? text(Object? value) =>
        value is String && value.trim().isNotEmpty ? value : null;
    final missing = json['missing_fields'];
    return AuthorityRequestItem(
      clientActionId: text(json['client_action_id']),
      photoTargetRef: text(json['photo_target_ref']),
      plate: text(json['plate']),
      location: text(json['location_note']),
      reason: text(json['legal_basis']),
      requestedAt:
          DateTime.tryParse('${json['requested_at']}')?.toUtc() ??
          DateTime.fromMillisecondsSinceEpoch(0, isUtc: true),
      situation: authoritySituationFromServer(json['situation']),
      awaitingTow: json['awaiting_tow'] == true,
      missingFields: missing is List
          ? missing.whereType<String>().toList(growable: false)
          : const [],
    );
  }

  /// A forma do contrato, para guardar o último retrato no aparelho.
  Map<String, Object?> toJson() => {
    'client_action_id': clientActionId,
    'photo_target_ref': photoTargetRef,
    'plate': plate,
    'location_note': location,
    'legal_basis': reason,
    'requested_at': requestedAt.toIso8601String(),
    'situation': situation.name,
    if (awaitingTow) 'awaiting_tow': true,
    'missing_fields': missingFields,
  };
}

/// Como um envio pode NÃO dar certo.
enum AuthoritySendFailure {
  /// 401: sessão encerrada; a pendência fica guardada.
  sessionEnded,

  /// 429.
  rateLimited,

  /// 400/413: o servidor não aceitou o corpo; fica como "Não enviado".
  rejected,

  /// Sem rede, 5xx, 503 ou resposta inesperada: tenta de novo com o mesmo id.
  transient,
}

class AuthoritySendError implements Exception {
  const AuthoritySendError(this.failure);

  final AuthoritySendFailure failure;

  @override
  String toString() => 'AuthoritySendError(${failure.name})';
}
