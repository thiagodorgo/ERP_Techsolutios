import 'dart:convert';

import 'package:drift/drift.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/auth/auth_notifier.dart';
import '../../../core/auth/session_http_client.dart';
import '../../../core/local_db/app_database.dart';
import '../../../core/local_db/database_provider.dart';
import '../../../core/network/api_error.dart';
import '../../../core/sync/sync_providers.dart';
import '../domain/yard_reception_draft.dart';
import 'yard_reception_api.dart';

typedef YardReceptionEdit = ({
  int id,
  String processId,
  String revision,
  Map<YardReceptionField, String?> changes,
});

/// Fila durável da sessão ativa. Cada entrada guarda um delta em ordem de edição.
final class YardReceptionStore {
  YardReceptionStore(
    this._db,
    this._api, {
    required this.tenantId,
    required this.userId,
    required bool Function() isCurrentSession,
  }) : _isCurrentSession = isCurrentSession;

  final AppDatabase _db;
  final YardReceptionApi _api;
  final String tenantId;
  final String userId;
  final bool Function() _isCurrentSession;
  bool _flushing = false;

  Future<void> enqueue(
    YardReceptionDraft draft,
    Map<YardReceptionField, String?> changes,
  ) async {
    if (!_isCurrentSession()) throw StateError('A sessão mudou.');
    if (changes.isEmpty) return;
    await _db.customStatement(
      'INSERT INTO yard_reception_drafts '
      '(tenant_id, user_id, process_id, revision, edits_json) '
      'VALUES (?, ?, ?, ?, ?)',
      [
        tenantId,
        userId,
        draft.processId,
        draft.revision,
        jsonEncode({for (final e in changes.entries) e.key.name: e.value}),
      ],
    );
  }

  Future<List<YardReceptionEdit>> pending(String processId) async {
    if (!_isCurrentSession()) return [];
    final rows = await _db
        .customSelect(
          'SELECT * FROM yard_reception_drafts '
          'WHERE tenant_id = ? AND user_id = ? AND process_id = ? ORDER BY id',
          variables: [
            Variable(tenantId),
            Variable(userId),
            Variable(processId),
          ],
        )
        .get();
    return _isCurrentSession() ? rows.map(_parse).toList() : [];
  }

  /// Há rascunho desta sessão esperando envio?
  Future<bool> hasPending() async {
    if (!_isCurrentSession()) return false;
    final row = await _db
        .customSelect(
          'SELECT 1 FROM yard_reception_drafts '
          'WHERE tenant_id = ? AND user_id = ? LIMIT 1',
          variables: [Variable(tenantId), Variable(userId)],
        )
        .getSingleOrNull();
    return row != null;
  }

  /// A tela chama após comparar o rascunho e confirmar a revisão relida.
  Future<void> reconcile(String previousRevision, YardReceptionDraft current) {
    if (!_isCurrentSession()) throw StateError('A sessão mudou.');
    return _advanceRevision(
      current.processId,
      previousRevision,
      current.revision,
    );
  }

  /// A pessoa escolheu ficar com o que está no servidor: sai da fila o que este
  /// titular digitou neste processo, e só nele.
  Future<void> discard(String processId) {
    if (!_isCurrentSession()) throw StateError('A sessão mudou.');
    return _db.customStatement(
      'DELETE FROM yard_reception_drafts '
      'WHERE tenant_id = ? AND user_id = ? AND process_id = ?',
      [tenantId, userId, processId],
    );
  }

  Future<void> flush(String activeTenantId) async {
    if (_flushing || activeTenantId != tenantId || !_isCurrentSession()) return;
    _flushing = true;
    try {
      final entries = await _db
          .customSelect(
            'SELECT id FROM yard_reception_drafts '
            'WHERE tenant_id = ? AND user_id = ? ORDER BY id',
            variables: [Variable(tenantId), Variable(userId)],
          )
          .get();
      final blockedProcesses = <String>{};
      for (final entry in entries) {
        if (!_isCurrentSession()) return;
        final row = await _db
            .customSelect(
              'SELECT * FROM yard_reception_drafts '
              'WHERE tenant_id = ? AND user_id = ? AND id = ?',
              variables: [
                Variable(tenantId),
                Variable(userId),
                Variable(entry.read<int>('id')),
              ],
            )
            .getSingleOrNull();
        if (!_isCurrentSession()) return;
        if (row == null) continue;
        final draft = _parse(row);
        if (blockedProcesses.contains(draft.processId)) continue;
        try {
          final saved = await _api.saveChanges(
            draft.processId,
            draft.revision,
            draft.changes,
          );
          if (!_isCurrentSession()) return;
          // Resposta 200 que não mostra o que foi enviado: o rascunho fica.
          if (!saved.applied(draft.changes)) {
            blockedProcesses.add(draft.processId);
            continue;
          }
          await _db.transaction(() async {
            if (!_isCurrentSession()) return;
            final removed = await _db.customUpdate(
              'DELETE FROM yard_reception_drafts '
              'WHERE tenant_id = ? AND user_id = ? AND id = ? AND revision = ?',
              variables: [
                Variable(tenantId),
                Variable(userId),
                Variable(draft.id),
                Variable(draft.revision),
              ],
            );
            if (removed == 1) {
              await _advanceRevision(
                draft.processId,
                draft.revision,
                saved.revision,
              );
            }
          });
        } on YardReceptionDraftConflict {
          blockedProcesses.add(draft.processId);
        } on ApiError {
          blockedProcesses.add(draft.processId);
        }
      }
    } finally {
      _flushing = false;
    }
  }

  Future<void> _advanceRevision(
    String processId,
    String previous,
    String next,
  ) => _db.customStatement(
    'UPDATE yard_reception_drafts SET revision = ? '
    'WHERE tenant_id = ? AND user_id = ? AND process_id = ? AND revision = ?',
    [next, tenantId, userId, processId, previous],
  );

  YardReceptionEdit _parse(QueryRow row) {
    final json =
        jsonDecode(row.read<String>('edits_json')) as Map<String, dynamic>;
    return (
      id: row.read<int>('id'),
      processId: row.read<String>('process_id'),
      revision: row.read<String>('revision'),
      changes: {
        for (final entry in json.entries)
          YardReceptionField.values.byName(entry.key): entry.value as String?,
      },
    );
  }
}

/// O cliente da vistoria de recepção, preso à sessão ativa.
final yardReceptionApiProvider = Provider<YardReceptionApi>(
  (ref) => YardReceptionApi(
    sessionHttpClient(ref, ref.watch(authenticatedApiConfigProvider)),
  ),
);

final yardReceptionStoreProvider = Provider<YardReceptionStore?>((ref) {
  final sessionKey = ref.watch(sessionKeyProvider);
  final userId = ref.watch(currentSyncUserIdProvider);
  final tenantId = ref.watch(
    authStateProvider.select(
      (state) => state.asData?.value.session?.user.tenantId.trim(),
    ),
  );
  final config = ref.watch(authenticatedApiConfigProvider);
  if (sessionKey == null ||
      userId == null ||
      tenantId == null ||
      tenantId.isEmpty ||
      config.accessToken == null) {
    return null;
  }
  return YardReceptionStore(
    ref.watch(appDatabaseProvider),
    ref.watch(yardReceptionApiProvider),
    tenantId: tenantId,
    userId: userId,
    isCurrentSession: () =>
        ref.mounted && ref.read(sessionKeyProvider) == sessionKey,
  );
});
