// devfilapos — um item ruim não prende a fila: lote recusado com 400/422 é
// reenviado item a item; só a recusa do próprio item o tira.
import 'package:dio/dio.dart';
import 'package:drift/native.dart';
import 'package:erp_techsolutions_mobile/core/local_db/app_database.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_api.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_event.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_local_store.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_sync_service.dart';
import 'package:flutter_test/flutter_test.dart';

const _tenant = 'org';

/// Servidor falso pela porta HTTP real do app: [answer] decide, pelos ids do
/// pedido, o erro (status, motivo) ou `null` para aceitar. Status 0 = sem rede.
class _Server implements HttpClientAdapter {
  _Server(this.answer);

  final (int, String)? Function(List<String> ids) answer;
  final List<List<String>> requests = [];

  @override
  Future<ResponseBody> fetch(options, requestStream, cancelFuture) async {
    final events = (options.data as Map)['events'] as List;
    final ids = [
      for (final e in events) (e as Map)['client_action_id'] as String,
    ];
    requests.add(ids);
    final error = answer(ids);
    if (error != null && error.$1 == 0) {
      throw DioException.connectionError(requestOptions: options, reason: 'x');
    }
    final code = switch (error?.$1) {
      400 => 'BAD_REQUEST',
      422 => 'TELEMETRY_VALIDATION',
      _ => 'OTHER',
    };
    final body = error == null
        ? '{"data":{"results":[${ids.map((id) => '{"client_action_id":"$id","status":"accepted"}').join(',')}]}}'
        : '{"error":{"code":"$code","reason":"${error.$2}"}}';
    return ResponseBody.fromString(
      body,
      error?.$1 ?? 200,
      headers: {
        Headers.contentTypeHeader: ['application/json'],
      },
    );
  }

  @override
  void close({bool force = false}) {}
}

TelemetryEvent _event(String id, int second) => TelemetryEvent(
  localId: id,
  userId: 'operator',
  tenantId: _tenant,
  clientActionId: id,
  eventType: TelemetryEventType.heartbeat,
  capturedAt: DateTime.utc(2026, 12, 25, 8, 0, second),
  createdAt: DateTime.utc(2026, 12, 25, 8, 0, second),
  syncStatus: SyncStatus.pending,
  retryCount: 0,
);

Future<(InMemoryTelemetryLocalStore, TelemetryFlushSummary)> _flush(
  _Server server,
) async {
  final store = InMemoryTelemetryLocalStore();
  for (final (i, id) in ['a', 'ruim', 'c'].indexed) {
    await store.enqueue(
      TelemetryEvent(
        localId: id,
        userId: 'operator',
        tenantId: _tenant,
        clientActionId: id,
        eventType: TelemetryEventType.heartbeat,
        capturedAt: DateTime.utc(2026, 12, 25, 8, i),
        createdAt: DateTime.utc(2026, 12, 25, 8, i),
        syncStatus: SyncStatus.pending,
        retryCount: 0,
      ),
    );
  }
  final dio = Dio(BaseOptions(baseUrl: 'http://teste.invalid'))
    ..httpClientAdapter = server;
  final summary = await TelemetrySyncService(
    userId: 'operator',
    store: store,
    api: DioTelemetryApi(dio),
  ).flushTenant(_tenant);
  return (store, summary);
}

Future<List<String>> _kept(InMemoryTelemetryLocalStore store) async =>
    [for (final e in await store.eventsForTenant(_tenant)) e.localId]..sort();

void main() {
  for (final status in [422, 400]) {
    test('$status: o item ruim sai e os outros são enviados', () async {
      final server = _Server((ids) {
        if (!ids.contains('ruim')) return null;
        if (status == 400 && ids.length > 1) return (400, 'invalid_request');
        return (422, 'invalid_coordinate');
      });
      final (store, summary) = await _flush(server);
      expect(await _kept(store), isEmpty);
      expect(summary.accepted, 2);
      expect(summary.rejected, 1);
      expect(server.requests.map((r) => r.join('+')), [
        'a+ruim+c',
        'a',
        'ruim',
        'c',
      ]);
    });
  }

  test(
    '400 genérico do servidor: o item fica e os outros são enviados',
    () async {
      final (store, summary) = await _flush(
        _Server(
          (ids) => ids.contains('ruim') ? (400, 'invalid_request') : null,
        ),
      );
      expect(await _kept(store), ['ruim']);
      expect(summary.accepted, 2);
      expect(summary.failed, 1);
    },
  );

  for (final (status, reason) in [
    (401, 'x'),
    (403, 'x'),
    (404, 'x'),
    (408, 'x'),
    (409, 'x'),
    (429, 'x'),
    (500, 'x'),
    (503, 'x'),
    (0, 'sem rede'),
    (422, 'operator_profile_required'),
  ]) {
    test('$status $reason: nada é apagado nem reenviado item a item', () async {
      final server = _Server((_) => (status, reason));
      final (store, summary) = await _flush(server);
      expect(await _kept(store), ['a', 'c', 'ruim']);
      expect(summary.failed, 3);
      expect(server.requests, hasLength(1));
    });
  }

  test('a rede cai no meio do reenvio: o que falta fica guardado', () async {
    var calls = 0;
    final server = _Server(
      (_) => switch (++calls) {
        1 => (422, 'invalid_coordinate'),
        2 => null,
        _ => (503, 'x'),
      },
    );
    final (store, summary) = await _flush(server);
    expect(await _kept(store), ['c', 'ruim']);
    expect(summary.accepted, 1);
    expect(summary.failed, 2);
    expect(server.requests, hasLength(3));
  });

  for (final drift in [false, true]) {
    test('50 retidos e 1 novo: o novo sobe na mesma passada '
        '(${drift ? 'banco local' : 'memória'})', () async {
      final TelemetryLocalStore store;
      if (drift) {
        final db = AppDatabase(NativeDatabase.memory());
        addTearDown(db.close);
        store = DriftTelemetryLocalStore(db);
      } else {
        store = InMemoryTelemetryLocalStore();
      }
      for (var i = 0; i < 50; i++) {
        await store.enqueue(_event('ruim-$i', i));
      }
      final server = _Server(
        (ids) => ids.any((id) => id.startsWith('ruim'))
            ? (400, 'invalid_request')
            : null,
      );
      final service = TelemetrySyncService(
        userId: 'operator',
        store: store,
        api: DioTelemetryApi(
          Dio(BaseOptions(baseUrl: 'http://teste.invalid'))
            ..httpClientAdapter = server,
        ),
      );
      await service.flushTenant(_tenant);
      await store.enqueue(_event('novo', 59));
      final summary = await service.flushTenant(_tenant);
      expect(summary.accepted, 1);
      final left = await store.eventsForTenant(_tenant);
      expect(left, hasLength(50));
      expect(left.map((e) => e.localId), isNot(contains('novo')));
    });
  }
}
