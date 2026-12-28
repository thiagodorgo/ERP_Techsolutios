import 'package:equatable/equatable.dart';

/// A gravidade que o servidor dá ao aviso; valor desconhecido vale [info].
enum NoticeSeverity { info, success, warning, critical }

/// O assunto do aviso na tela: o filtro e a etiqueta.
enum NoticeTopic {
  workOrder('OS'),
  stock('Estoque'),
  system('Sistema');

  const NoticeTopic(this.label);

  final String label;
}

/// FP-10 — um aviso da pessoa, só com o que a tela usa de
/// `GET /api/v1/notifications`. A organização que vem na resposta é ignorada:
/// quem decide o destinatário é o servidor.
class AppNotice extends Equatable {
  const AppNotice({
    required this.id,
    required this.type,
    required this.title,
    required this.message,
    required this.severity,
    required this.isRead,
    required this.createdAt,
    this.workOrderId,
  });

  final String id;
  final String type;
  final String title;
  final String message;
  final NoticeSeverity severity;
  final bool isRead;
  final DateTime createdAt;

  /// O identificador, no servidor, da OS que o aviso cita.
  final String? workOrderId;

  NoticeTopic get topic {
    if (type.startsWith('inventory.')) return NoticeTopic.stock;
    if (workOrderId != null ||
        type.startsWith('work_order.') ||
        type.startsWith('field_dispatch.') ||
        type.startsWith('checklist_run.')) {
      return NoticeTopic.workOrder;
    }
    return NoticeTopic.system;
  }

  AppNotice copyWith({required bool isRead}) => AppNotice(
    id: id,
    type: type,
    title: title,
    message: message,
    severity: severity,
    isRead: isRead,
    createdAt: createdAt,
    workOrderId: workOrderId,
  );

  Map<String, Object?> toJson() => {
    'id': id,
    'type': type,
    'title': title,
    'message': message,
    'severity': severity.name,
    'status': isRead ? 'read' : 'unread',
    'createdAt': createdAt.toUtc().toIso8601String(),
    if (workOrderId != null) 'metadata': {'workOrderId': workOrderId},
  };

  /// Lê um item da resposta (ou do aparelho, no mesmo formato). `null` quando
  /// falta o que a tela precisa mostrar.
  static AppNotice? tryParse(Object? raw) {
    if (raw is! Map) return null;
    final id = _text(raw['id']);
    final title = _text(raw['title']);
    final createdAt = DateTime.tryParse(_text(raw['createdAt']) ?? '');
    if (id == null || title == null || createdAt == null) return null;
    return AppNotice(
      id: id,
      type: _text(raw['type']) ?? '',
      title: title,
      message: _text(raw['message']) ?? '',
      severity:
          NoticeSeverity.values.asNameMap()[raw['severity']] ??
          NoticeSeverity.info,
      isRead: raw['status'] != 'unread',
      createdAt: createdAt,
      workOrderId: _workOrderIdOf(raw),
    );
  }

  static String? _workOrderIdOf(Map<Object?, Object?> raw) {
    final metadata = raw['metadata'];
    final linked = metadata is Map ? _text(metadata['workOrderId']) : null;
    if (linked != null) return linked;
    return raw['sourceType'] == 'work_order' ? _text(raw['sourceId']) : null;
  }

  static String? _text(Object? value) =>
      value is String && value.trim().isNotEmpty ? value.trim() : null;

  @override
  List<Object?> get props => [
    id,
    type,
    title,
    message,
    severity,
    isRead,
    createdAt,
    workOrderId,
  ];
}
