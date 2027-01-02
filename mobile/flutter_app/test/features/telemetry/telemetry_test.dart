import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:drift/native.dart';
import 'package:dio/dio.dart';
import 'package:erp_techsolutions_mobile/core/local_db/app_database.dart';
import 'package:erp_techsolutions_mobile/core/location/device_location_provider.dart';
import 'package:erp_techsolutions_mobile/core/location/field_location_models.dart';
import 'package:erp_techsolutions_mobile/core/location/location_consent_store.dart';
import 'package:erp_techsolutions_mobile/core/network/api_contracts.dart';
import 'package:erp_techsolutions_mobile/core/network/api_error.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_factory.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_api.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_capture_service.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_codec.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_event.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_local_store.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_signal_source.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_sync_service.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_notifier.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_repository.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_token_storage.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/location/location_consent_providers.dart';
import 'package:erp_techsolutions_mobile/core/location/location_consent_sync.dart';
import 'package:erp_techsolutions_mobile/core/sync/auto_sync_coordinator.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_providers.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_retry_gate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
// ignore: depend_on_referenced_packages
import 'package:sqlite3/sqlite3.dart' as sqlite3;

const _tenantId = 'tenant-tele';
const _userId = 'operator-a';
const _generic400 = (
  400,
  <String, Object?>{
    'error': {'code': 'BAD_REQUEST', 'reason': 'invalid_request'},
  },
);
const _realWorkOrderUuid = '11111111-2222-3333-4444-555555555555';

void main() {
  group('PR-13 modelo de evento', () {
    test('1. enums mapeiam wire do backend', () {
      expect(TelemetryEventType.heartbeat.wire, 'heartbeat');
      expect(TelemetryEventType.appConnect.wire, 'app_connect');
      expect(TelemetryEventType.appDisconnect.wire, 'app_disconnect');
      expect(TelemetryEventType.serviceRefusal.wire, 'service_refusal');
      expect(
        TelemetryEventType.fromWire('service_refusal'),
        TelemetryEventType.serviceRefusal,
      );
      expect(TelemetrySignalType.wifi.wire, 'wifi');
      expect(TelemetrySignalType.mobile.wire, 'mobile');
      expect(TelemetrySignalType.none.wire, 'none');
      expect(
        TelemetrySignalType.fromWire('mobile'),
        TelemetrySignalType.mobile,
      );
      expect(TelemetrySignalType.fromWire(null), isNull);
      expect(TelemetrySignalType.fromWire('bogus'), isNull);
    });

    test('2. meia-coordenada e valores negativos sao rejeitados', () {
      expect(
        () => _event(latitude: -23.5, longitude: null),
        throwsA(isA<TelemetryValidationError>()),
      );
      expect(
        () => _event(latitude: null, longitude: -46.6),
        throwsA(isA<TelemetryValidationError>()),
      );
      expect(
        () => _event(latitude: -91, longitude: 10),
        throwsA(isA<TelemetryValidationError>()),
      );
      expect(
        () => _event(speedKmh: -1),
        throwsA(isA<TelemetryValidationError>()),
      );
    });

    test('3. capturedAt e createdAt sao normalizados para UTC', () {
      final event = _event(
        capturedAt: DateTime.parse('2026-07-24T12:00:00-03:00'),
      );
      expect(event.capturedAt.isUtc, isTrue);
      expect(event.capturedAt.toIso8601String(), '2026-07-24T15:00:00.000Z');
    });
  });

  group('PR-13 codec / contrato (RN-TELE-MOBILE-08)', () {
    test('4. endpoint mobile registrado', () {
      expect(TelemetryApiEndpoints.mobileTelemetry, '/api/v1/mobile/telemetry');
    });

    test('5. envelope flat + camelCase; lat/lng juntos so no heartbeat', () {
      const codec = TelemetryCodec();
      final request = codec.encodeRequest([
        _event(
          clientActionId: 'cai-hb',
          eventType: TelemetryEventType.heartbeat,
          latitude: -23.55,
          longitude: -46.63,
          accuracyMeters: 8,
          speedKmh: 36,
          signalType: TelemetrySignalType.mobile,
          appVersion: '1.0.0',
        ),
      ]);

      expect(request['client_batch_id'], startsWith('telemetry-batch-'));
      final events = request['events'] as List;
      final event = events.single as Map<String, Object?>;
      expect(event['client_action_id'], 'cai-hb');
      expect(event['eventType'], 'heartbeat');
      expect(event['capturedAt'], isA<String>());
      expect(event['lat'], -23.55);
      expect(event['lng'], -46.63);
      expect(event['accuracyM'], 8);
      expect(event['speedKmh'], 36);
      expect(event['signalType'], 'mobile');
      expect(event['appVersion'], '1.0.0');
    });

    test('6. evento sem GPS nao emite lat/lng (só heartbeat consentido)', () {
      const codec = TelemetryCodec();
      final request = codec.encodeRequest([
        _event(
          clientActionId: 'cai-refusal',
          eventType: TelemetryEventType.serviceRefusal,
          latitude: null,
          longitude: null,
          workOrderId: _realWorkOrderUuid,
          refusalReason: 'customer_absent',
        ),
      ]);
      final event = (request['events'] as List).single as Map<String, Object?>;
      expect(event.containsKey('lat'), isFalse);
      expect(event.containsKey('lng'), isFalse);
      expect(event['workOrderId'], _realWorkOrderUuid);
      expect(event['refusalReason'], 'customer_absent');
    });

    test('7. §2.8 — payload nunca carrega tenant/token/path', () {
      const codec = TelemetryCodec();
      final serialized = jsonEncode(
        codec.encodeRequest([
          _event(
            latitude: -23.55,
            longitude: -46.63,
            signalType: TelemetrySignalType.wifi,
            appVersion: '1.0.0',
          ),
        ]),
      );
      for (final forbidden in const [
        'tenant_id',
        'tenantId',
        'Authorization',
        'Bearer',
        'accessToken',
        'refreshToken',
        'password',
        'base64',
        '"path"',
      ]) {
        expect(serialized, isNot(contains(forbidden)), reason: forbidden);
      }
    });

    test('8. decodeResponse le data.results e tolera results na raiz', () {
      const codec = TelemetryCodec();
      final decoded = codec.decodeResponse({
        'data': {
          'summary': {'received': 2, 'accepted': 1, 'rejected': 1},
          'results': [
            {'client_action_id': 'a', 'status': 'accepted'},
            {
              'client_action_id': 'b',
              'status': 'rejected',
              'reason': 'tracking_consent_required',
            },
          ],
        },
      });
      expect(decoded, hasLength(2));
      expect(decoded[0].isAccepted, isTrue);
      expect(decoded[1].isRejected, isTrue);
      expect(decoded[1].reason, 'tracking_consent_required');

      final rootLevel = codec.decodeResponse({
        'results': [
          {'client_action_id': 'c', 'status': 'already_applied'},
        ],
      });
      expect(rootLevel.single.isAccepted, isTrue);
    });
  });

  group('PR-13 buffer Drift dedicado', () {
    test('9. enqueue/pending filtra tenant e teto de lote', () async {
      final store = InMemoryTelemetryLocalStore();
      for (var i = 0; i < 60; i++) {
        await store.enqueue(_connectEvent(localId: 'e$i'));
      }
      await store.enqueue(_connectEvent(localId: 'other', tenantId: 'x'));
      await store.enqueue(
        _connectEvent(
          localId: 'exhausted',
          retryCount: 5,
          status: SyncStatus.failed,
        ),
      );

      final pending = await store.pendingForTenant(
        _tenantId,
        userId: _userId,
        limit: 50,
      );
      expect(pending, hasLength(50));
      expect(pending.every((e) => e.tenantId == _tenantId), isTrue);
      expect(
        (await store.pendingForTenant(
          _tenantId,
          userId: _userId,
          limit: 100,
        )).any((e) => e.localId == 'exhausted'),
        isTrue,
        reason: 'falhar muitas vezes não tira o evento da fila',
      );
    });

    test('10. remove e purgeSynced limpam o buffer', () async {
      final store = InMemoryTelemetryLocalStore();
      await store.enqueue(_connectEvent(localId: 'a'));
      await store.enqueue(
        _connectEvent(localId: 'b', status: SyncStatus.synced),
      );
      await store.remove('a', _tenantId, _userId);
      await store.purgeSynced(_tenantId, _userId);
      expect(await store.eventsForTenant(_tenantId), isEmpty);
    });

    for (final drift in [false, true]) {
      test('T-TS-G1 envio e retomada por titular (drift=$drift)', () async {
        final db = drift ? AppDatabase.openInMemory() : null;
        if (db != null) addTearDown(db.close);
        final store = db == null
            ? InMemoryTelemetryLocalStore()
            : DriftTelemetryLocalStore(db);
        final previous = _event(
          localId: 'previous',
          clientActionId: 'previous-action',
          userId: 'previous-user',
          status: SyncStatus.failed,
          retryCount: 4,
        );
        final current = _event(
          localId: 'current',
          clientActionId: 'current-action',
        );
        final legacy = _event(localId: 'legacy', userId: null);
        for (final event in [previous, current, legacy]) {
          await store.enqueue(event);
        }

        final api = _FakeTelemetryApi();
        Future<TelemetryFlushSummary> flush(String? userId) =>
            TelemetrySyncService(
              store: store,
              api: api,
              userId: userId,
            ).flushTenant(_tenantId);
        expect((await flush(null)).purged, 0);
        expect(api.batches, isEmpty);
        expect((await flush(_userId)).accepted, 1);
        expect(api.batches.single, [current]);
        expect(
          await store.eventsForTenant(_tenantId),
          unorderedEquals([previous, legacy]),
        );

        expect((await flush('previous-user')).accepted, 1);
        expect(api.batches.last, [previous]);
        expect(await store.eventsForTenant(_tenantId), [legacy]);
      });

      test(
        'T-TS-G1 remocao confere titular na escrita (drift=$drift)',
        () async {
          final db = drift ? AppDatabase.openInMemory() : null;
          if (db != null) addTearDown(db.close);
          final store = db == null
              ? InMemoryTelemetryLocalStore()
              : DriftTelemetryLocalStore(db);
          final sent = _event(localId: 'position');
          final replacement = _event(
            localId: sent.localId,
            userId: 'previous-user',
            clientActionId: 'previous-action',
            retryCount: 4,
          );
          await store.enqueue(sent);
          final api = _FakeTelemetryApi(
            responder: (events) async {
              expect(events, [sent]);
              await store.save(replacement);
              return [
                TelemetrySyncResult(
                  clientActionId: sent.clientActionId,
                  status: 'accepted',
                ),
              ];
            },
          );
          await TelemetrySyncService(
            store: store,
            api: api,
            userId: _userId,
          ).flushTenant(_tenantId);

          expect(await store.eventsForTenant(_tenantId), [replacement]);
        },
      );
    }

    test('T-TS-G1 legado sem titular permanece fora do envio', () async {
      final db = AppDatabase(
        NativeDatabase.memory(
          setup: (raw) {
            raw.execute('''
CREATE TABLE telemetry_events (
  local_id TEXT NOT NULL PRIMARY KEY, tenant_id TEXT NOT NULL,
  client_action_id TEXT NOT NULL, event_type TEXT NOT NULL,
  captured_at INTEGER NOT NULL, latitude REAL, longitude REAL,
  accuracy_meters REAL, speed_kmh REAL, signal_type TEXT, app_version TEXT,
  work_order_id TEXT, refusal_reason TEXT, sync_status TEXT NOT NULL,
  retry_count INTEGER NOT NULL DEFAULT 0, last_error_code TEXT,
  last_safe_error TEXT, created_at INTEGER NOT NULL, synced_at INTEGER
);
PRAGMA user_version = 22;
''');
            raw.execute(
              "INSERT INTO telemetry_events (local_id, tenant_id, client_action_id, "
              "event_type, captured_at, latitude, longitude, sync_status, "
              "retry_count, created_at) VALUES "
              "('legacy', ?, 'legacy-action', 'heartbeat', 1000, 1, 2, 'failed', 3, 1000)",
              [_tenantId],
            );
          },
        ),
      );
      addTearDown(db.close);
      final store = DriftTelemetryLocalStore(db);
      final api = _FakeTelemetryApi();
      final summary = await TelemetrySyncService(
        store: store,
        api: api,
        userId: 'current',
      ).flushTenant(_tenantId);

      final kept = await store.eventsForTenant(_tenantId);
      expect(
        [
          api.batches.length,
          summary.purged,
          kept.map((e) => e.localId).toList(),
        ],
        [
          0,
          0,
          ['legacy'],
        ],
      );
      expect(kept.single.retryCount, 3);
      expect(kept.single.clientActionId, 'legacy-action');
      expect(kept.single.latitude, 1);
      expect(kept.single.longitude, 2);
    });

    test('11. upgrade Drift 11→12 cria telemetry_events (aditivo)', () async {
      final file = await _legacyDatabaseFile(11);
      final db = AppDatabase(NativeDatabase(file));
      addTearDown(db.close);
      final store = DriftTelemetryLocalStore(db);

      await store.enqueue(
        _event(
          localId: 'drift-1',
          eventType: TelemetryEventType.heartbeat,
          latitude: -23.55,
          longitude: -46.63,
          speedKmh: 36,
          signalType: TelemetrySignalType.wifi,
        ),
      );
      final loaded = await store.eventsForTenant(_tenantId);
      expect(loaded.single.localId, 'drift-1');
      expect(loaded.single.eventType, TelemetryEventType.heartbeat);
      expect(loaded.single.speedKmh, 36);
      expect(loaded.single.signalType, TelemetrySignalType.wifi);
    });
  });

  group('PR-13 captura foreground + consent-gate (RN-01/05)', () {
    test('12. sem permissao field_location:send → nao captura GPS', () async {
      final store = InMemoryTelemetryLocalStore();
      final capture = _captureService(
        store: store,
        consentAccepted: true,
        hasPermission: false,
      );
      final result = await capture.captureHeartbeat(tenantId: _tenantId);
      expect(result.outcome, TelemetryCaptureOutcome.skippedNoConsent);
      expect(await store.eventsForTenant(_tenantId), isEmpty);
    });

    test(
      '13. sem consentimento de dispositivo → zero coordenada no buffer',
      () async {
        final store = InMemoryTelemetryLocalStore();
        final capture = _captureService(
          store: store,
          consentAccepted: false,
          hasPermission: true,
        );
        final result = await capture.captureHeartbeat(tenantId: _tenantId);
        expect(result.outcome, TelemetryCaptureOutcome.skippedNoConsent);
        final events = await store.eventsForTenant(_tenantId);
        expect(events, isEmpty);
      },
    );

    test(
      '14. com consentimento → heartbeat com GPS e speed km/h (m/s×3,6)',
      () async {
        final store = InMemoryTelemetryLocalStore();
        final capture = _captureService(
          store: store,
          consentAccepted: true,
          hasPermission: true,
          fix: _fix(speedMetersPerSecond: 10),
        );
        final result = await capture.captureHeartbeat(tenantId: _tenantId);
        expect(result.isQueued, isTrue);
        final event = (await store.eventsForTenant(_tenantId)).single;
        expect(event.eventType, TelemetryEventType.heartbeat);
        expect(event.hasGps, isTrue);
        expect(event.latitude, -23.55052);
        expect(event.speedKmh, closeTo(36, 0.0001));
        expect(event.signalType, TelemetrySignalType.mobile);
        expect(event.appVersion, isNotEmpty);
      },
    );

    test('15. distanceFilter suprime heartbeat parado', () async {
      final store = InMemoryTelemetryLocalStore();
      var i = 0;
      final capture = _captureService(
        store: store,
        consentAccepted: true,
        hasPermission: true,
        fix: _fix(),
        distanceFilterMeters: 25,
        idFactory: () => 'hb-${i++}',
      );
      final first = await capture.captureHeartbeat(tenantId: _tenantId);
      final second = await capture.captureHeartbeat(tenantId: _tenantId);
      expect(first.isQueued, isTrue);
      expect(second.outcome, TelemetryCaptureOutcome.skippedDistanceFilter);
      expect(await store.eventsForTenant(_tenantId), hasLength(1));
    });

    test(
      '16. foreground-only: stop interrompe a captura (sem background)',
      () async {
        final store = InMemoryTelemetryLocalStore();
        var i = 0;
        final capture = _captureService(
          store: store,
          consentAccepted: true,
          hasPermission: true,
          fix: _fix(),
          distanceFilterMeters: 0,
          heartbeatInterval: const Duration(milliseconds: 25),
          idFactory: () => 'hb-${i++}',
        );
        addTearDown(capture.stop);

        capture.start(() => _tenantId);
        await Future<void>.delayed(const Duration(milliseconds: 120));
        final duringForeground = (await store.eventsForTenant(
          _tenantId,
        )).length;
        expect(duringForeground, greaterThan(0));

        capture.stop();
        expect(capture.isCapturing, isFalse);
        final afterStop = (await store.eventsForTenant(_tenantId)).length;
        await Future<void>.delayed(const Duration(milliseconds: 120));
        final afterBackground = (await store.eventsForTenant(_tenantId)).length;
        // Nenhum ponto novo capturado em background.
        expect(afterBackground, afterStop);
      },
    );

    test(
      '16b. stop com a captura em voo não grava ponto depois do stop (RN-TELE-MOBILE-05)',
      () async {
        final store = InMemoryTelemetryLocalStore();
        final gps = _GatedDeviceLocationProvider(_fix());
        final capture = TelemetryCaptureService(
          store: store,
          deviceLocationProvider: gps,
          consentStore: InMemoryLocationConsentStore(accepted: true),
          signalSource: const FixedTelemetrySignalSource(
            TelemetrySignalType.mobile,
          ),
          currentUserId: () => _userId,
          hasLocationSendPermission: () => true,
          idFactory: () => 'hb-voo',
          heartbeatInterval: const Duration(milliseconds: 10),
          distanceFilterMeters: 0,
        );
        addTearDown(capture.stop);

        capture.start(() => _tenantId);
        // A captura do 1º tick está em voo: esperando o GPS responder.
        await gps.entered.future;
        // O app vai para background ANTES de o GPS responder.
        capture.stop();
        gps.release();
        await pumpEventQueue();

        expect(capture.isCapturing, isFalse);
        expect(await store.eventsForTenant(_tenantId), isEmpty);
      },
    );
  });

  group('PR-13 eventos de ciclo + recusa (RN-06)', () {
    test('17. connect/disconnect com de-dup por estado', () async {
      final store = InMemoryTelemetryLocalStore();
      final capture = _captureService(store: store);

      final connect1 = await capture.recordAppConnect(tenantId: _tenantId);
      final connect2 = await capture.recordAppConnect(tenantId: _tenantId);
      final disconnect1 = await capture.recordAppDisconnect(
        tenantId: _tenantId,
      );
      final disconnect2 = await capture.recordAppDisconnect(
        tenantId: _tenantId,
      );

      expect(connect1, isNotNull);
      expect(connect2, isNull); // de-dup
      expect(disconnect1, isNotNull);
      expect(disconnect2, isNull); // de-dup
      final events = await store.eventsForTenant(_tenantId);
      expect(events.map((e) => e.eventType), [
        TelemetryEventType.appConnect,
        TelemetryEventType.appDisconnect,
      ]);
      expect(events.every((e) => !e.hasGps), isTrue);
    });

    test(
      '18. recusa usa serverId UUID real (nunca id local) + de-dup',
      () async {
        final store = InMemoryTelemetryLocalStore();
        final capture = _captureService(store: store);

        final real = await capture.recordServiceRefusal(
          tenantId: _tenantId,
          workOrderServerId: _realWorkOrderUuid,
          reason: 'customer_absent',
        );
        final duplicate = await capture.recordServiceRefusal(
          tenantId: _tenantId,
          workOrderServerId: _realWorkOrderUuid,
          reason: 'customer_absent',
        );
        final localOnly = await capture.recordServiceRefusal(
          tenantId: _tenantId,
          workOrderServerId: 'wo-local-999',
          reason: 'unsafe_site',
        );

        expect(real!.workOrderId, _realWorkOrderUuid);
        expect(real.refusalReason, 'customer_absent');
        expect(real.hasGps, isFalse);
        expect(duplicate, isNull); // de-dup (mesma OS + motivo)
        expect(
          localOnly!.workOrderId,
          isNull,
        ); // id local nunca vira workOrderId
      },
    );

    test('19. reportUnableToStart alimenta a trilha de telemetria', () async {
      final telemetryStore = InMemoryTelemetryLocalStore();
      final capture = _captureService(store: telemetryStore);
      final repo = _workOrderRepository(
        onServiceRefusalTelemetry:
            ({
              required String tenantId,
              required String? workOrderServerId,
              required String reason,
            }) async {
              await capture.recordServiceRefusal(
                tenantId: tenantId,
                workOrderServerId: workOrderServerId,
                reason: reason,
              );
            },
      );

      await repo.reportUnableToStart(
        localId: 'wo-local-ref',
        reason: 'customer_absent',
        note: 'Cliente ausente no local.',
      );

      final events = await telemetryStore.eventsForTenant(_tenantId);
      expect(events.single.eventType, TelemetryEventType.serviceRefusal);
      expect(events.single.workOrderId, _realWorkOrderUuid);
      expect(events.single.refusalReason, 'customer_absent');
      expect(events.single.hasGps, isFalse);
    });
  });

  group('PR-13 flush em lote / idempotencia (RN-02/03/04)', () {
    test('20. flush â‰¤50, accepted purga do buffer', () async {
      final store = InMemoryTelemetryLocalStore();
      for (var i = 0; i < 60; i++) {
        await store.enqueue(
          _connectEvent(localId: 'e$i', clientActionId: 'c$i'),
        );
      }
      final api = _FakeTelemetryApi();
      final service = TelemetrySyncService(
        userId: _userId,
        store: store,
        api: api,
      );

      final summary = await service.flushTenant(_tenantId);

      expect(api.batches.single, hasLength(50)); // teto de lote respeitado
      expect(summary.accepted, 50);
      expect((await store.eventsForTenant(_tenantId)), hasLength(10));
    });

    test(
      '21. idempotencia: already_applied purga e nao re-enfileira',
      () async {
        final store = InMemoryTelemetryLocalStore();
        await store.enqueue(
          _connectEvent(localId: 'e1', clientActionId: 'cai-1'),
        );
        final api = _FakeTelemetryApi(
          responder: (events) => [
            for (final e in events)
              TelemetrySyncResult(
                clientActionId: e.clientActionId,
                status: 'already_applied',
              ),
          ],
        );
        final service = TelemetrySyncService(
          userId: _userId,
          store: store,
          api: api,
        );

        final summary = await service.flushTenant(_tenantId);
        expect(summary.alreadyApplied, 1);
        expect(await store.eventsForTenant(_tenantId), isEmpty);

        // Re-flush não reenvia nada (buffer vazio).
        final again = await service.flushTenant(_tenantId);
        expect(again.purged, 0);
        expect(api.batches, hasLength(1));
      },
    );

    test(
      '22. rejected:tracking_consent_required é terminal (sem retry)',
      () async {
        final store = InMemoryTelemetryLocalStore();
        await store.enqueue(
          _connectEvent(localId: 'e1', clientActionId: 'cai-1'),
        );
        final api = _FakeTelemetryApi(
          responder: (events) => [
            for (final e in events)
              TelemetrySyncResult(
                clientActionId: e.clientActionId,
                status: 'rejected',
                reason: 'tracking_consent_required',
              ),
          ],
        );
        final service = TelemetrySyncService(
          userId: _userId,
          store: store,
          api: api,
        );

        final summary = await service.flushTenant(_tenantId);
        expect(summary.rejected, 1);
        expect(await store.eventsForTenant(_tenantId), isEmpty);
      },
    );

    test(
      '23. offline→fila→replay: erro de rede vira failed retryable, id estavel',
      () async {
        final store = InMemoryTelemetryLocalStore();
        await store.enqueue(
          _connectEvent(localId: 'e1', clientActionId: 'cai-1'),
        );
        final failing = _FakeTelemetryApi(error: const ApiNetworkError());
        final service = TelemetrySyncService(
          userId: _userId,
          store: store,
          api: failing,
        );

        final firstSummary = await service.flushTenant(_tenantId);
        expect(firstSummary.failed, 1);
        final pendingAfterFail = await store.pendingForTenant(
          _tenantId,
          userId: _userId,
        );
        expect(pendingAfterFail.single.syncStatus, SyncStatus.failed);
        expect(pendingAfterFail.single.retryCount, 1);
        expect(pendingAfterFail.single.clientActionId, 'cai-1'); // id estavel
        // §2.8: mensagem de erro nunca vaza coordenada/PII.
        expect(pendingAfterFail.single.lastSafeError, isNot(contains('-23.')));

        // Volta online: mesmo clientActionId → aceito → purgado.
        final ok = _FakeTelemetryApi();
        final recovered = TelemetrySyncService(
          userId: _userId,
          store: store,
          api: ok,
        );
        final secondSummary = await recovered.flushTenant(_tenantId);
        expect(secondSummary.accepted, 1);
        expect(ok.batches.single.single.clientActionId, 'cai-1');
        expect(await store.eventsForTenant(_tenantId), isEmpty);
      },
    );

    test('24. evento que falhou muitas vezes continua guardado', () async {
      final store = InMemoryTelemetryLocalStore();
      await store.enqueue(
        _connectEvent(
          localId: 'e1',
          clientActionId: 'cai-1',
          retryCount: 4,
          status: SyncStatus.failed,
        ),
      );
      final failing = _FakeTelemetryApi(error: const ApiNetworkError());
      final service = TelemetrySyncService(
        userId: _userId,
        store: store,
        api: failing,
      );

      await service.flushTenant(_tenantId);
      expect((await store.eventsForTenant(_tenantId)).single.retryCount, 5);
    });
  });

  group('Recusas HTTP da telemetria', () {
    test('400 genérico aumenta a espera persistida até 60 minutos', () async {
      FlutterSecureStorage.setMockInitialValues({});
      final store = InMemoryTelemetryLocalStore([_event()]);
      var now = DateTime.utc(2026, 12, 28);
      var requests = 0;
      final dio = Dio(BaseOptions(baseUrl: 'http://localhost'));
      addTearDown(dio.close);
      dio.httpClientAdapter = _TelemetryAdapter((events) {
        requests++;
        return _generic400;
      });

      // Recria serviço e porta de espera a cada chamada, como ao abrir o app.
      Future<TelemetryFlushSummary> flush() => TelemetrySyncService(
        store: store,
        api: DioTelemetryApi(dio),
        retryGate: TelemetryRetryGate(clock: () => now),
        userId: 'operator-a',
      ).flushTenant(_tenantId);

      var attempts = 0;
      for (final minutes in [1, 2, 4, 8, 16, 32, 60, 60]) {
        expect((await flush()).failed, 1);
        expect(requests, ++attempts);
        now = now.add(Duration(minutes: minutes, seconds: -1));
        await flush();
        expect(requests, attempts, reason: 'ainda em espera de $minutes min');
        expect(
          (await store.eventsForTenant(_tenantId)).single.localId,
          'tele-local-1',
        );
        now = now.add(const Duration(seconds: 1));
      }
      expect((await flush()).failed, 1);
      expect(requests, attempts + 1);
    });

    test('versão nova retoma e resposta aceita zera a progressão', () async {
      FlutterSecureStorage.setMockInitialValues({});
      final store = InMemoryTelemetryLocalStore([_event()]);
      var now = DateTime.utc(2026, 12, 28);
      var requests = 0;
      var accept = false;
      final dio = Dio(BaseOptions(baseUrl: 'http://localhost'));
      addTearDown(dio.close);
      dio.httpClientAdapter = _TelemetryAdapter((events) {
        requests++;
        if (!accept) return _generic400;
        return (
          200,
          {
            'data': {
              'results': [
                {
                  'client_action_id': events.single['client_action_id'],
                  'status': 'accepted',
                },
              ],
            },
          },
        );
      });

      Future<TelemetryFlushSummary> flush(String version) =>
          TelemetrySyncService(
            store: store,
            api: DioTelemetryApi(dio),
            retryGate: TelemetryRetryGate(
              clock: () => now,
              appVersion: version,
            ),
            userId: 'operator-a',
          ).flushTenant(_tenantId);

      await flush('1');
      await flush('1');
      expect(requests, 1);
      await flush('2');
      expect(requests, 2);
      now = now.add(const Duration(minutes: 1));
      await flush('2');
      expect(requests, 3);
      now = now.add(const Duration(minutes: 2));
      accept = true;
      expect((await flush('2')).accepted, 1);
      expect(await store.eventsForTenant(_tenantId), isEmpty);

      accept = false;
      await store.enqueue(_event());
      await flush('2');
      expect(requests, 5);
      now = now.add(const Duration(minutes: 1));
      await flush('2');
      expect(requests, 6, reason: 'a aceitação voltou a espera para 1 min');
    });

    test('login e sincronização manual retomam só a fila do titular', () async {
      FlutterSecureStorage.setMockInitialValues({});
      final store = InMemoryTelemetryLocalStore();
      final gate = TelemetryRetryGate(clock: () => DateTime.utc(2026, 12, 28));
      var requests = 0;
      final dio = Dio(BaseOptions(baseUrl: 'http://localhost'));
      addTearDown(dio.close);
      dio.httpClientAdapter = _TelemetryAdapter((events) {
        requests++;
        return _generic400;
      });
      final storage = InMemoryAuthTokenStorage();
      final container = ProviderContainer(
        overrides: [
          authTokenStorageProvider.overrideWithValue(storage),
          authRepositoryProvider.overrideWithValue(
            LocalDevAuthRepository(storage: storage),
          ),
          bootstrapSessionProvider.overrideWith(
            (_) async => const BootstrapSession(
              activeTenant: TenantContext(
                tenantId: _tenantId,
                displayName: 'Test',
              ),
              enabledModules: [],
              permissions: PermissionSet({'field_location:send'}),
            ),
          ),
          telemetryRetryGateProvider.overrideWithValue(gate),
          telemetryLocalStoreProvider.overrideWithValue(store),
          telemetryApiProvider.overrideWithValue(DioTelemetryApi(dio)),
          telemetryCaptureServiceProvider.overrideWith(
            (_) => throw UnsupportedError('captura'),
          ),
          locationConsentSyncProvider.overrideWithValue(
            LocationConsentSync(
              store: InMemoryLocationConsentStore(),
              currentOwner: () => null,
              api: () => throw UnsupportedError('consentimento'),
              fieldLocationStore: () =>
                  throw UnsupportedError('posição antiga'),
              telemetryStore: () => store,
            ),
          ),
        ],
      );
      addTearDown(container.dispose);
      await container.read(authStateProvider.future);
      await container.read(bootstrapSessionProvider.future);
      final auth = container.read(authStateProvider.notifier);
      Future<void> login() => auth.login(
        email: 'operator@example.test',
        password: 'test',
        tenantId: _tenantId,
      );
      await login();
      final userId = container
          .read(authStateProvider)
          .requireValue
          .session!
          .user
          .sub;
      await store.enqueue(_event(userId: userId));
      final coordinator = container.read(autoSyncCoordinatorProvider.notifier);
      await coordinator.sendPositions();
      await coordinator.sendPositions();
      expect(requests, 1);

      // As outras chaves estão livres para enviar e ganham esperas próprias.
      final otherTeam = InMemoryTelemetryLocalStore([
        _event(tenantId: 'other-team', userId: userId),
      ]);
      Future<void> failOther(
        TelemetryLocalStore buffer,
        String tenant,
        String person,
      ) async {
        await TelemetrySyncService(
          store: buffer,
          api: DioTelemetryApi(dio),
          retryGate: gate,
          userId: person,
        ).flushTenant(tenant);
      }

      await failOther(otherTeam, 'other-team', userId);
      await failOther(
        InMemoryTelemetryLocalStore([_event(userId: 'other-person')]),
        _tenantId,
        'other-person',
      );
      expect(requests, 3);

      await login();
      await coordinator.sendPositions();
      expect(requests, 4, reason: 'novo login da mesma pessoa');
      await coordinator.triggerManual();
      expect(requests, 5, reason: 'toque em sincronizar');
      await coordinator.sendPositions();
      expect(requests, 5, reason: 'novo 400 volta a aguardar');
      expect((await gate.read('other-team', userId)).waiting, isTrue);
      expect((await gate.read(_tenantId, 'other-person')).waiting, isTrue);
      expect(
        (await store.eventsForTenant(_tenantId)).single.localId,
        'tele-local-1',
      );
    });

    test(
      'motivo desconhecido preserva posição mesmo após isolamento',
      () async {
        final store = InMemoryTelemetryLocalStore();
        await store.enqueue(
          _event(localId: 'position', clientActionId: 'position'),
        );
        final dio = Dio(BaseOptions(baseUrl: 'http://localhost'));
        dio.httpClientAdapter = _TelemetryAdapter(
          (events) => (
            422,
            {
              'error': {
                'code': 'TELEMETRY_VALIDATION',
                'reason': 'invalid_proxy_position',
              },
            },
          ),
        );
        final summary = await TelemetrySyncService(
          userId: _userId,
          store: store,
          api: DioTelemetryApi(dio),
        ).flushTenant(_tenantId);
        expect(summary.rejected, 0);
        expect(
          (await store.eventsForTenant(_tenantId)).single.clientActionId,
          'position',
        );
      },
    );

    test('contexto, envelope e código alheio preservam posições', () async {
      for (final error in [
        {'code': 'TELEMETRY_VALIDATION', 'reason': 'operator_profile_required'},
        {'code': 'TELEMETRY_VALIDATION', 'reason': 'invalid_envelope'},
        {'code': 'TELEMETRY_VALIDATION', 'reason': 'empty_batch'},
        {'code': 'TELEMETRY_VALIDATION', 'reason': 'batch_too_large'},
        {'code': 'OTHER', 'reason': 'invalid_coordinate'},
      ]) {
        final store = InMemoryTelemetryLocalStore();
        await store.enqueue(
          _event(localId: 'position', clientActionId: 'position'),
        );
        final dio = Dio(BaseOptions(baseUrl: 'http://localhost'));
        dio.httpClientAdapter = _TelemetryAdapter(
          (events) => (422, {'error': error}),
        );
        final summary = await TelemetrySyncService(
          userId: _userId,
          store: store,
          api: DioTelemetryApi(dio),
        ).flushTenant(_tenantId);
        expect(summary.rejected, 0, reason: '$error');
        expect(
          await store.eventsForTenant(_tenantId),
          hasLength(1),
          reason: '$error',
        );
      }
    });

    test(
      'erro de item confirmado isola o inválido e envia os válidos',
      () async {
        final store = InMemoryTelemetryLocalStore();
        for (final id in ['good1', 'bad', 'good2']) {
          await store.enqueue(
            _event(
              localId: id,
              clientActionId: id,
              workOrderId: id == 'bad' ? 'not-a-uuid' : null,
            ),
          );
        }
        final dio = Dio(BaseOptions(baseUrl: 'http://localhost'));
        dio.httpClientAdapter = _TelemetryAdapter((events) {
          if (events.any((e) => e['workOrderId'] == 'not-a-uuid')) {
            return (
              422,
              {
                'error': {
                  'code': 'TELEMETRY_VALIDATION',
                  'reason': 'invalid_uuid',
                },
              },
            );
          }
          return (
            200,
            {
              'data': {
                'results': [
                  for (final e in events)
                    {
                      'client_action_id': e['client_action_id'],
                      'status': 'accepted',
                    },
                ],
              },
            },
          );
        });
        final summary = await TelemetrySyncService(
          userId: _userId,
          store: store,
          api: DioTelemetryApi(dio),
        ).flushTenant(_tenantId);
        expect(summary.rejected, 1);
        expect(summary.accepted, 2);
        expect(await store.eventsForTenant(_tenantId), isEmpty);
      },
    );
  });

  group('Telemetria durante troca de sessão', () {
    const refusal = ApiServerError(statusCode: 422);
    final first = _event(localId: 'first', clientActionId: 'action-first');
    final second = _event(
      localId: 'second',
      clientActionId: 'action-second',
      capturedAt: first.capturedAt.add(const Duration(seconds: 1)),
      retryCount: 2,
    );

    test('T-TS-1 encerra a sessão durante a leitura da fila', () async {
      final readStarted = Completer<void>();
      final finishRead = Completer<void>();
      final store = _SessionTelemetryStore(
        [first],
        afterRead: () {
          readStarted.complete();
          return finishRead.future;
        },
      );
      final api = _FakeTelemetryApi();
      var epoch = 1;
      final capturedEpoch = epoch;
      final service = TelemetrySyncService(
        userId: _userId,
        store: store,
        api: api,
        sessionStillLive: () => epoch == capturedEpoch,
      );

      final flush = service.flushTenant(_tenantId);
      await readStarted.future;
      epoch++;
      finishRead.complete();
      final summary = await flush;

      expect(api.batches, isEmpty);
      expect(store.writes, isEmpty);
      expect(await store.eventsForTenant(_tenantId), [same(first)]);
      expect(summary.purged, 0);
      expect(summary.failed, 0);
    });

    for (final (name, error) in [
      ('resposta parcial', null),
      ('recusa do lote', refusal),
      ('falha de rede', const ApiNetworkError()),
      ('400 genérico', const TelemetryUnidentifiedRefusal()),
    ]) {
      test('T-TS-2 ignora $name depois de encerrar a sessão', () async {
        TelemetryRetryGate? gate;
        if (error is TelemetryUnidentifiedRefusal) {
          FlutterSecureStorage.setMockInitialValues({});
          gate = TelemetryRetryGate(clock: () => DateTime.utc(2026, 12, 28));
          await gate.postpone(_tenantId, 'outro-titular', 0);
        }
        final started = Completer<void>();
        final reply = Completer<List<TelemetrySyncResult>>();
        final store = _SessionTelemetryStore([first, second]);
        final api = _FakeTelemetryApi(
          responder: (events) {
            if (events.length == 1) return [];
            started.complete();
            return reply.future;
          },
        );
        var live = true;
        final service = TelemetrySyncService(
          store: store,
          api: api,
          retryGate: gate,
          userId: _userId,
          sessionStillLive: () => live,
        );

        final flush = service.flushTenant(_tenantId);
        await started.future;
        live = false;
        if (error == null) {
          reply.complete([
            TelemetrySyncResult(
              clientActionId: first.clientActionId,
              status: 'accepted',
            ),
          ]);
        } else {
          reply.completeError(error);
        }
        final summary = await flush;

        expect(api.batches, [
          [first, second],
        ]);
        expect(store.writes, isEmpty);
        expect(await store.eventsForTenant(_tenantId), [
          same(first),
          same(second),
        ]);
        expect(summary.purged, 0);
        expect(summary.failed, 0);
        if (gate != null) {
          expect(await gate.read(_tenantId, _userId), (
            minutes: 0,
            waiting: false,
          ));
          expect((await gate.read(_tenantId, 'outro-titular')).waiting, isTrue);
          final nextApi = _FakeTelemetryApi();
          final next = TelemetrySyncService(
            store: store,
            api: nextApi,
            retryGate: gate,
            userId: _userId,
            sessionStillLive: () => true,
          );
          expect((await next.flushTenant(_tenantId)).accepted, 2);
          expect(nextApi.batches, [
            [first, second],
          ]);
        }
      });
    }

    for (final (name, endSession, rejectItem) in [
      ('conserva o item com resposta tardia', true, false),
      ('conserva o item com recusa tardia', true, true),
      ('sessão viva aplica a recusa e continua o fallback', false, true),
    ]) {
      test('T-TS-3 $name', () async {
        final started = Completer<void>();
        final reply = Completer<List<TelemetrySyncResult>>();
        final store = _SessionTelemetryStore([first, second]);
        final api = _FakeTelemetryApi(
          responder: (events) {
            if (events.length > 1) throw refusal;
            if (events.single == first) {
              started.complete();
              return reply.future;
            }
            return [
              TelemetrySyncResult(
                clientActionId: second.clientActionId,
                status: 'already_applied',
              ),
            ];
          },
        );
        var live = true;
        final service = TelemetrySyncService(
          userId: _userId,
          store: store,
          api: api,
          sessionStillLive: () => live,
        );

        final flush = service.flushTenant(_tenantId);
        await started.future;
        live = !endSession;
        if (rejectItem) {
          reply.completeError(refusal);
        } else {
          reply.complete([
            TelemetrySyncResult(
              clientActionId: first.clientActionId,
              status: 'accepted',
            ),
          ]);
        }
        final summary = await flush;

        expect(api.batches, [
          [first, second],
          [first],
          if (live) [second],
        ]);
        expect(store.writes, live ? ['remove:first', 'remove:second'] : []);
        expect(await store.eventsForTenant(_tenantId), [
          if (!live) ...[same(first), same(second)],
        ]);
        expect(summary.rejected, live ? 1 : 0);
        expect(summary.alreadyApplied, live ? 1 : 0);
        expect(summary.accepted, 0);
        expect(summary.failed, 0);
      });
    }

    for (final failBatch in [false, true]) {
      final write = failBatch ? 'failed' : 'remove';
      test('interrompe depois da primeira escrita ($write)', () async {
        final writing = Completer<void>();
        final finishWrite = Completer<void>();
        final store = _SessionTelemetryStore(
          [first, second],
          afterWrite: () {
            if (writing.isCompleted) return Future<void>.value();
            writing.complete();
            return finishWrite.future;
          },
        );
        final api = _FakeTelemetryApi(
          error: failBatch ? const ApiNetworkError() : null,
        );
        var live = true;
        final service = TelemetrySyncService(
          userId: _userId,
          store: store,
          api: api,
          sessionStillLive: () => live,
        );

        final flush = service.flushTenant(_tenantId);
        await writing.future;
        live = false;
        finishWrite.complete();
        final summary = await flush;

        expect(store.writes, ['$write:first']);
        expect((await store.eventsForTenant(_tenantId)).last, same(second));
        expect(summary.accepted, failBatch ? 0 : 1);
        expect(summary.failed, failBatch ? 1 : 0);
      });
    }
  });

  group('PR-13 sinal de rede', () {
    test('25. connectivity → signalType (wifi/mobile/none)', () {
      expect(mapConnectivityToSignal([_wifi]), TelemetrySignalType.wifi);
      expect(mapConnectivityToSignal([_mobile]), TelemetrySignalType.mobile);
      expect(mapConnectivityToSignal([_none]), TelemetrySignalType.none);
    });
  });
}

// ── connectivity_plus helpers ──────────────────────────────────────────────────

const _wifi = ConnectivityResult.wifi;
const _mobile = ConnectivityResult.mobile;
const _none = ConnectivityResult.none;

// ── builders ────────────────────────────────────────────────────────────────────

TelemetryEvent _event({
  String localId = 'tele-local-1',
  String clientActionId = 'cai-1',
  String tenantId = _tenantId,
  String? userId = _userId,
  TelemetryEventType eventType = TelemetryEventType.heartbeat,
  DateTime? capturedAt,
  double? latitude = -23.55052,
  double? longitude = -46.633308,
  double? accuracyMeters,
  double? speedKmh,
  TelemetrySignalType? signalType,
  String? appVersion,
  String? workOrderId,
  String? refusalReason,
  SyncStatus status = SyncStatus.pending,
  int retryCount = 0,
}) {
  return TelemetryEvent(
    localId: localId,
    tenantId: tenantId,
    userId: userId,
    clientActionId: clientActionId,
    eventType: eventType,
    capturedAt: capturedAt ?? DateTime.utc(2026, 7, 24, 12),
    latitude: latitude,
    longitude: longitude,
    accuracyMeters: accuracyMeters,
    speedKmh: speedKmh,
    signalType: signalType,
    appVersion: appVersion,
    workOrderId: workOrderId,
    refusalReason: refusalReason,
    syncStatus: status,
    retryCount: retryCount,
    createdAt: DateTime.utc(2026, 7, 24, 12),
  );
}

TelemetryEvent _connectEvent({
  String localId = 'tele-local-1',
  String clientActionId = 'cai-1',
  String tenantId = _tenantId,
  SyncStatus status = SyncStatus.pending,
  int retryCount = 0,
}) {
  return _event(
    localId: localId,
    clientActionId: clientActionId,
    tenantId: tenantId,
    eventType: TelemetryEventType.appConnect,
    latitude: null,
    longitude: null,
    status: status,
    retryCount: retryCount,
  );
}

FieldLocationFix _fix({
  double latitude = -23.55052,
  double longitude = -46.633308,
  double? speedMetersPerSecond,
}) {
  return FieldLocationFix(
    latitude: latitude,
    longitude: longitude,
    accuracyMeters: 8,
    speedMetersPerSecond: speedMetersPerSecond,
    recordedAt: DateTime.utc(2026, 7, 24, 12),
  );
}

TelemetryCaptureService _captureService({
  required TelemetryLocalStore store,
  bool consentAccepted = true,
  bool hasPermission = true,
  FieldLocationFix? fix,
  double distanceFilterMeters = 25,
  Duration heartbeatInterval = const Duration(seconds: 60),
  TelemetryIdFactory? idFactory,
}) {
  var counter = 0;
  return TelemetryCaptureService(
    store: store,
    deviceLocationProvider: _FakeDeviceLocationProvider(fix),
    consentStore: InMemoryLocationConsentStore(accepted: consentAccepted),
    signalSource: const FixedTelemetrySignalSource(TelemetrySignalType.mobile),
    currentUserId: () => _userId,
    hasLocationSendPermission: () => hasPermission,
    idFactory: idFactory ?? (() => 'tele-${counter++}'),
    heartbeatInterval: heartbeatInterval,
    distanceFilterMeters: distanceFilterMeters,
  );
}

WorkOrderRepository _workOrderRepository({
  ServiceRefusalTelemetryHook? onServiceRefusalTelemetry,
}) {
  const session = BootstrapSession(
    activeTenant: TenantContext(
      tenantId: _tenantId,
      displayName: 'Tenant Tele',
    ),
    enabledModules: [],
    permissions: PermissionSet({'field_location:send', 'work_orders:read'}),
  );
  final workOrder = WorkOrder(
    localId: 'wo-local-ref',
    serverId: _realWorkOrderUuid,
    tenantId: _tenantId,
    code: 'OS-REF',
    title: 'Atendimento com recusa',
    customerName: 'Cliente Tele',
    serviceAddress: 'Rua Tele, 1',
    status: WorkOrderStatus.enRoute,
    priority: WorkOrderPriority.normal,
    syncStatus: SyncStatus.synced,
    createdAt: DateTime.utc(2026, 7, 24),
  );
  return WorkOrderRepository(
    session: session,
    syncQueue: PersistentSyncQueueRepository(InMemorySyncActionStore([])),
    actionFactory: SyncActionFactory(),
    localStore: InMemoryWorkOrderLocalStore([workOrder]),
    seedWorkOrders: [workOrder],
    onServiceRefusalTelemetry: onServiceRefusalTelemetry,
  );
}

Future<File> _legacyDatabaseFile(int version) async {
  final directory = await Directory.systemTemp.createTemp('telemetry-drift-');
  final file = File('${directory.path}/legacy.sqlite');
  addTearDown(() => directory.delete(recursive: true));

  final db = sqlite3.sqlite3.open(file.path);
  try {
    db.execute('PRAGMA user_version = $version');
  } finally {
    db.close();
  }
  return file;
}

// ── fakes ────────────────────────────────────────────────────────────────────────

class _FakeDeviceLocationProvider implements DeviceLocationProvider {
  const _FakeDeviceLocationProvider(this._fix);

  final FieldLocationFix? _fix;

  @override
  Future<DeviceLocationResult> currentLocation() async {
    final fix = _fix;
    if (fix == null) {
      return DeviceLocationResult.unavailable('GPS indisponivel no teste.');
    }
    return DeviceLocationResult.available(fix);
  }
}

/// GPS que segura a resposta até o teste liberar: deixa a captura "em voo"
/// de forma determinística, sem depender de relógio nem de carga da máquina.
class _GatedDeviceLocationProvider implements DeviceLocationProvider {
  _GatedDeviceLocationProvider(this._fix);

  final FieldLocationFix _fix;
  final Completer<void> entered = Completer<void>();
  final Completer<void> _gate = Completer<void>();

  void release() {
    if (!_gate.isCompleted) _gate.complete();
  }

  @override
  Future<DeviceLocationResult> currentLocation() async {
    if (!entered.isCompleted) entered.complete();
    await _gate.future;
    return DeviceLocationResult.available(_fix);
  }
}

class _SessionTelemetryStore extends InMemoryTelemetryLocalStore {
  _SessionTelemetryStore(super.seed, {this.afterRead, this.afterWrite});

  final Future<void> Function()? afterRead;
  final Future<void> Function()? afterWrite;
  final List<String> writes = [];

  @override
  Future<List<TelemetryEvent>> pendingForTenant(
    String tenantId, {
    required String userId,
    int limit = 50,
  }) async {
    final events = await super.pendingForTenant(
      tenantId,
      userId: userId,
      limit: limit,
    );
    await afterRead?.call();
    return events;
  }

  @override
  Future<void> remove(String localId, String tenantId, String userId) async {
    writes.add('remove:$localId');
    await super.remove(localId, tenantId, userId);
    await afterWrite?.call();
  }

  @override
  Future<void> markFailedIfPresent(TelemetryEvent event, String userId) async {
    writes.add('failed:${event.localId}');
    await super.markFailedIfPresent(event, userId);
    await afterWrite?.call();
  }
}

class _FakeTelemetryApi implements TelemetryApi {
  _FakeTelemetryApi({this.responder, this.error});

  final FutureOr<List<TelemetrySyncResult>> Function(List<TelemetryEvent>)?
  responder;
  final Object? error;
  final List<List<TelemetryEvent>> batches = [];

  @override
  Future<List<TelemetrySyncResult>> sendBatch(
    List<TelemetryEvent> events,
  ) async {
    batches.add(events);
    final currentError = error;
    if (currentError != null) throw currentError;
    return responder?.call(events) ??
        [
          for (final event in events)
            TelemetrySyncResult(
              clientActionId: event.clientActionId,
              status: 'accepted',
            ),
        ];
  }
}

class _TelemetryAdapter implements HttpClientAdapter {
  _TelemetryAdapter(this.respond);
  final (int, Map<String, Object?>) Function(List<Map<String, dynamic>>)
  respond;

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    final body =
        jsonDecode(await utf8.decoder.bind(requestStream!).join())
            as Map<String, dynamic>;
    final events = (body['events'] as List).cast<Map<String, dynamic>>();
    final (status, response) = respond(events);
    return ResponseBody.fromString(
      jsonEncode(response),
      status,
      headers: {
        Headers.contentTypeHeader: [Headers.jsonContentType],
      },
    );
  }

  @override
  void close({bool force = false}) {}
}
