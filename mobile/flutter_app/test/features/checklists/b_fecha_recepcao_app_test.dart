import 'package:dio/dio.dart';
import 'package:erp_techsolutions_mobile/core/network/api_error.dart';
import 'package:erp_techsolutions_mobile/core/network/auth_interceptor.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/yard_reception_api.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/yard_reception_draft.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  final view = {
    'processId': 'proc/1',
    'bodyworkState': 'Sem avarias',
    'odometerKm': '120.5',
  };

  test('lê e salva os cinco campos de recepção com PUTs de um campo', () async {
    const fields = [
      ('bodyworkState', 'bodywork_state', 'Sem avarias', 'Amassado'),
      ('paintState', 'paint_state', 'Original', 'Riscada'),
      ('tiresState', 'tires_state', 'Bom estado', 'Desgastados'),
      ('internalObjects', 'internal_objects', 'Nenhum', 'Mochila'),
      ('missingEquipment', 'missing_equipment', 'Nenhum', 'Estepe'),
    ];
    final inspection = {
      ...view,
      for (final (name, _, initial, _) in fields) name: initial,
      'unknownField': 'campo de uma versão mais nova do servidor',
    };
    const path = '/api/v1/impound-processes/proc%2F1/inspection';
    final requests = <RequestOptions>[];
    var revision = 1;
    final client = Dio()
      ..interceptors.add(
        InterceptorsWrapper(
          onRequest: (request, handler) {
            requests.add(request);
            final data = request.method == 'GET'
                ? {'inspection': inspection, 'draftRevision': 'r$revision'}
                : {
                    'data': {...inspection, 'draftRevision': 'r${++revision}'},
                  };
            handler.resolve(Response(requestOptions: request, data: data));
          },
        ),
      );
    addTearDown(client.close);
    final api = YardReceptionApi(client);
    var draft = await api.fetch('proc/1');
    expect(requests.single.method, 'GET');
    expect(requests.single.path, path);
    expect(draft.fields.map((field, value) => MapEntry(field.name, value)), {
      for (final (name, _, initial, _) in fields) name: initial,
      'odometerKm': '120.5',
      'observations': null,
    });

    final unknownEdit = <Object, String?>{
      'unknownField': 'valor',
    }.cast<YardReceptionField, String?>();
    await expectLater(api.save(draft, unknownEdit), throwsA(isA<TypeError>()));
    expect(requests, hasLength(1));

    for (final (name, key, _, edited) in fields) {
      final field = YardReceptionField.values.byName(name);
      final expectedRevision = 'r$revision';
      inspection[name] = edited;
      draft = await api.save(draft, {field: edited});
      final request = requests.last;
      expect(request.method, 'PUT');
      expect(request.path, path);
      expect(request.data, {
        'expected_draft_revision': expectedRevision,
        key: edited,
      });
      expect(draft.fields[field], edited);
      expect(draft.revision, 'r$revision');
    }
    expect(requests, hasLength(6));
  });

  test('lê o rascunho e envia só alterações com a revisão vigente', () async {
    final requests = <RequestOptions>[];
    final client = Dio()
      ..interceptors.add(
        InterceptorsWrapper(
          onRequest: (request, handler) {
            requests.add(request);
            handler.resolve(
              Response(
                requestOptions: request,
                data: request.method == 'GET'
                    ? {'inspection': view, 'draftRevision': 'r1'}
                    : {
                        'data': {
                          ...view,
                          'observations': 'Anotação',
                          'draftRevision': 'r2',
                        },
                      },
              ),
            );
          },
        ),
      );
    addTearDown(client.close);
    final api = YardReceptionApi(client);
    final draft = await api.fetch('proc/1');
    expect(draft.fields.map((field, value) => MapEntry(field.name, value)), {
      'bodyworkState': 'Sem avarias',
      'paintState': null,
      'tiresState': null,
      'internalObjects': null,
      'missingEquipment': null,
      'odometerKm': '120.5',
      'observations': null,
    });
    final saved = await api.save(draft, {
      YardReceptionField.observations: 'Anotação',
    });
    expect(saved.revision, 'r2');
    await api.save(saved, {YardReceptionField.observations: null});
    expect(requests.map((r) => r.method), ['GET', 'PUT', 'PUT']);
    expect(requests.last.path, '/api/v1/impound-processes/proc%2F1/inspection');
    expect(requests[1].data, {
      'expected_draft_revision': 'r1',
      'observations': 'Anotação',
    });
    expect(requests[2].data, {
      'expected_draft_revision': 'r2',
      'observations': null,
    });
  });

  test(
    'conflito, troca de sessão e rede preservam o rascunho do chamador',
    () async {
      final client = Dio();
      addTearDown(client.close);
      final api = YardReceptionApi(client);
      final draft = YardReceptionDraft.fromResponse('proc/1', 'r1', view);
      final edits = {YardReceptionField.observations: 'Manter'};
      for (final scenario in [
        (
          409,
          const {
            'error': {'reason': 'entry_draft_conflict'},
          },
          null,
          isA<YardReceptionDraftConflict>(),
        ),
        (403, const {}, null, isA<ApiForbiddenError>()),
        (null, null, null, isA<ApiNetworkError>()),
        (
          null,
          null,
          const SessionChangedLocalError(),
          isA<ApiSessionChangedError>(),
        ),
      ]) {
        client.interceptors.clear();
        client.interceptors.add(
          InterceptorsWrapper(
            onRequest: (request, handler) {
              final status = scenario.$1;
              handler.reject(
                DioException(
                  requestOptions: request,
                  error: scenario.$3,
                  type: status == null
                      ? DioExceptionType.connectionError
                      : DioExceptionType.badResponse,
                  response: status == null
                      ? null
                      : Response(
                          requestOptions: request,
                          statusCode: status,
                          data: scenario.$2,
                        ),
                ),
              );
            },
          ),
        );
        await expectLater(api.save(draft, edits), throwsA(scenario.$4));
        expect(draft.revision, 'r1');
        expect(edits[YardReceptionField.observations], 'Manter');
      }
    },
  );

  test(
    'conclusão exige confirmação do servidor para o mesmo processo',
    () async {
      var returnedProcess = 'proc/1';
      final client = Dio()
        ..interceptors.add(
          InterceptorsWrapper(
            onRequest: (request, handler) {
              expect(request.method, 'POST');
              expect(
                request.path,
                '/api/v1/impound-processes/proc%2F1/inspection/complete',
              );
              handler.resolve(
                Response(
                  requestOptions: request,
                  data: {
                    'data': {
                      'processId': returnedProcess,
                      'completedAt': '2026-12-29T12:00:00Z',
                    },
                  },
                ),
              );
            },
          ),
        );
      addTearDown(client.close);
      final api = YardReceptionApi(client);
      expect(await api.complete('proc/1'), DateTime.utc(2026, 12, 29, 12));
      returnedProcess = 'outro';
      await expectLater(api.complete('proc/1'), throwsFormatException);
    },
  );
}
