import 'dart:convert';

class MobileChecklistSignatureAnswer {
  const MobileChecklistSignatureAnswer({
    required this.status,
    required this.role,
    required this.name,
    this.attachmentId,
  });

  final String status;
  final String role;
  final String name;
  final String? attachmentId;

  bool get isSigned => status == 'signed' && attachmentId != null;
  bool get isRefused => status == 'refused';

  String encode() => jsonEncode({
    'status': status,
    'role': role,
    'name': name,
    if (attachmentId != null) 'attachmentId': attachmentId,
  });

  static MobileChecklistSignatureAnswer? tryDecode(String? value) {
    if (value == null || value.trim().isEmpty) return null;
    try {
      final raw = jsonDecode(value);
      if (raw is! Map<String, dynamic>) return null;
      final status = raw['status'];
      final role = raw['role'];
      final name = raw['name'];
      final attachmentId = raw['attachmentId'];
      if ((status != 'signed' && status != 'refused') ||
          role is! String ||
          role.trim().isEmpty ||
          name is! String ||
          name.trim().isEmpty ||
          (attachmentId != null && attachmentId is! String)) {
        return null;
      }
      if (status == 'signed' &&
          (attachmentId is! String || attachmentId.trim().isEmpty)) {
        return null;
      }
      if (status == 'refused' && attachmentId != null) return null;
      return MobileChecklistSignatureAnswer(
        status: status,
        role: role.trim(),
        name: name.trim(),
        attachmentId: attachmentId is String ? attachmentId.trim() : null,
      );
    } catch (_) {
      return null;
    }
  }
}
