import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_picker.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_bridge.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_remote_api.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/checklist_models.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/field_dispatch_models.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/tow_intake_draft.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:erp_techsolutions_mobile/field_web/guincho/field_tow_web_home_screen.dart';
import 'package:erp_techsolutions_mobile/field_web/guincho/field_tow_web_inspection_screen.dart';

class TestPhotoPicker implements EvidencePickerService {
  TestPhotoPicker(this.bytes);
  final Uint8List bytes;
  final sources = <EvidenceCaptureSource>[];
  @override
  Future<EvidencePickerResult?> pickImage(EvidenceCaptureSource source) async {
    sources.add(source);
    return EvidencePickerResult(
      fileName: 'foto',
      mimeType: 'image/jpeg',
      sizeBytes: bytes.length,
      captureSource: source,
      bytes: bytes,
    );
  }
}

const permissions = {
  'mobile:tow:access',
  'mobile:tow:intake',
  'work_orders:read',
  'work_orders:status',
  'field_dispatch:read',
  'field_dispatch:update',
  'checklist_runs:read',
  'checklist_runs:update',
  'checklist_runs:complete',
  'checklist_runs:acknowledge',
};

BootstrapSession session({
  Set<String> keys = permissions,
  bool enabled = true,
}) => BootstrapSession(
  activeTenant: const TenantContext(
    tenantId: 'org-test',
    displayName: 'Organização de teste',
  ),
  enabledModules: const [
    EnabledModule(id: 'work_orders', title: 'OS', route: '/os'),
    EnabledModule(
      id: 'tenant_checklist',
      title: 'Vistorias',
      route: '/vistorias',
    ),
  ],
  permissions: PermissionSet(keys),
  screenAccess: MobileScreenAccess.fromFields(
    towAllowed: enabled,
    home: 'mobile.workOrders',
    screens: MobileScreen.values.map((s) => s.id).toList(),
  ),
);

WorkOrder order(WorkOrderStatus status) => WorkOrder(
  localId: 'wo-1',
  serverId: 'wo-1',
  tenantId: 'org-test',
  code: 'OS-001',
  title: 'Remoção',
  customerName: 'Cliente de teste',
  serviceAddress: 'Origem de teste',
  status: status,
  priority: WorkOrderPriority.normal,
  syncStatus: SyncStatus.synced,
  createdAt: DateTime.utc(2027),
  serviceType: WorkOrderServiceType.tow,
  checkinMode: CheckinMode.plate,
  checkinPlateTail: '23',
);

FieldDispatchSummary get dispatch => FieldDispatchSummary(
  id: 'dispatch-1',
  workOrderId: 'wo-1',
  operatorUserId: 'employee-1',
  status: 'assigned',
  createdAt: DateTime.utc(2027),
  updatedAt: DateTime.utc(2027),
);

const field = MobileChecklistField(
  id: 'field-1',
  type: MobileChecklistFieldType.text,
  label: 'Condição',
  required: true,
  order: 1,
);
const run = RemoteChecklistRun(
  id: 'run-1',
  checklistId: 'template-1',
  status: 'in_progress',
  kind: MobileChecklistRunKind.collection,
);
FieldTowInspection inspection({
  RemoteChecklistRun target = run,
  Map<String, dynamic>? details,
}) => FieldTowInspection(
  target,
  const MobileChecklistSchema(
    id: 'schema-1',
    checklistId: 'template-1',
    version: '1',
    title: 'Vistoria',
    fields: [field],
  ),
  details ??
      {
        'run': {'status': 'in_progress'},
        'answers': <Object>[],
      },
);

class Harness {
  Harness({BootstrapSession? auth}) {
    api = FieldTowWebApi(dio, source, auth ?? session());
    dio.interceptors.add(
      InterceptorsWrapper(
        onRequest: (request, handler) async {
          requests.add(request);
          try {
            handler.resolve(
              Response(
                requestOptions: request,
                statusCode: statusCode,
                data: await reply(request),
              ),
            );
          } on DioException catch (error) {
            handler.reject(error);
          } catch (_) {
            handler.reject(
              DioException(
                requestOptions: request,
                type: DioExceptionType.connectionError,
              ),
            );
          }
        },
      ),
    );
  }
  final dio = Dio(BaseOptions(baseUrl: 'https://example.invalid'));
  final source = ManualConnectivitySource();
  final requests = <RequestOptions>[];
  late final FieldTowWebApi api;
  int statusCode = 200;
  FutureOr<Object?> Function(RequestOptions) reply = positive;
  static Map<String, Object?> positive(RequestOptions request) {
    final data = request.data as Map;
    final action = (data['actions'] as List).single as Map;
    return {
      'data': {
        'accepted': [
          {
            'client_action_id': action['client_action_id'],
            'status': 'accepted',
          },
        ],
      },
    };
  }

  Map get payload =>
      ((requests.last.data as Map)['actions'] as List).single['payload'] as Map;
  Future<void> dispose() async {
    dio.close();
    source.dispose();
  }
}

/// Deterministic server boundary for widget scheduling. Wire behavior is
/// exercised separately against real FieldTowWebApi + Dio above and below.
class ControlledTowApi extends FieldTowWebApi {
  ControlledTowApi(Harness harness, this.current)
    : super(harness.dio, harness.source, harness.api.session);
  WorkOrder current;
  final statusReceipt = Completer<void>();
  final uploadReceipt = Completer<String>();
  final answerReceipt = Completer<void>();
  int statusCalls = 0;
  int uploadCalls = 0;
  int answerCalls = 0;
  int inspectionCalls = 0;
  String? lastMime;
  FieldTowInspection? currentInspection;
  @override
  Future<List<WorkOrder>> orders() async => [current];
  @override
  Future<WorkOrder> order(String id) async => current;
  @override
  Future<List<FieldDispatchSummary>> dispatches() async => [];
  @override
  Future<List<RemoteChecklistRun>> runs(String id) async => [];
  @override
  Future<void> changeStatus(
    WorkOrder before,
    WorkOrderStatus next, {
    String? tail,
  }) {
    statusCalls++;
    return statusReceipt.future.then((_) {
      current = current.copyWith(status: next);
    });
  }

  @override
  Future<FieldTowInspection> inspection(RemoteChecklistRun run) async {
    inspectionCalls++;
    return currentInspection!;
  }

  @override
  Future<String> upload(
    FieldTowInspection inspection,
    String fieldId,
    Uint8List bytes,
    String mime, {
    Map<String, String> metadata = const {},
    bool acknowledgementSignature = false,
  }) {
    uploadCalls++;
    lastMime = mime;
    return uploadReceipt.future;
  }

  @override
  Future<Map<String, dynamic>> saveAnswer(
    FieldTowInspection inspection,
    MobileChecklistField field,
    Object? value,
  ) async {
    answerCalls++;
    await answerReceipt.future;
    inspection.details['answers'] = [
      {'componentId': field.id, 'value': value},
    ];
    inspection.details['attachments'] = [
      {'id': value, 'componentId': field.id},
    ];
    return {'status': 'accepted'};
  }
}

Map<String, Object?> orderWire(String status) => {
  'id': 'wo-1',
  'code': 'OS-001',
  'title': 'Remoção de teste',
  'serviceKind': 'tow',
  'status': status,
  'createdAt': '2027-01-01T00:00:00Z',
  'serviceAddress': 'Origem de teste',
  'checkinMode': 'plate',
  'checkinPlateTail': '23',
};

Object? homeGet(RequestOptions request, String status) {
  if (request.path == '/api/v1/work-orders') {
    return {
      'items': [orderWire(status)],
      'pagination': {'nextCursor': null},
    };
  }
  if (request.path == '/api/v1/work-orders/wo-1') {
    return {'data': orderWire(status)};
  }
  if (request.path == '/api/v1/operations/dispatches') {
    return {
      'data': {
        'items': <Object>[],
        'pagination': {'total': 0},
      },
    };
  }
  if (request.path == '/api/v1/mobile/checklist-runs') {
    return {'data': <Object>[]};
  }
  throw StateError('Unexpected request in test');
}

void main() {
  late Harness h;
  setUp(() => h = Harness());
  tearDown(() => h.dispose());

  testWidgets('T-C03 Minhas OS não exibe explicação permanente da tela', (
    tester,
  ) async {
    h.reply = (request) => homeGet(request, 'assigned');
    await tester.pumpWidget(
      ProviderScope(
        child: MaterialApp(home: FieldTowWebHomeScreen(api: h.api)),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.text('Minhas OS'), findsOneWidget);
    expect(find.text('OS-001'), findsOneWidget);
    expect(
      find.text(
        'Operação online. Os dados só estão salvos após a confirmação do servidor.',
      ),
      findsNothing,
    );
    await tester.pumpWidget(const SizedBox.shrink());
  });

  for (final scenario in [
    (operator: 'employee-1', writable: true, visible: true),
    (operator: 'employee-other', writable: true, visible: false),
    (operator: 'employee-1', writable: false, visible: false),
  ]) {
    testWidgets(
      'T-C01 decisão visível somente ao atribuído com permissão ${scenario.operator}/${scenario.writable}',
      (tester) async {
        final boundary = Harness(
          auth: session(
            keys: scenario.writable
                ? permissions
                : permissions.difference({'field_dispatch:update'}),
          ),
        );
        addTearDown(boundary.dispose);
        boundary.reply = (request) {
          if (request.path == '/api/v1/operations/dispatches') {
            return {
              'items': [
                {
                  'id': 'dispatch-1',
                  'workOrderId': 'wo-1',
                  'operatorUserId': scenario.operator,
                  'status': 'assigned',
                  'createdAt': '2027-01-01T00:00:00Z',
                  'updatedAt': '2027-01-01T00:00:00Z',
                },
              ],
              'pagination': {'total': 1},
            };
          }
          return homeGet(request, 'assigned');
        };
        await tester.pumpWidget(
          ProviderScope(
            child: MaterialApp(home: FieldTowWebHomeScreen(api: boundary.api)),
          ),
        );
        await tester.pumpAndSettle();
        expect(find.textContaining('OS recebida'), findsOneWidget);
        expect(
          find.text('Aceitar OS'),
          scenario.visible ? findsOneWidget : findsNothing,
        );
        expect(
          find.text('Recusar OS'),
          scenario.visible ? findsOneWidget : findsNothing,
        );
        expect(boundary.requests.every((r) => r.method == 'GET'), true);
        await tester.pumpWidget(const SizedBox.shrink());
      },
    );
  }

  for (final bucket in ['accepted', 'already_applied']) {
    test(
      'T-C02 recibo positivo de outra ação em $bucket não confirma',
      () async {
        h.reply = (_) => {
          'data': {
            bucket: [
              {'client_action_id': 'unrelated-action', 'status': bucket},
            ],
          },
        };
        await expectLater(
          h.api.decide(dispatch, true, ''),
          throwsA(isA<FieldTowWebError>()),
        );
        expect(h.requests.length, 1);
      },
    );
  }

  test(
    'T-01 Minhas OS pede somente atribuídas e percorre todas as páginas',
    () async {
      h.reply = (request) {
        expect(request.queryParameters['scope'], 'assigned');
        expect(request.queryParameters['openOnly'], 'true');
        expect(request.queryParameters.containsKey('tenantId'), false);
        return {
          'items': <Object>[],
          'pagination': {
            'nextCursor': h.requests.length == 1 ? 'opaque-cursor' : null,
          },
        };
      };
      expect(await h.api.orders(), isEmpty);
      expect(h.requests.length, 2);
      expect(h.requests.last.queryParameters['cursor'], 'opaque-cursor');
    },
  );

  test('T-02 aceitar e recusar enviam decisão e motivo fechado', () async {
    await h.api.decide(dispatch, true, '');
    expect(h.payload['decision'], 'accept');
    expect(h.payload.containsKey('reason_text'), false);
    await h.api.decide(dispatch, false, ' Problema mecânico ');
    expect(h.payload['decision'], 'decline');
    expect(h.payload['reason_text'], 'Problema mecânico');
    expect(h.payload['reason_code'], fieldDispatchDeclineReasonCode);
    await expectLater(
      h.api.decide(dispatch, false, ''),
      throwsA(isA<FieldTowWebError>()),
    );
    expect(h.requests.length, 2);
  });

  test(
    'T-03 saí, cheguei e iniciar usam status canônico e confirmação da placa',
    () async {
      for (final step in [
        (WorkOrderStatus.dispatched, WorkOrderStatus.enRoute, 'on_route'),
        (WorkOrderStatus.enRoute, WorkOrderStatus.arrived, 'on_site'),
        (WorkOrderStatus.arrived, WorkOrderStatus.inService, 'in_progress'),
      ]) {
        await h.api.changeStatus(
          order(step.$1),
          step.$2,
          tail: step.$2 == WorkOrderStatus.arrived ? '23' : null,
        );
        expect(h.payload['status'], step.$3);
        expect(h.payload['work_order_id'], 'wo-1');
      }
      await expectLater(
        h.api.changeStatus(
          order(WorkOrderStatus.enRoute),
          WorkOrderStatus.arrived,
        ),
        throwsA(isA<FieldTowWebError>()),
      );
      await expectLater(
        h.api.changeStatus(
          order(WorkOrderStatus.dispatched),
          WorkOrderStatus.inService,
        ),
        throwsA(isA<FieldTowWebError>()),
      );
      expect(h.requests.length, 3);
    },
  );

  test(
    'T-04 sem internet ou rede desconhecida não envia nem retém para replay automático',
    () async {
      for (final status in [NetworkStatus.offline, NetworkStatus.unknown]) {
        h.source.emit(status);
        await expectLater(
          h.api.decide(dispatch, true, ''),
          throwsA(isA<FieldTowWebError>()),
        );
      }
      h.source.emit(NetworkStatus.online);
      expect(h.requests, isEmpty);
      await h.api.decide(dispatch, true, '');
      expect(h.requests.length, 1);
    },
  );

  test('T-05 duplo toque envia uma só ação e aguarda recibo', () async {
    final pending = Completer<Object?>();
    final entered = Completer<void>();
    h.reply = (r) {
      entered.complete();
      return pending.future;
    };
    var confirmed = false;
    final first = h.api
        .decide(dispatch, true, '')
        .then((_) => confirmed = true);
    await entered.future;
    await expectLater(
      h.api.decide(dispatch, true, ''),
      throwsA(isA<FieldTowWebError>()),
    );
    expect(h.requests.length, 1);
    expect(confirmed, false);
    pending.complete(Harness.positive(h.requests.single));
    await first;
    expect(confirmed, true);
  });

  for (final result in [
    'rejected',
    'conflict',
    'retryable',
    'unrelated',
    'empty',
  ]) {
    test(
      'T-06 HTTP 200 com $result não confirma e reusa ID na tentativa explícita',
      () async {
        h.reply = (r) {
          final action = ((r.data as Map)['actions'] as List).single as Map;
          return {
            'data': {
              'results': result == 'empty'
                  ? []
                  : [
                      {
                        'client_action_id': result == 'unrelated'
                            ? 'other'
                            : action['client_action_id'],
                        'status': result == 'unrelated' ? 'applied' : result,
                      },
                    ],
            },
          };
        };
        await expectLater(
          h.api.decide(dispatch, true, ''),
          throwsA(isA<FieldTowWebError>()),
        );
        final firstId = ((h.requests.single.data as Map)['actions'] as List)
            .single['client_action_id'];
        h.reply = Harness.positive;
        await h.api.decide(dispatch, true, '');
        expect(
          ((h.requests.last.data as Map)['actions'] as List)
              .single['client_action_id'],
          firstId,
        );
      },
    );
  }

  test('T-07 confirmação already_applied do despacho é aceita', () async {
    h.reply = (r) => {
      'results': [
        {
          'client_action_id':
              ((r.data as Map)['actions'] as List).single['client_action_id'],
          'status': 'already_applied',
        },
      ],
    };
    await h.api.decide(dispatch, true, '');
  });

  test(
    'T-08 sem permissão de execução, vistoria ou pré-entrada não envia',
    () async {
      final restricted = Harness(
        auth: session(keys: {'mobile:tow:access', 'work_orders:read'}),
      );
      addTearDown(restricted.dispose);
      await expectLater(
        restricted.api.changeStatus(
          order(WorkOrderStatus.dispatched),
          WorkOrderStatus.enRoute,
        ),
        throwsA(isA<FieldTowWebError>()),
      );
      await expectLater(
        restricted.api.saveAnswer(inspection(), field, 'Bom'),
        throwsA(isA<FieldTowWebError>()),
      );
      await expectLater(
        restricted.api.complete(
          order(WorkOrderStatus.inService),
          const TowIntakeDraft.empty(),
        ),
        throwsA(isA<FieldTowWebError>()),
      );
      expect(restricted.requests, isEmpty);
    },
  );

  test(
    'T-09 coleta e entrega referem run do servidor e enviam versão anterior',
    () async {
      for (final kind in [
        MobileChecklistRunKind.collection,
        MobileChecklistRunKind.delivery,
      ]) {
        final data = inspection(
          target: RemoteChecklistRun(
            id: 'run-${kind.name}',
            checklistId: 'template-1',
            kind: kind,
          ),
          details: {
            'run': {'status': 'in_progress'},
            'answers': [
              {
                'componentId': field.id,
                'value': 'Anterior',
                'updatedAt': '2027-01-01T00:00:00.000Z',
              },
            ],
          },
        );
        await h.api.saveAnswer(data, field, 'Novo');
        expect(h.payload['run_id'], 'run-${kind.name}');
        expect(h.payload['expected_version'], '2027-01-01T00:00:00.000Z');
      }
    },
  );

  test(
    'T-10 recarregar consulta respostas e anexos confirmados sem armazenamento local',
    () async {
      h.reply = (r) => r.path.endsWith('/render')
          ? {
              'data': {
                'id': 'template-1',
                'version': 1,
                'name': 'Coleta',
                'items': <Object>[],
              },
            }
          : {
              'data': {
                'run': {'status': 'completed'},
                'answers': [
                  {'componentId': field.id, 'value': 'Confirmado'},
                ],
                'attachments': [
                  {'id': 'photo-1', 'componentId': 'field-1'},
                ],
              },
            };
      final refreshed = await h.api.inspection(run);
      expect(refreshed.answers[field.id], 'Confirmado');
      expect(refreshed.closed, true);
      expect((refreshed.details['attachments'] as List).length, 1);
      await expectLater(
        h.api.saveAnswer(refreshed, field, 'Outra'),
        throwsA(isA<FieldTowWebError>()),
      );
      expect(h.requests.length, 2);
    },
  );

  test(
    'T-11 upload só confirma status stored; pending_review não vira sucesso',
    () async {
      h.reply = (_) => {
        'data': {'id': 'photo-1', 'status': 'stored'},
      };
      expect(
        await h.api.upload(
          inspection(),
          field.id,
          Uint8List.fromList([1, 2, 3]),
          'image/jpeg',
        ),
        'photo-1',
      );
      h.reply = (_) => {
        'data': {'id': 'photo-2', 'status': 'pending_review'},
      };
      await expectLater(
        h.api.upload(
          inspection(),
          field.id,
          Uint8List.fromList([1]),
          'image/jpeg',
        ),
        throwsA(isA<FieldTowWebError>()),
      );
    },
  );

  test(
    'T-12 conclusão envia pré-entrada inteira e não aceita formulário incompleto',
    () async {
      await expectLater(
        h.api.complete(
          order(WorkOrderStatus.inService),
          const TowIntakeDraft.empty(),
        ),
        throwsA(isA<FieldTowWebError>()),
      );
      const draft = TowIntakeDraft(
        drvNumber: 'DRV-TEST',
        vehicle: TowIntakeVehicle(
          plate: 'ABC1D23',
          brand: 'Marca',
          model: 'Modelo',
          color: 'Branco',
        ),
        driver: TowIntakePerson(name: 'Motorista de teste'),
        owner: TowIntakePerson(name: 'Proprietário de teste'),
      );
      await h.api.complete(order(WorkOrderStatus.inService), draft);
      expect(h.payload['version'], 'tow_intake_v1');
      expect(h.payload['vehicle'], draft.vehicle.toPayload());
      expect(h.payload['work_order_id'], 'wo-1');
      expect(h.requests.length, 1);
    },
  );

  test(
    'T-13 erro de rede não confirma e mantém idempotência da tentativa',
    () async {
      h.reply = (_) => throw StateError('network');
      await expectLater(
        h.api.decide(dispatch, true, ''),
        throwsA(isA<FieldTowWebError>()),
      );
      final before = h.requests.single.data;
      h.reply = Harness.positive;
      await h.api.decide(dispatch, true, '');
      expect(h.requests.last.data, before);
    },
  );

  test(
    'T-16 vistoria incompleta recusa; completa exige recibo do servidor',
    () async {
      await expectLater(
        h.api.completeInspection(inspection()),
        throwsA(isA<FieldTowWebError>()),
      );
      expect(h.requests, isEmpty);
      final ready = inspection(
        details: {
          'run': {'status': 'in_progress'},
          'answers': [
            {'componentId': field.id, 'value': 'Bom'},
          ],
        },
      );
      await h.api.completeInspection(ready);
      expect(h.payload['run_id'], run.id);
      expect(h.payload['has_divergence'], false);
    },
  );

  test(
    'T-17 assinatura envia PNG e metadados exigidos pelo servidor',
    () async {
      h.reply = (_) => {
        'data': {'id': 'signature-1', 'status': 'stored'},
      };
      await h.api.upload(
        inspection(),
        field.id,
        Uint8List.fromList([137, 80, 78, 71]),
        'image/png',
        metadata: {
          'signatureStatus': 'signed',
          'signatureRole': 'responsible',
          'signerName': 'Responsável de teste',
        },
      );
      final form = h.requests.single.data as FormData;
      expect(form.files.single.value.contentType.toString(), 'image/png');
      expect(
        jsonDecode(form.fields.singleWhere((e) => e.key == 'metadata').value),
        {
          'signatureStatus': 'signed',
          'signatureRole': 'responsible',
          'signerName': 'Responsável de teste',
        },
      );
    },
  );

  test('T-18 recusa de assinatura não inventa anexo', () async {
    await h.api.saveAnswer(inspection(), field, {
      'status': 'refused',
      'role': 'responsible',
      'name': 'Responsável de teste',
    });
    expect(h.payload['value'], {
      'status': 'refused',
      'role': 'responsible',
      'name': 'Responsável de teste',
    });
    expect(h.payload['expected_version'], isNull);
    expect(h.requests.length, 1);
  });

  test(
    'T-19 câmera e arquivo mantêm MIME real PNG; arquivo inválido é recusado',
    () async {
      final delegate = TestPhotoPicker(
        Uint8List.fromList([137, 80, 78, 71, 13, 10, 26, 10]),
      );
      final picker = FieldTowWebPhotoPicker(delegate: delegate);
      for (final source in EvidenceCaptureSource.values) {
        final picked = await picker.pickImage(source);
        expect(picked?.mimeType, 'image/png');
        expect(picked?.captureSource, source);
      }
      expect(delegate.sources, EvidenceCaptureSource.values);
      await expectLater(
        FieldTowWebPhotoPicker(
          delegate: TestPhotoPicker(Uint8List.fromList([1, 2, 3])),
        ).pickImage(EvidenceCaptureSource.gallery),
        throwsA(isA<FieldTowWebError>()),
      );
    },
  );

  test('T-20 ciência em pendência é separada da vistoria encerrada', () async {
    final pending = inspection(
      details: {
        'run': {'status': 'pending_acknowledgement'},
      },
    );
    expect(pending.closed, true);
    await expectLater(
      h.api.saveAnswer(pending, field, 'Outra resposta'),
      throwsA(isA<FieldTowWebError>()),
    );
    await h.api.acknowledge(
      pending,
      'Responsável de teste',
      'responsible',
      'signature-1',
    );
    expect(
      towWebMap(h.payload['metadata'])['signatureAttachmentId'],
      'signature-1',
    );
    expect(h.requests.length, 1);
  });

  test('T-21 recarregar preserva hodômetro e combustível confirmados', () {
    final data = inspection(
      details: {
        'run': {'status': 'in_progress'},
        'collectionInstruments': {'odometerKm': 12345, 'fuelLevel': 'half'},
        'answers': <Object>[],
      },
    );
    expect(data.answers['collection-odometer'], 12345);
    expect(data.answers['collection-fuel-level'], 'half');
  });

  test('T-22 chegada ao pátio usa evento próprio e mantém OS', () async {
    await h.api.yardArrival(order(WorkOrderStatus.inService));
    final action =
        ((h.requests.single.data as Map)['actions'] as List).single as Map;
    expect(action['type'], 'work_order.yard_arrival');
    expect(h.payload, {'work_order_id': 'wo-1'});
  });

  testWidgets('T-23 saí só muda após recibo; duplo toque não duplica', (
    tester,
  ) async {
    final api = ControlledTowApi(h, order(WorkOrderStatus.dispatched));
    await tester.pumpWidget(
      ProviderScope(
        child: MaterialApp(home: FieldTowWebHomeScreen(api: api)),
      ),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.text('OS-001'));
    await tester.pumpAndSettle();
    final leave = find.widgetWithText(FilledButton, 'Saí para o local');
    final point = tester.getCenter(leave);
    await tester.tapAt(point);
    await tester.tapAt(point);
    await tester.pump();
    expect(find.byKey(const Key('tow-web-confirmed')), findsNothing);
    expect(tester.widget<FilledButton>(leave).onPressed, isNull);
    expect(api.statusCalls, 1);
    api.statusReceipt.complete();
    await tester.pumpAndSettle();
    expect(find.text('Confirmado pelo servidor.'), findsOneWidget);
    expect(find.text('A caminho'), findsOneWidget);
    expect(find.text('Cheguei ao local'), findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('T-24 aviso de internet aparece ao desconectar e não reenvia', (
    tester,
  ) async {
    h.reply = (r) => homeGet(r, 'assigned');
    await tester.pumpWidget(
      ProviderScope(
        child: MaterialApp(home: FieldTowWebHomeScreen(api: h.api)),
      ),
    );
    await tester.pumpAndSettle();
    final count = h.requests.length;
    await tester.runAsync(() async {
      final delivered = h.source.statusStream.firstWhere(
        (s) => s == NetworkStatus.offline,
      );
      h.source.emit(NetworkStatus.offline);
      await delivered.timeout(const Duration(seconds: 5));
    });
    await tester.pump();
    expect(find.textContaining('Sem internet.'), findsOneWidget);
    await tester.runAsync(() async {
      final delivered = h.source.statusStream.firstWhere(
        (s) => s == NetworkStatus.online,
      );
      h.source.emit(NetworkStatus.online);
      await delivered.timeout(const Duration(seconds: 5));
    });
    await tester.pumpAndSettle();
    expect(h.requests.length, count + 2);
    expect(h.requests.skip(count).map((r) => r.method), ['GET', 'GET']);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('T-25 foto por arquivo espera upload e resposta confirmados', (
    tester,
  ) async {
    final png = base64Decode(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==',
    );
    final picker = TestPhotoPicker(png);
    final api = ControlledTowApi(h, order(WorkOrderStatus.inService));
    api.currentInspection = FieldTowInspection(
      run,
      const MobileChecklistSchema(
        id: 'template-1',
        checklistId: 'template-1',
        version: '1',
        title: 'Coleta',
        fields: [
          MobileChecklistField(
            id: 'photo-field',
            type: MobileChecklistFieldType.photoUpload,
            label: 'Fotos do veículo',
            required: true,
            order: 1,
          ),
        ],
      ),
      {
        'run': {'status': 'in_progress'},
        'answers': <Object>[],
        'attachments': <Object>[],
      },
    );
    await tester.pumpWidget(
      MaterialApp(
        home: FieldTowWebInspectionScreen(
          api: api,
          run: run,
          picker: FieldTowWebPhotoPicker(delegate: picker),
        ),
      ),
    );
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.text('Escolher arquivo'));
    final fileButton = tester.getCenter(find.text('Escolher arquivo'));
    await tester.tapAt(fileButton);
    await tester.tapAt(fileButton);
    await tester.pump();
    expect(find.text('Confirmado pelo servidor.'), findsNothing);
    expect(picker.sources, [EvidenceCaptureSource.gallery]);
    expect(api.uploadCalls, 1);
    expect(api.lastMime, 'image/png');
    expect(api.answerCalls, 0);
    api.uploadReceipt.complete('photo-1');
    await tester.pump();
    expect(api.answerCalls, 1);
    expect(api.currentInspection!.answers, isEmpty);
    // The form scrolls to the photo picker. Read the receipt at the top of
    // the lazy list, including while the answer receipt is still pending.
    tester
        .state<ScrollableState>(find.byType(Scrollable).first)
        .position
        .jumpTo(0);
    await tester.pump();
    expect(find.text('Confirmado pelo servidor.'), findsNothing);
    api.answerReceipt.complete();
    await tester.pumpAndSettle();
    expect(find.text('Confirmado pelo servidor.'), findsOneWidget);
    expect(api.uploadCalls, 1);
    expect(api.answerCalls, 1);
    expect(api.inspectionCalls, 2);
    expect(
      (api.currentInspection!.details['answers'] as List).single['value'],
      'photo-1',
    );
    await tester.pumpWidget(const SizedBox.shrink());
    await tester.pumpWidget(
      MaterialApp(
        home: FieldTowWebInspectionScreen(api: api, run: run),
      ),
    );
    await tester.pumpAndSettle();
    expect(api.inspectionCalls, 3);
    tester
        .state<ScrollableState>(find.byType(Scrollable).first)
        .position
        .jumpTo(
          tester
              .state<ScrollableState>(find.byType(Scrollable).first)
              .position
              .maxScrollExtent,
        );
    await tester.pumpAndSettle();
    expect(find.text('Resposta confirmada no servidor.'), findsOneWidget);
    expect(api.uploadCalls, 1);
    expect(api.answerCalls, 1);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  final refusedSteps = <String, Future<dynamic> Function(Harness)>{
    'aceitar': (h) => h.api.decide(dispatch, true, ''),
    'recusar': (h) => h.api.decide(dispatch, false, 'Problema mecânico'),
    'saí': (h) => h.api.changeStatus(
      order(WorkOrderStatus.dispatched),
      WorkOrderStatus.enRoute,
    ),
    'cheguei': (h) => h.api.changeStatus(
      order(WorkOrderStatus.enRoute),
      WorkOrderStatus.arrived,
      tail: '23',
    ),
    'iniciar': (h) => h.api.changeStatus(
      order(WorkOrderStatus.arrived),
      WorkOrderStatus.inService,
    ),
    'coleta': (h) => h.api.saveAnswer(inspection(), field, 'Bom'),
    'entrega': (h) => h.api.saveAnswer(
      inspection(
        target: const RemoteChecklistRun(
          id: 'delivery-1',
          checklistId: 'template-1',
          kind: MobileChecklistRunKind.delivery,
        ),
      ),
      field,
      'Bom',
    ),
    'assinatura': (h) => h.api.saveAnswer(inspection(), field, {
      'status': 'refused',
      'name': 'Responsável de teste',
      'role': 'responsible',
    }),
    'concluir vistoria': (h) => h.api.completeInspection(
      inspection(
        details: {
          'run': {'status': 'in_progress'},
          'answers': [
            {'componentId': field.id, 'value': 'Bom'},
          ],
        },
      ),
    ),
    'pré-entrada': (h) => h.api.complete(
      order(WorkOrderStatus.inService),
      const TowIntakeDraft(
        drvNumber: 'DRV-TEST',
        vehicle: TowIntakeVehicle(
          plate: 'ABC1D23',
          brand: 'Marca',
          model: 'Modelo',
          color: 'Branco',
        ),
        driver: TowIntakePerson(name: 'Motorista de teste'),
        owner: TowIntakePerson(name: 'Proprietário de teste'),
      ),
    ),
  };
  for (final step in refusedSteps.entries) {
    test('T-26 recusa do servidor em ${step.key} não confirma', () async {
      h.reply = (r) => {
        'data': {
          'rejected': [
            {
              'client_action_id': ((r.data as Map)['actions'] as List)
                  .single['client_action_id'],
              'status': 'rejected',
              'error': {'code': 'NOT_ALLOWED'},
            },
          ],
        },
      };
      await expectLater(step.value(h), throwsA(isA<FieldTowWebError>()));
      expect(h.requests.length, 1);
    });
  }

  testWidgets('T-27 consulta sem update oculta botões de foto e conclusão', (
    tester,
  ) async {
    final reader = Harness(
      auth: session(keys: {'work_orders:read', 'checklist_runs:read'}),
    );
    addTearDown(reader.dispose);
    reader.reply = (r) => r.path.endsWith('/render')
        ? {
            'data': {
              'id': 'template-1',
              'version': 1,
              'name': 'Coleta',
              'fields': [
                {
                  'id': 'photo-field',
                  'type': 'photo_upload',
                  'label': 'Fotos do veículo',
                  'required': true,
                  'order': 1,
                },
              ],
            },
          }
        : {
            'data': {
              'run': {'status': 'in_progress'},
              'answers': [
                {
                  'componentId': 'photo-field',
                  'value': 'internal-photo-reference',
                },
              ],
              'attachments': <Object>[],
            },
          };
    await tester.pumpWidget(
      MaterialApp(
        home: FieldTowWebInspectionScreen(api: reader.api, run: run),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.text('Fotos do veículo'), findsOneWidget);
    expect(find.text('internal-photo-reference'), findsNothing);
    expect(find.text('Tirar foto'), findsNothing);
    expect(find.text('Escolher arquivo'), findsNothing);
    expect(find.text('Concluir checklist'), findsNothing);
  });

  for (final status in [401, 403, 404, 409, 422, 503]) {
    test('T-28 HTTP $status mantém erro seguro sem sucesso', () async {
      h.reply = (r) => throw DioException(
        requestOptions: r,
        response: Response(
          requestOptions: r,
          statusCode: status,
          data: {'internal': 'private-detail'},
        ),
        type: DioExceptionType.badResponse,
      );
      await expectLater(
        h.api.decide(dispatch, true, ''),
        throwsA(
          isA<FieldTowWebError>().having(
            (e) => e.message,
            'mensagem',
            isNot(contains('private-detail')),
          ),
        ),
      );
    });
  }

  testWidgets(
    'T-29 duplo toque na assinatura abre uma janela e envia uma recusa',
    (tester) async {
      Map<String, Object?>? answer;
      h.reply = (r) {
        if (r.path.endsWith('/render')) {
          return {
            'data': {
              'id': 'template-1',
              'version': 1,
              'name': 'Coleta',
              'fields': [
                {
                  'id': 'signature-field',
                  'type': 'signature',
                  'label': 'Assinatura',
                  'required': true,
                  'order': 1,
                },
              ],
            },
          };
        }
        if (r.method == 'GET') {
          return {
            'data': {
              'run': {'status': 'in_progress'},
              'answers': [?answer],
              'attachments': <Object>[],
            },
          };
        }
        final payload =
            ((r.data as Map)['actions'] as List).single['payload'] as Map;
        answer = {
          'componentId': payload['component_id'],
          'value': jsonEncode(payload['value']),
        };
        return Harness.positive(r);
      };
      await tester.pumpWidget(
        MaterialApp(
          home: FieldTowWebInspectionScreen(api: h.api, run: run),
        ),
      );
      await tester.pumpAndSettle();
      final button = find.widgetWithText(OutlinedButton, 'Colher a assinatura');
      await tester.ensureVisible(button);
      final openPoint = tester.getCenter(button);
      await tester.tapAt(openPoint);
      await tester.tapAt(openPoint);
      await tester.pumpAndSettle();
      expect(find.byType(AlertDialog), findsOneWidget);
      await tester.enterText(
        find.descendant(
          of: find.byType(AlertDialog),
          matching: find.byType(TextField),
        ),
        'Responsável de teste',
      );
      final refusePoint = tester.getCenter(find.text('Recusou assinar'));
      await tester.tapAt(refusePoint);
      await tester.tapAt(refusePoint);
      await tester.pumpAndSettle();
      expect(h.requests.where((r) => r.method == 'POST').length, 1);
      expect(find.byType(FieldTowWebInspectionScreen), findsOneWidget);
      expect(find.text('Recusa de assinatura confirmada'), findsOneWidget);
    },
  );

  for (final status in [
    'cancelled',
    'completed',
    'completed_with_divergence',
    'pending_acknowledgement',
    'future_state',
  ]) {
    test('T-30 vistoria $status fica somente para consulta', () async {
      final locked = inspection(
        details: {
          'run': {'status': status},
          'answers': <Object>[],
        },
      );
      expect(locked.closed, true);
      await expectLater(
        h.api.saveAnswer(locked, field, 'Outra resposta'),
        throwsA(isA<FieldTowWebError>()),
      );
      expect(h.requests, isEmpty);
    });
  }

  testWidgets('T-14 sem acesso oculta operação e não consulta OS', (
    tester,
  ) async {
    final closed = session(enabled: false);
    final api = FieldTowWebApi(h.dio, h.source, closed);
    await tester.pumpWidget(
      ProviderScope(
        overrides: [fieldTowWebApiProvider.overrideWith((ref) => api)],
        child: const MaterialApp(home: FieldTowWebHomeScreen()),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.text('Sem acesso à operação de guincho.'), findsOneWidget);
    expect(find.text('Aceitar OS'), findsNothing);
    expect(h.requests, isEmpty);
  });
}
