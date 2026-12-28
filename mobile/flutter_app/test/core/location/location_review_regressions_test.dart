import 'dart:async';

import 'package:dio/dio.dart';
import 'package:drift/native.dart';
import 'package:erp_techsolutions_mobile/core/local_db/app_database.dart';
import 'package:erp_techsolutions_mobile/core/network/api_error.dart';
import 'package:erp_techsolutions_mobile/core/location/field_location_store.dart';
import 'package:erp_techsolutions_mobile/core/location/field_location_service.dart';
import 'package:erp_techsolutions_mobile/core/location/field_location_api.dart';
import 'package:erp_techsolutions_mobile/core/location/device_location_provider.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_capture_service.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_signal_source.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:erp_techsolutions_mobile/core/location/field_location_models.dart';
import 'package:erp_techsolutions_mobile/core/location/location_buffer_owner_store.dart';
import 'package:erp_techsolutions_mobile/core/location/location_consent_api.dart';
import 'package:erp_techsolutions_mobile/core/location/location_consent_store.dart';
import 'package:erp_techsolutions_mobile/core/location/location_consent_sync.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_api.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_codec.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_event.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_local_store.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_sync_service.dart';
import 'package:flutter_test/flutter_test.dart';

const _tenant = 'ct1187-review-tenant';
TelemetryEvent _event(String id, {String? userId = 'current-user'}) =>
    TelemetryEvent(
      localId: id,
      userId: userId,
      tenantId: _tenant,
      clientActionId: id,
      eventType: TelemetryEventType.heartbeat,
      capturedAt: DateTime.utc(2026, 12, 25, 8),
      latitude: -23,
      longitude: -46,
      createdAt: DateTime.utc(2026, 12, 25, 8),
      syncStatus: SyncStatus.pending,
      retryCount: 0,
    );

class _Html400 implements HttpClientAdapter {
  _Html400([
    this.body = '<html>proxy rejected request</html>',
    this.status = 400,
    this.contentType = 'text/html',
  ]);
  final String body;
  final int status;
  final String contentType;
  @override
  Future<ResponseBody> fetch(options, requestStream, cancelFuture) async =>
      ResponseBody.fromString(
        body,
        status,
        headers: {
          Headers.contentTypeHeader: [contentType],
        },
      );

  @override
  void close({bool force = false}) {}
}

class _Marks implements LocationBufferOwnerStore {
  final values = <String, String>{};
  Future<void> Function()? beforeWrite;
  @override
  Future<String?> readBufferOwner(String tenantId) async => values[tenantId];
  @override
  Future<void> writeBufferOwner(String tenantId, String userId) async {
    await beforeWrite?.call();
    values[tenantId] = userId;
  }
}

class _Consent implements LocationConsentStore {
  @override
  Future<bool> hasAcceptedManualCapture() async => true;
  @override
  Future<LocationConsentDecision?> pendingDecisionFor(
    LocationConsentOwner owner,
  ) async => null;
  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _Device implements DeviceLocationProvider {
  int reads = 0;
  @override
  Future<DeviceLocationResult> currentLocation() async {
    reads++;
    return DeviceLocationResult.available(
      FieldLocationFix(
        latitude: -23,
        longitude: -46,
        recordedAt: DateTime.utc(2026),
      ),
    );
  }
}

class _Signal implements TelemetrySignalSource {
  @override
  Future<TelemetrySignalType?> currentSignal() async => null;
}

WorkOrder _order() => WorkOrder(
  localId: 'os',
  tenantId: _tenant,
  code: 'OS',
  title: 'Ordem',
  customerName: 'Cliente',
  serviceAddress: 'Rua',
  status: WorkOrderStatus.inService,
  priority: WorkOrderPriority.normal,
  syncStatus: SyncStatus.synced,
  createdAt: DateTime.utc(2026),
);

class _AcceptApi implements TelemetryApi {
  final sent = <String>[];
  @override
  Future<List<TelemetrySyncResult>> sendBatch(
    List<TelemetryEvent> events,
  ) async {
    sent.addAll(events.map((event) => event.clientActionId));
    return [
      for (final event in events)
        TelemetrySyncResult(
          clientActionId: event.clientActionId,
          status: 'accepted',
        ),
    ];
  }
}

class _RaceApi implements TelemetryApi {
  _RaceApi({this.splitBatch = true});
  final bool splitBatch;
  final entered = Completer<void>();
  final release = Completer<void>();
  var calls = 0;

  @override
  Future<List<TelemetrySyncResult>> sendBatch(
    List<TelemetryEvent> events,
  ) async {
    calls++;
    if (calls == 1 && splitBatch) {
      throw const TelemetryUnidentifiedRefusal(isolateBatch: true);
    }
    entered.complete();
    await release.future;
    throw const ApiServerError(statusCode: 503);
  }
}

class _HeldPosition implements FieldLocationApi {
  final sent = Completer<void>();
  final response = Completer<FieldLocationApiResponse>();
  final calls = <String>[];

  @override
  Future<FieldLocationApiResponse> send(FieldLocationEvent event) {
    calls.add(event.localId);
    if (!sent.isCompleted) sent.complete();
    return response.future;
  }
}

class _HeldGrant extends PendingLocationConsentApi {
  final sent = Completer<void>();
  final response = Completer<LocationConsentApiResult>();

  @override
  Future<LocationConsentApiResult> grant(LocationConsentDecision decision) {
    sent.complete();
    return response.future;
  }
}

FieldLocationEvent _manualPoint(String id) => FieldLocationEvent(
  localId: id,
  tenantId: _tenant,
  workOrderLocalId: 'os',
  latitude: -23,
  longitude: -46,
  recordedAt: DateTime.utc(2026),
  syncStatus: SyncStatus.pending,
  retryCount: 0,
  createdAt: DateTime.utc(2026),
);

void main() {
  for (final change in ['titular', 'época', 'nenhuma']) {
    test('T-TS-G2 recusa de posição manual, troca: $change', () async {
      const original = LocationConsentOwner(tenantId: _tenant, userId: 'a');
      const other = LocationConsentOwner(tenantId: _tenant, userId: 'b');
      var owner = original;
      var epoch = 0;
      final consent = InMemoryLocationConsentStore(ownerResolver: () => owner);

      Future<void> grant() async {
        await consent.acceptManualCapture();
        final decision = (await consent.pendingDecisionFor(owner))!;
        await consent.markAcknowledged(owner, decision.clientActionId);
      }

      await grant();
      final manual = InMemoryFieldLocationStore();
      await manual.save(_manualPoint('manual-a'));
      final tele = InMemoryTelemetryLocalStore([
        _event('gps-a', userId: original.userId),
        _event('gps-b', userId: other.userId),
      ]);
      final marks = _Marks()..values[_tenant] = original.userId;
      final sync = LocationConsentSync(
        store: consent,
        currentOwner: () => owner,
        currentSession: () => epoch,
        api: () => throw StateError('no pending decision expected'),
        fieldLocationStore: () => manual,
        telemetryStore: () => tele,
        bufferOwner: marks,
      );
      final api = _HeldPosition();
      final pass = FieldLocationSyncService(
        store: manual,
        api: api,
        consentSync: sync,
      ).syncTenant(_tenant);
      await api.sent.future;

      if (change != 'nenhuma') {
        epoch++;
        if (change == 'titular') owner = other;
        expect(await sync.claimBuffer(_tenant), isTrue);
        if (owner == other) await grant();
        await manual.save(_manualPoint('manual-novo'));
      }
      api.response.completeError(
        const LocationConsentRefusedError('tracking_consent_required'),
      );
      await pass;

      final activeConsent = await consent.status();
      expect(api.calls, ['manual-a']);
      expect(
        (await tele.eventsForTenant(_tenant)).map((e) => e.localId),
        change == 'nenhuma' ? ['gps-b'] : ['gps-a', 'gps-b'],
      );
      expect(
        (await manual.eventsForTenant(_tenant)).map((e) => e.localId),
        switch (change) {
          'titular' => ['manual-novo'],
          'época' => ['manual-a', 'manual-novo'],
          _ => <String>[],
        },
      );
      expect(activeConsent.granted, change != 'nenhuma');
      owner = original;
      expect((await consent.status()).granted, change != 'nenhuma');
    });
  }

  test('T-TS-G2 decisão recusada após a troca preserva a fila nova', () async {
    const original = LocationConsentOwner(tenantId: _tenant, userId: 'a');
    const other = LocationConsentOwner(tenantId: _tenant, userId: 'b');
    var owner = original;
    final consent = InMemoryLocationConsentStore(ownerResolver: () => owner);
    final manual = InMemoryFieldLocationStore();
    final tele = InMemoryTelemetryLocalStore([_event('gps-b', userId: 'b')]);
    final marks = _Marks()..values[_tenant] = original.userId;
    final api = _HeldGrant();
    final sync = LocationConsentSync(
      store: consent,
      currentOwner: () => owner,
      currentSession: () => owner.userId,
      api: () => api,
      fieldLocationStore: () => manual,
      telemetryStore: () => tele,
      bufferOwner: marks,
    );
    final pass = sync.accept(_tenant);
    await api.sent.future;
    final pending = await consent.pendingDecisionFor(original);

    owner = other;
    expect(await sync.claimBuffer(_tenant), isTrue);
    await manual.save(_manualPoint('manual-b'));
    api.response.complete(
      const LocationConsentApiResult(
        status: LocationConsentApiStatus.superseded,
        granted: false,
      ),
    );

    expect(await pass, isFalse);
    expect(
      (await consent.pendingDecisionFor(original))?.clientActionId,
      pending!.clientActionId,
    );
    expect((await manual.eventsForTenant(_tenant)).single.localId, 'manual-b');
    expect((await tele.eventsForTenant(_tenant)).single.localId, 'gps-b');
  });

  test('transient HTML 400 leaves queued GPS event intact', () async {
    final store = InMemoryTelemetryLocalStore([_event('o1')]);
    final api = DioTelemetryApi(
      Dio(BaseOptions(baseUrl: 'http://ct1187.invalid'))
        ..httpClientAdapter = _Html400(),
    );
    await TelemetrySyncService(
      userId: 'current-user',
      store: store,
      api: api,
    ).flushTenant(_tenant);
    expect(await store.eventsForTenant(_tenant), hasLength(1));
  });

  for (final status in [400, 422]) {
    for (final body in [
      '',
      '{}',
      '{"error":{"reason":""}}',
      '{"error":{"reason":null}}',
      '{"error":{"reason":42}}',
    ]) {
      test(
        'HTTP $status without contract reason retains event: $body',
        () async {
          final store = InMemoryTelemetryLocalStore([_event('no-reason')]);
          final api = DioTelemetryApi(
            Dio(BaseOptions(baseUrl: 'http://test.invalid'))
              ..httpClientAdapter = _Html400(body, status, 'application/json'),
          );
          final result = await TelemetrySyncService(
            userId: 'current-user',
            store: store,
            api: api,
          ).flushTenant(_tenant);
          expect(result.failed, 1);
          expect(
            (await store.eventsForTenant(_tenant)).single.syncStatus,
            SyncStatus.failed,
          );
        },
      );
    }
  }

  test(
    'claim limpa a fila manual e preserva telemetria antes de marcar dono',
    () async {
      final field = InMemoryFieldLocationStore();
      await field.save(
        FieldLocationEvent(
          localId: 'field',
          tenantId: _tenant,
          workOrderLocalId: 'os',
          latitude: -23,
          longitude: -46,
          recordedAt: DateTime.utc(2026),
          syncStatus: SyncStatus.pending,
          retryCount: 0,
          createdAt: DateTime.utc(2026),
        ),
      );
      final tele = InMemoryTelemetryLocalStore([_event('gps')]);
      await tele.enqueue(
        TelemetryEvent(
          localId: 'sem-gps',
          userId: 'current-user',
          tenantId: _tenant,
          clientActionId: 'sem-gps',
          eventType: TelemetryEventType.appConnect,
          capturedAt: DateTime.utc(2026),
          createdAt: DateTime.utc(2026),
          syncStatus: SyncStatus.pending,
          retryCount: 0,
        ),
      );
      final marks = _Marks();
      var checked = false;
      marks.beforeWrite = () async {
        expect(await field.eventsForTenant(_tenant), isEmpty);
        expect((await tele.eventsForTenant(_tenant)).map((e) => e.localId), [
          'sem-gps',
          'gps',
        ]);
        checked = true;
      };
      final sync = LocationConsentSync(
        store: _Consent(),
        currentOwner: () => const LocationConsentOwner(
          tenantId: _tenant,
          userId: 'current-user',
        ),
        api: () => throw StateError('no pending decision expected'),
        fieldLocationStore: () => field,
        telemetryStore: () => tele,
        bufferOwner: marks,
      );
      expect(await sync.claimBuffer(_tenant), isTrue);
      expect(checked, isTrue);
      expect(marks.values[_tenant], 'current-user');
    },
  );

  test('primeiro ponto manual é criado depois do claim e preservado', () async {
    final field = InMemoryFieldLocationStore();
    final tele = InMemoryTelemetryLocalStore([_event('legacy', userId: null)]);
    final marks = _Marks();
    final device = _Device();
    final sync = LocationConsentSync(
      store: _Consent(),
      currentOwner: () =>
          const LocationConsentOwner(tenantId: _tenant, userId: 'current-user'),
      api: () => throw StateError('no pending decision expected'),
      fieldLocationStore: () => field,
      telemetryStore: () => tele,
      bufferOwner: marks,
    );
    final service = FieldLocationSyncService(
      store: field,
      api: const PendingFieldLocationApi(),
      deviceLocationProvider: device,
      consentSync: sync,
    );
    final result = await service.captureForWorkOrder(
      tenantId: _tenant,
      workOrder: _order(),
    );
    expect(result.status, FieldLocationCaptureStatus.queued);
    expect(marks.values[_tenant], 'current-user');
    expect((await tele.eventsForTenant(_tenant)).single.localId, 'legacy');
    expect(await sync.settleDecision(_tenant), isTrue);
    expect(await field.eventsForTenant(_tenant), hasLength(1));
  });

  test('falha na marca impede GPS automático e manual', () async {
    final field = InMemoryFieldLocationStore();
    final tele = InMemoryTelemetryLocalStore();
    final marks = _Marks()..beforeWrite = () async => throw StateError('falha');
    final device = _Device();
    final sync = LocationConsentSync(
      store: _Consent(),
      currentOwner: () =>
          const LocationConsentOwner(tenantId: _tenant, userId: 'current-user'),
      api: () => throw StateError('no pending decision expected'),
      fieldLocationStore: () => field,
      telemetryStore: () => tele,
      bufferOwner: marks,
    );
    final auto = TelemetryCaptureService(
      store: tele,
      deviceLocationProvider: device,
      consentStore: _Consent(),
      signalSource: _Signal(),
      hasLocationSendPermission: () => true,
      currentUserId: () => 'current-user',
      claimBuffer: sync.claimBuffer,
    );
    final manual = FieldLocationSyncService(
      store: field,
      api: const PendingFieldLocationApi(),
      deviceLocationProvider: device,
      consentSync: sync,
    );
    final a = await auto.captureHeartbeat(tenantId: _tenant);
    final b = await manual.captureForWorkOrder(
      tenantId: _tenant,
      workOrder: _order(),
    );
    expect(a.outcome, TelemetryCaptureOutcome.skippedUnavailable);
    expect(b.status, FieldLocationCaptureStatus.unavailable);
    expect(device.reads, 0);
    expect(await tele.eventsForTenant(_tenant), isEmpty);
    expect(await field.eventsForTenant(_tenant), isEmpty);
    expect(marks.values, isEmpty);
  });

  test('mesmo dono mantém os pontos', () async {
    final tele = InMemoryTelemetryLocalStore([_event('gps')]);
    final marks = _Marks()..values[_tenant] = 'current-user';
    final sync = LocationConsentSync(
      store: _Consent(),
      currentOwner: () =>
          const LocationConsentOwner(tenantId: _tenant, userId: 'current-user'),
      api: () => throw StateError('no pending decision expected'),
      fieldLocationStore: () => InMemoryFieldLocationStore(),
      telemetryStore: () => tele,
      bufferOwner: marks,
    );
    expect(await sync.claimBuffer(_tenant), isTrue);
    expect(await tele.eventsForTenant(_tenant), hasLength(1));
  });

  test(
    'legacy unowned buffer is not attributed to the first account after upgrade',
    () async {
      final store = InMemoryTelemetryLocalStore([
        _event('legacy-from-previous-user', userId: null),
      ]);
      final marks = _Marks();
      final sync = LocationConsentSync(
        store: _Consent(),
        currentOwner: () => const LocationConsentOwner(
          tenantId: _tenant,
          userId: 'current-user',
        ),
        api: () => throw StateError('no pending decision expected'),
        fieldLocationStore: () => InMemoryFieldLocationStore(),
        telemetryStore: () => store,
        bufferOwner: marks,
      );
      expect(await sync.settleDecision(_tenant), isTrue);
      final api = _AcceptApi();
      await TelemetrySyncService(
        userId: 'current-user',
        store: store,
        api: api,
      ).flushTenant(_tenant);
      expect(api.sent, isEmpty);
    },
  );

  for (final drift in [false, true]) {
    for (final split in [false, true]) {
      test(
        'revocation discard racing a transient item failure does not restore GPS (drift=$drift, split=$split)',
        () async {
          final TelemetryLocalStore store;
          if (drift) {
            final db = AppDatabase(NativeDatabase.memory());
            addTearDown(db.close);
            store = DriftTelemetryLocalStore(db);
          } else {
            store = InMemoryTelemetryLocalStore();
          }
          await store.enqueue(_event('o3'));
          await store.enqueue(
            TelemetryEvent(
              localId: 'sem-gps',
              userId: 'current-user',
              tenantId: _tenant,
              clientActionId: 'sem-gps',
              eventType: TelemetryEventType.appConnect,
              capturedAt: DateTime.utc(2026, 12, 25, 9),
              createdAt: DateTime.utc(2026),
              syncStatus: SyncStatus.pending,
              retryCount: 0,
            ),
          );
          final api = _RaceApi(splitBatch: split);
          final flushing = TelemetrySyncService(
            userId: 'current-user',
            store: store,
            api: api,
          ).flushTenant(_tenant);
          await api.entered.future;
          await store.discardLocationEventsForTenant(_tenant, 'current-user');
          api.release.complete();
          await flushing;
          final remaining = await store.eventsForTenant(_tenant);
          expect(remaining.map((e) => e.localId), ['sem-gps']);
          expect(remaining.single.syncStatus, SyncStatus.failed);
          expect(remaining.single.retryCount, 1);
        },
      );
    }
  }
}
