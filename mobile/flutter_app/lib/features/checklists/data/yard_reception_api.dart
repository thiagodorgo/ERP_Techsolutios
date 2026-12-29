import 'package:dio/dio.dart';

import '../../../core/network/api_contracts.dart';
import '../../../core/network/http_client.dart';
import '../domain/yard_reception_draft.dart';

final class YardReceptionDraftConflict implements Exception {
  const YardReceptionDraftConflict();
}

/// O chamador fornece o cliente autenticado, vinculado à sessão que abriu a vistoria.
final class YardReceptionApi {
  const YardReceptionApi(this._client);

  final Dio _client;

  Future<YardReceptionDraft> fetch(String processId) async {
    final body = await _request(
      () => _client.get(YardEntryPhotoApiEndpoints.inspection(processId)),
    );
    return YardReceptionDraft.fromResponse(
      processId,
      body['draftRevision'],
      body['inspection'],
    );
  }

  Future<YardReceptionDraft> save(
    YardReceptionDraft draft,
    Map<YardReceptionField, String?> edits,
  ) async {
    final changes = draft.changesFrom(edits);
    if (changes.isEmpty) return draft;
    return saveChanges(draft.processId, draft.revision, changes);
  }

  Future<YardReceptionDraft> saveChanges(
    String processId,
    String revision,
    Map<YardReceptionField, String?> changes,
  ) async {
    final body = await _request(
      () => _client.put(
        YardEntryPhotoApiEndpoints.inspection(processId),
        data: {
          'expected_draft_revision': revision,
          // Limpeza vai como texto VAZIO: o servidor trata `null` como campo
          // não enviado e o valor antigo continuaria.
          for (final entry in changes.entries)
            entry.key.requestKey: entry.value ?? '',
        },
      ),
    );
    final saved = body['data'];
    return YardReceptionDraft.fromResponse(
      processId,
      saved is Map ? saved['draftRevision'] : null,
      saved,
    );
  }

  Future<DateTime> complete(String processId) async {
    final body = await _request(
      () => _client.post(
        '${YardEntryPhotoApiEndpoints.inspection(processId)}/complete',
      ),
    );
    final saved = body['data'];
    final completedAt = saved is Map && saved['processId'] == processId
        ? saved['completedAt']
        : null;
    final completion = completedAt is String
        ? DateTime.tryParse(completedAt)
        : null;
    if (completion == null) {
      throw const FormatException(
        'O servidor não confirmou a conclusão da vistoria.',
      );
    }
    return completion;
  }

  Future<Map> _request(Future<Response<dynamic>> Function() send) async {
    try {
      final response = await send();
      final body = response.data;
      if (body is Map) return body;
      throw const FormatException('Resposta inválida da vistoria de recepção.');
    } on DioException catch (error) {
      final body = error.response?.data;
      final envelope = body is Map ? body['error'] : null;
      if (error.response?.statusCode == 409 &&
          envelope is Map &&
          envelope['reason'] == 'entry_draft_conflict') {
        throw const YardReceptionDraftConflict();
      }
      throw mapDioError(error);
    }
  }
}
