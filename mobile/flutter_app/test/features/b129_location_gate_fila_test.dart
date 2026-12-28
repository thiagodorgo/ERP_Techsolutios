// B-LOC-GATE-APP — F1 a F6: o portão nunca perde a fila de trabalho.
//
// Plano `plano-B-LOC-GATE-APP.md` §6.1 (fila) e Emenda 1, com a resposta do
// dono P1 = (a): com o portão fechado e rede, o passe de sincronização envia a
// fila de trabalho e não envia posição; P5 = (a): retirar o aceite apaga só a
// localização não enviada.
//
// F1 usa o banco do aparelho de verdade (Drift em memória) e compara TODAS as
// tabelas, linha a linha, antes e depois da retirada. F2 a F6 usam os
// armazenamentos em memória do arnês (o portão não toca em banco nenhum; ele
// só lê o registro do aceite e a porta de localização). F3 e F5 rodam o
// coordenador de sincronização de verdade, com as réplicas de trabalho
// gravando a chamada e um servidor local (127.0.0.1) que responde 404 a tudo e
// guarda o caminho de cada pedido.
import 'dart:io';

import 'package:drift/native.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_notifier.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_blob_store.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_sync.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_upload.dart';
import 'package:erp_techsolutions_mobile/core/local_db/app_database.dart';
import 'package:erp_techsolutions_mobile/core/local_db/drift_sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/location/field_location_models.dart';
import 'package:erp_techsolutions_mobile/core/location/field_location_store.dart';
import 'package:erp_techsolutions_mobile/core/location/location_consent_sync.dart';
import 'package:erp_techsolutions_mobile/core/location/location_gate.dart';
import 'package:erp_techsolutions_mobile/core/network/api_contracts.dart';
import 'package:erp_techsolutions_mobile/core/network/http_client.dart';
import 'package:erp_techsolutions_mobile/core/sync/auto_sync_coordinator.dart';
import 'package:erp_techsolutions_mobile/core/sync/inventory_sync_replay_service.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_reclaim_service.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_replay_service.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_api.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_codec.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_event.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_local_store.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_providers.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:geolocator/geolocator.dart' as geo;

import '../support/location_gate_test_support.dart';

const _otherTenant = 'tenant-b129-outra';
const _fieldLocationsPath = '/api/v1/mobile/field-locations';

/// As cinco famílias da fila de trabalho (OS, vistoria, evidência, despesa e
/// material), com os tipos que o app produz de verdade: todos têm rota de
/// envio (a varredura do passe não os marca como "não tem como sair").
const _workTypes = <String>[
  WorkOrderSyncActionTypes.statusUpdate,
  ChecklistSyncActionTypes.answerUpsert,
  EvidenceSyncActionTypes.workOrderPhoto,
  ExpenseSyncActionTypes.reportCreate,
  InventorySyncActionTypes.materialAdd,
];

FieldLocationEvent _point(String id, {String tenantId = gateTenant}) =>
    FieldLocationEvent(
      localId: id,
      tenantId: tenantId,
      workOrderLocalId: 'wo-local-b129',
      workOrderServerId: '0b9c8f1e-6a2d-4c3b-9e44-1c2d3e4f5a6b',
      latitude: -23.5617,
      longitude: -46.6559,
      accuracyMeters: 8,
      recordedAt: DateTime.utc(2026, 12, 4, 12, 1),
      syncStatus: SyncStatus.pending,
      retryCount: 0,
      createdAt: DateTime.utc(2026, 12, 4, 12),
    );

TelemetryEvent _heartbeat(String id, {String tenantId = gateTenant}) =>
    TelemetryEvent(
      localId: id,
      userId: gateUser,
      tenantId: tenantId,
      clientActionId: id,
      eventType: TelemetryEventType.heartbeat,
      capturedAt: DateTime.utc(2026, 12, 4, 12, 2),
      latitude: -23.5617,
      longitude: -46.6559,
      accuracyMeters: 5,
      syncStatus: SyncStatus.pending,
      retryCount: 0,
      createdAt: DateTime.utc(2026, 12, 4, 12, 2),
    );

TelemetryEvent _connect(String id) => TelemetryEvent(
  localId: id,
  userId: gateUser,
  tenantId: gateTenant,
  clientActionId: id,
  eventType: TelemetryEventType.appConnect,
  capturedAt: DateTime.utc(2026, 12, 4, 12, 3),
  syncStatus: SyncStatus.pending,
  retryCount: 0,
  createdAt: DateTime.utc(2026, 12, 4, 12, 3),
);

Future<void> _seedWork(SyncQueueRepository queue) async {
  for (var i = 0; i < _workTypes.length; i++) {
    await queue.enqueue(gateWorkAction('b129-fila-$i', _workTypes[i]));
  }
}

/// A fila, id a id, com o estado de cada ação.
Future<List<String>> _queueOf(SyncQueueRepository queue) async => [
  for (final a in await queue.actionsForTenant(gateTenant))
    '${a.clientActionId}|${a.type}|${a.status.name}|${a.retryCount}',
];

Future<List<String>> _pointsOf(FieldLocationStore store, String tenant) async =>
    [for (final e in await store.eventsForTenant(tenant)) e.localId];

Future<List<String>> _telemetryOf(
  TelemetryLocalStore store,
  String tenant,
) async => [for (final e in await store.eventsForTenant(tenant)) e.localId];

Future<void> _drain() async {
  for (var i = 0; i < 30; i++) {
    await Future<void>.delayed(Duration.zero);
  }
}

// ── F1: o banco do aparelho, tabela a tabela ─────────────────────────────────

const _workTables = <String, String>{
  'expense_reports':
      "INSERT INTO expense_reports (local_id, tenant_id, employee_id, title, policy_version, status) VALUES ('rep-1', '$gateTenant', '$gateUser', 'Viagem', 'v1', 'draft')",
  'expense_items':
      "INSERT INTO expense_items (local_id, tenant_id, report_local_id, category_id, amount, date) VALUES ('item-1', '$gateTenant', 'rep-1', 'fuel', 120.5, 1764849600000)",
  'expense_receipts':
      "INSERT INTO expense_receipts (local_id, tenant_id, file_name, mime_type, size_bytes, capture_source, upload_status, ocr_status, created_at) VALUES ('rec-1', '$gateTenant', 'nota.jpg', 'image/jpeg', 1024, 'camera', 'pending', 'none', 1764849600000)",
  'work_orders':
      "INSERT INTO work_orders (local_id, tenant_id, code, title, customer_name, service_address, status, priority, sync_status, created_at) VALUES ('wo-local-b129', '$gateTenant', 'OS-129', 'Guincho', 'Cliente', 'Rua A, 1', 'in_progress', 'high', 'pending', 1764849600000)",
  'work_order_timeline':
      "INSERT INTO work_order_timeline (local_id, work_order_local_id, tenant_id, event_type, occurred_at, sync_status) VALUES ('tl-1', 'wo-local-b129', '$gateTenant', 'arrived', 1764849600000, 'pending')",
  'work_order_evidence':
      "INSERT INTO work_order_evidence (local_id, work_order_local_id, tenant_id, file_name, mime_type, size_bytes, capture_source, sync_status, created_at) VALUES ('ev-1', 'wo-local-b129', '$gateTenant', 'foto.jpg', 'image/jpeg', 2048, 'camera', 'pending', 1764849600000)",
  'checklist_runs':
      "INSERT INTO checklist_runs (local_id, tenant_id, checklist_id, work_order_id, schema_version, status, executed_by_user_id, started_at, sync_status) VALUES ('run-1', '$gateTenant', 'chk-1', 'wo-local-b129', 'v1', 'in_progress', '$gateUser', 1764849600000, 'pending')",
  'checklist_attachments':
      "INSERT INTO checklist_attachments (local_id, run_id, field_id, file_name, mime_type, size_bytes, sync_status) VALUES ('att-1', 'run-1', 'f-1', 'dano.jpg', 'image/jpeg', 4096, 'pending')",
  'work_order_materials':
      "INSERT INTO work_order_materials (local_id, tenant_id, work_order_local_id, sku, name, quantity, unit, source, sync_status, created_at) VALUES ('mat-1', '$gateTenant', 'wo-local-b129', 'SKU-1', 'Cinta', 2, 'un', 'stock', 'pending', 1764849600000)",
  'work_order_service_notes':
      "INSERT INTO work_order_service_notes (tenant_id, user_id, work_order_local_id, diagnosis, execution, updated_at) VALUES ('$gateTenant', '$gateUser', 'wo-local-b129', 'pane', 'reboque', 1764849600000)",
};

Future<Map<String, List<Map<String, Object?>>>> _snapshot(
  AppDatabase db,
) async {
  final tables = await db
      .customSelect(
        "SELECT name FROM sqlite_master WHERE type = 'table' "
        "AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .get();
  final result = <String, List<Map<String, Object?>>>{};
  for (final table in tables) {
    final name = table.data['name']! as String;
    final rows = await db.customSelect('SELECT * FROM $name ORDER BY 1').get();
    result[name] = [for (final row in rows) Map.of(row.data)];
  }
  return result;
}

// ── F3 e F5: o coordenador de verdade ────────────────────────────────────────

const _empty = SyncReplayResult(synced: [], failed: [], conflicts: []);

class _QuietReclaim extends SyncQueueReclaimService {
  _QuietReclaim(SyncQueueRepository queue)
    : super(queue: queue, expenseChannelOff: () => true);
}

class _RecordingWorkOrderReplay extends WorkOrderSyncReplayService {
  _RecordingWorkOrderReplay(this.calls, SyncQueueRepository queue)
    : super(queue: queue, api: MockWorkOrderSyncBatchApi());

  final List<String> calls;

  @override
  Future<SyncReplayResult> replayTenant(String tenantId) async {
    calls.add('work_order');
    return _empty;
  }
}

class _RecordingChecklistReplay extends ChecklistSyncReplayService {
  _RecordingChecklistReplay(this.calls, SyncQueueRepository queue)
    : super(queue: queue, api: MockChecklistSyncBatchApi());

  final List<String> calls;

  @override
  Future<SyncReplayResult> replayTenant(String tenantId) async {
    calls.add('checklist');
    return _empty;
  }
}

class _RecordingEvidenceReplay extends EvidenceSyncReplayService {
  _RecordingEvidenceReplay(this.calls, SyncQueueRepository queue)
    : super(queue: queue, api: const PendingEvidenceSyncBatchApi());

  final List<String> calls;

  @override
  Future<SyncReplayResult> replayTenant(String tenantId) async {
    calls.add('evidence');
    return _empty;
  }
}

class _RecordingExpenseReplay extends SyncReplayService {
  _RecordingExpenseReplay(this.calls, SyncQueueRepository queue)
    : super(queue: queue, api: MockExpenseSyncBatchApi());

  final List<String> calls;

  @override
  Future<SyncReplayResult> replayTenant(String tenantId) async {
    calls.add('expense');
    return _empty;
  }
}

class _RecordingInventoryReplay extends InventorySyncReplayService {
  _RecordingInventoryReplay(this.calls, SyncQueueRepository queue)
    : super(
        queue: queue,
        api: const PendingBackendInventorySyncBatchApi(),
        workOrders: InMemoryWorkOrderLocalStore(),
      );

  final List<String> calls;

  @override
  Future<SyncReplayResult> replayTenant(String tenantId) async {
    calls.add('inventory');
    return _empty;
  }
}

class _RecordingTelemetryApi implements TelemetryApi {
  final List<List<TelemetryEvent>> batches = [];

  int get positions =>
      batches.expand((b) => b).where((e) => e.latitude != null).length;

  @override
  Future<List<TelemetrySyncResult>> sendBatch(
    List<TelemetryEvent> events,
  ) async {
    batches.add(List.of(events));
    return [
      for (final event in events)
        TelemetrySyncResult(
          clientActionId: event.clientActionId,
          status: 'accepted',
        ),
    ];
  }
}

/// Servidor local: 404 para tudo, guardando o caminho de cada pedido.
class _LocalServer {
  late HttpServer _server;
  final List<String> paths = [];

  String get baseUrl => 'http://127.0.0.1:${_server.port}';

  Future<void> start() async {
    _server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    _server.listen((request) async {
      await request.drain<void>();
      paths.add(request.uri.path);
      request.response.statusCode = 404;
      await request.response.close();
    });
  }

  Future<void> stop() => _server.close(force: true);
}

class _RealHttp extends HttpOverrides {}

class _Pass {
  _Pass(this.container, this.server, this.calls, this.telemetryApi);

  final ProviderContainer container;
  final _LocalServer server;
  final List<String> calls;
  final _RecordingTelemetryApi telemetryApi;

  Future<void> run() async {
    await container.read(bootstrapSessionProvider.future);
    container.read(autoSyncCoordinatorProvider);
    await HttpOverrides.runWithHttpOverrides(
      () =>
          container.read(autoSyncCoordinatorProvider.notifier).triggerManual(),
      _RealHttp(),
    );
  }

  bool get sentPosition => server.paths.contains(_fieldLocationsPath);
}

Future<_Pass> _coordinator(GateWorld world) async {
  final server = _LocalServer();
  await server.start();
  addTearDown(server.stop);
  final calls = <String>[];
  final telemetryApi = _RecordingTelemetryApi();
  world.signIn();
  final container = ProviderContainer(
    overrides: [
      ...world.overrides,
      authenticatedApiConfigProvider.overrideWithValue(
        ApiConfig(baseUrl: server.baseUrl, accessToken: 'tok-b129'),
      ),
      telemetryApiProvider.overrideWithValue(telemetryApi),
      syncQueueReclaimServiceProvider.overrideWithValue(
        _QuietReclaim(world.queue),
      ),
      workOrderSyncReplayServiceProvider.overrideWithValue(
        _RecordingWorkOrderReplay(calls, world.queue),
      ),
      checklistSyncReplayServiceProvider.overrideWithValue(
        _RecordingChecklistReplay(calls, world.queue),
      ),
      evidenceSyncReplayServiceProvider.overrideWithValue(
        _RecordingEvidenceReplay(calls, world.queue),
      ),
      syncReplayServiceProvider.overrideWithValue(
        _RecordingExpenseReplay(calls, world.queue),
      ),
      inventorySyncReplayServiceProvider.overrideWithValue(
        _RecordingInventoryReplay(calls, world.queue),
      ),
      evidenceBinaryUploadServiceProvider.overrideWithValue(
        EvidenceBinaryUploadService(
          canUpload: (_) async => true,
          store: InMemoryWorkOrderLocalStore(),
          blobStore: InMemoryEvidenceBlobStore(),
          api: const PendingEvidenceUploadApi(),
        ),
      ),
    ],
  );
  addTearDown(container.dispose);
  container.listen(locationGateProvider, (_, _) {});
  await _drain();
  return _Pass(container, server, calls, telemetryApi);
}

LocationGateStatus _gateStatus(ProviderContainer c) =>
    c.read(locationGateProvider).status;

void main() {
  setUp(() => FlutterSecureStorage.setMockInitialValues({}));

  test('F1 retirar o aceite apaga só a localização não enviada, no banco do '
      'aparelho, tabela a tabela', () async {
    final db = AppDatabase(NativeDatabase.memory());
    addTearDown(db.close);
    for (final insert in _workTables.values) {
      await db.customStatement(insert);
    }
    final queue = PersistentSyncQueueRepository(DriftSyncActionStore(db));
    await _seedWork(queue);
    final points = DriftFieldLocationStore(db);
    await points.save(_point('p-1'));
    await points.save(_point('p-2'));
    await points.save(_point('p-outra', tenantId: _otherTenant));
    final telemetry = DriftTelemetryLocalStore(db);
    await telemetry.save(_heartbeat('hb-1'));
    await telemetry.save(_connect('ac-1'));
    await telemetry.save(_heartbeat('hb-outra', tenantId: _otherTenant));

    final before = await _snapshot(db);
    for (final table in _workTables.keys) {
      expect(before[table], hasLength(1), reason: 'semeado: $table');
    }
    expect(before['sync_actions'], hasLength(_workTypes.length));

    final store = GateConsentStore(accepted: true);
    final sync = LocationConsentSync(
      store: store,
      currentOwner: gateOwnerResolver,
      api: () => GateConsentApi(),
      fieldLocationStore: () => points,
      telemetryStore: () => telemetry,
    );
    await sync.revoke(gateTenant);

    final after = await _snapshot(db);
    expect(after.keys, before.keys);
    for (final table in before.keys) {
      if (table == 'field_location_events' || table == 'telemetry_events') {
        continue;
      }
      expect(after[table], before[table], reason: 'tabela de trabalho: $table');
    }
    expect(await _pointsOf(points, gateTenant), isEmpty);
    expect(await _pointsOf(points, _otherTenant), ['p-outra']);
    expect(await _telemetryOf(telemetry, gateTenant), ['ac-1']);
    expect(await _telemetryOf(telemetry, _otherTenant), ['hb-outra']);
  });

  test('F2 fechar o portão pela permissão não apaga nada', () async {
    final world = GateWorld(accepted: true);
    await _seedWork(world.queue);
    await world.fieldStore.save(_point('p-1'));
    await world.telemetryStore.save(_heartbeat('hb-1'));
    world.signIn();
    final c = ProviderContainer(overrides: world.overrides);
    addTearDown(c.dispose);
    c.listen(locationGateProvider, (_, _) {});
    await _drain();
    expect(_gateStatus(c), LocationGateStatus.aberto);
    final queue = await _queueOf(world.queue);
    final points = await _pointsOf(world.fieldStore, gateTenant);
    final telemetry = await _telemetryOf(world.telemetryStore, gateTenant);

    world.port.permission = geo.LocationPermission.denied;
    await c.read(locationGateProvider.notifier).recheck();
    await _drain();
    expect(_gateStatus(c), LocationGateStatus.permissaoPendente);
    expect(await _queueOf(world.queue), queue);
    expect(await _pointsOf(world.fieldStore, gateTenant), points);
    expect(await _telemetryOf(world.telemetryStore, gateTenant), telemetry);
    expect(queue, hasLength(_workTypes.length));
    expect(points, ['p-1']);
  });

  test(
    'F3 o portão fecha e reabre; o passe seguinte envia o guardado',
    () async {
      final world = GateWorld(accepted: true);
      await _seedWork(world.queue);
      await world.fieldStore.save(_point('p-1'));
      final pass = await _coordinator(world);
      final c = pass.container;
      expect(_gateStatus(c), LocationGateStatus.aberto);
      final queue = await _queueOf(world.queue);

      world.port.permission = geo.LocationPermission.denied;
      await c.read(locationGateProvider.notifier).recheck();
      await _drain();
      expect(_gateStatus(c), LocationGateStatus.permissaoPendente);
      world.port.permission = geo.LocationPermission.whileInUse;
      await c.read(locationGateProvider.notifier).recheck();
      await _drain();
      expect(_gateStatus(c), LocationGateStatus.aberto);
      expect(await _queueOf(world.queue), queue);

      await pass.run();
      expect(
        pass.calls,
        containsAll(['work_order', 'checklist', 'evidence', 'expense']),
      );
      expect(pass.sentPosition, isTrue);
    },
  );

  group('F5 (P1 = a) com o portão fechado e rede, a fila de trabalho sai e '
      'nenhuma posição sai', () {
    // Sem aceite nunca houve captura (`bsan317_captura_so_com_consentimento_guard`):
    // o ponto `p-1` é o caso-limite do envio de posição (o envio confere o
    // aceite); a telemetria só tem o evento sem coordenada.
    test('aviso nunca aceito', () async {
      final world = GateWorld();
      await _seedWork(world.queue);
      await world.fieldStore.save(_point('p-1'));
      await world.telemetryStore.save(_connect('ac-1'));
      final pass = await _coordinator(world);
      expect(_gateStatus(pass.container), LocationGateStatus.avisoPendente);
      final queue = await _queueOf(world.queue);

      await pass.run();
      expect(
        pass.calls,
        containsAll([
          'work_order',
          'checklist',
          'evidence',
          'expense',
          'inventory',
        ]),
      );
      expect(await _queueOf(world.queue), queue);
      expect(await _pointsOf(world.fieldStore, gateTenant), ['p-1']);
      expect(pass.sentPosition, isFalse);
      expect(pass.telemetryApi.positions, 0);
      expect(_gateStatus(pass.container), isNot(LocationGateStatus.aberto));
    });

    test('aceite retirado', () async {
      final world = GateWorld(accepted: true);
      await _seedWork(world.queue);
      await world.fieldStore.save(_point('p-1'));
      await world.telemetryStore.save(_heartbeat('hb-1'));
      final pass = await _coordinator(world);
      expect(_gateStatus(pass.container), LocationGateStatus.aberto);

      await world.sync.revoke(gateTenant);
      await _drain();
      expect(_gateStatus(pass.container), LocationGateStatus.avisoPendente);
      final queue = await _queueOf(world.queue);

      await pass.run();
      expect(
        pass.calls,
        containsAll([
          'work_order',
          'checklist',
          'evidence',
          'expense',
          'inventory',
        ]),
      );
      expect(pass.sentPosition, isFalse);
      expect(pass.telemetryApi.positions, 0);
      expect(await _queueOf(world.queue), queue);
      expect(world.api.decisions.last.granted, isFalse);
    });
  });

  testWidgets('F4 sair da conta com o portão fechado não apaga a fila', (
    tester,
  ) async {
    final world = GateWorld();
    await _seedWork(world.queue);
    final queue = await _queueOf(world.queue);
    world.signIn();
    final c = await pumpGateApp(tester, world);
    expect(gateRoute(c), '/location-gate');
    final logout = find.text('Sair da conta');
    await tester.ensureVisible(logout);
    await tester.pump();
    await tester.tap(logout);
    await settleGate(tester, frames: 15);
    expect(gateRoute(c), '/login');
    expect(await _queueOf(world.queue), queue);
    expect(queue, hasLength(_workTypes.length));
  });

  group('F6 o rodapé mostra a contagem real da fila', () {
    Future<void> openWith(WidgetTester tester, GateWorld world) async {
      world.signIn();
      final c = await pumpGateApp(tester, world);
      expect(gateRoute(c), '/location-gate');
    }

    testWidgets('dois guardados (plural)', (tester) async {
      final world = GateWorld();
      await world.queue.enqueue(gateWorkAction('b129-f6-1', _workTypes[0]));
      await world.queue.enqueue(gateWorkAction('b129-f6-2', _workTypes[3]));
      await world.queue.enqueue(
        gateWorkAction(
          'b129-f6-enviada',
          _workTypes[1],
        ).copyWith(status: SyncStatus.synced),
      );
      await openWith(tester, world);
      expect(
        find.text(
          '2 registros guardados neste aparelho. Nada se perde: eles serão '
          'enviados à sua organização.',
        ),
        findsOneWidget,
      );
    });

    testWidgets('um guardado (singular)', (tester) async {
      final world = GateWorld();
      await world.queue.enqueue(gateWorkAction('b129-f6-1', _workTypes[0]));
      await openWith(tester, world);
      expect(
        find.text(
          '1 registro guardado neste aparelho. Nada se perde: ele será '
          'enviado à sua organização.',
        ),
        findsOneWidget,
      );
    });

    testWidgets('nada guardado, nenhuma linha de fila', (tester) async {
      final world = GateWorld();
      await openWith(tester, world);
      expect(find.textContaining('guardado'), findsNothing);
      expect(find.byType(Text), findsWidgets);
    });
  });
}
