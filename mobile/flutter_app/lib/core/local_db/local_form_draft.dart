import 'dart:convert';

import 'package:drift/drift.dart';

import '../bootstrap/bootstrap_session.dart';
import 'app_database.dart';

/// Dados de edição locais, fora das respostas de vistoria e da fila de envio.
class LocalFormDraft {
  LocalFormDraft(
    this._database,
    BootstrapSession session, {
    required String form,
    required String recordId,
    required String fieldId,
  }) : _key = [
         session.activeTenant.tenantId,
         session.user.userId,
         form,
         recordId,
         fieldId,
       ];

  final AppDatabase _database;
  final List<String> _key;

  static const _where =
      'tenant_id = ? AND user_id = ? AND form = ? AND record_id = ? AND field_id = ?';

  Future<Map<String, String>> load() async {
    final row = await _database
        .customSelect(
          'SELECT values_json FROM local_form_drafts WHERE $_where',
          variables: _key.map(Variable<String>.new).toList(),
        )
        .getSingleOrNull();
    if (row == null) return const {};
    return Map<String, String>.from(
      jsonDecode(row.read<String>('values_json')) as Map<String, Object?>,
    );
  }

  Future<void> save(Map<String, String> values) => _database.customStatement(
    'INSERT INTO local_form_drafts '
    '(tenant_id, user_id, form, record_id, field_id, values_json) '
    'VALUES (?, ?, ?, ?, ?, ?) '
    'ON CONFLICT (tenant_id, user_id, form, record_id, field_id) '
    'DO UPDATE SET values_json = excluded.values_json',
    [..._key, jsonEncode(values)],
  );

  Future<void> clear() => _database.customStatement(
    'DELETE FROM local_form_drafts WHERE $_where',
    _key,
  );
}
