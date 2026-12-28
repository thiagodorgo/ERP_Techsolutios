// devapploc4 — falha passageira no envio nunca apaga o que está guardado:
// só a recusa do servidor para aquele item tira o item da fila.
import 'dart:io';

import 'package:drift/native.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_notifier.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/local_db/app_database.dart';
import 'package:erp_techsolutions_mobile/core/location/location_consent_providers.dart';
import 'package:erp_techsolutions_mobile/core/network/api_error.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/core/sync/auto_sync_coordinator.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_api.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_codec.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_event.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_local_store.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_providers.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_retry_gate.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_sync_service.dart';
import 'package:erp_techsolutions_mobile/features/auth/auth_models.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/misc.dart' show Override;
import 'package:flutter/widgets.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';

import '../capturas/captura_helper.dart' show loadRoboto;
import '../support/location_gate_test_support.dart';

class _Api implements TelemetryApi {
  final List<String> sent = [];
  int calls = 0;
  Object? error;
  List<TelemetrySyncResult> Function(List<TelemetryEvent>)? responder;

  @override
  Future<List<TelemetrySyncResult>> sendBatch(
    List<TelemetryEvent> events,
  ) async {
    calls++;
    final failure = error;
    if (failure != null) throw failure;
    final answer = responder;
    if (answer != null) return answer(events);
    sent.addAll(events.map((e) => e.clientActionId));
    return [
      for (final e in events)
        TelemetrySyncResult(
          clientActionId: e.clientActionId,
          status: 'accepted',
        ),
    ];
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _Auth extends GateFakeAuth {
  _Auth(super.world);

  /// Cada entrada é uma sessão nova (o login de verdade sobe a época).
  int session = 0;

  @override
  int get epoch => session;
}

class _Network extends NetworkStatusNotifier {
  @override
  NetworkStatus build() => NetworkStatus.online;

  void go(NetworkStatus value) => state = value;
}

class _AppWorld extends GateWorld {
  _AppWorld(this.telemetryFake) : super(accepted: true);

  final _Api telemetryFake;

  @override
  List<Override> get overrides => [
    ...super.overrides,
    telemetryApiProvider.overrideWithValue(telemetryFake),
  ];
}

TelemetryEvent _event(String id, {bool refusal = false}) => TelemetryEvent(
  localId: id,
  userId: gateUser,
  tenantId: gateTenant,
  clientActionId: id,
  eventType: refusal
      ? TelemetryEventType.serviceRefusal
      : TelemetryEventType.heartbeat,
  capturedAt: DateTime.utc(2026, 12, 25, 8),
  latitude: refusal ? null : -10,
  longitude: refusal ? null : -40,
  refusalReason: refusal ? 'customer_absent' : null,
  createdAt: DateTime.utc(2026, 12, 25, 8),
  syncStatus: SyncStatus.pending,
  retryCount: 0,
);

Future<void> _settle() async {
  for (var i = 0; i < 30; i++) {
    await Future<void>.delayed(Duration.zero);
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUpAll(loadRoboto);
  setUp(() => FlutterSecureStorage.setMockInitialValues({}));

  test('falhas passageiras, app reaberto e depois rede boa: envia tudo uma vez '
      'só', () async {
    final dir = await Directory.systemTemp.createTemp('devapploc4');
    addTearDown(() => dir.delete(recursive: true));
    final file = File('${dir.path}/fila.sqlite');
    var db = AppDatabase(NativeDatabase(file));
    var store = DriftTelemetryLocalStore(db);
    await store.enqueue(_event('posicao'));
    await store.enqueue(_event('recusa', refusal: true));
    final api = _Api();
    for (final failure in <Object>[
      const ApiNetworkError(),
      const ApiTimeoutError(),
      const ApiServerError(statusCode: 408),
      const ApiServerError(statusCode: 429),
      const ApiServerError(statusCode: 500),
      const ApiServerError(statusCode: 503),
      const ApiSessionExpiredError(),
      const ApiForbiddenError(),
      const ApiSessionChangedError(),
    ]) {
      api.error = failure;
      final service = TelemetrySyncService(
        userId: gateUser,
        store: store,
        api: api,
      );
      for (var i = 0; i < 6; i++) {
        await service.flushTenant(gateTenant);
      }
      expect(
        await store.eventsForTenant(gateTenant),
        hasLength(2),
        reason: '$failure',
      );
    }

    await db.close();
    db = AppDatabase(NativeDatabase(file));
    addTearDown(() => db.close());
    store = DriftTelemetryLocalStore(db);
    api.error = null;
    final service = TelemetrySyncService(
      userId: gateUser,
      store: store,
      api: api,
    );
    await service.flushTenant(gateTenant);
    await service.flushTenant(gateTenant);
    expect(api.sent, unorderedEquals(['posicao', 'recusa']));
    expect(await store.eventsForTenant(gateTenant), isEmpty);
  });

  test('resposta por item: só a recusa tira da fila; o erro de um não derruba '
      'os vizinhos', () async {
    final store = InMemoryTelemetryLocalStore();
    for (final id in ['aceito', 'recusado', 'erro', 'sem-resposta', 'vazio']) {
      await store.enqueue(_event(id));
    }
    final answer = const TelemetryCodec().decodeResponse({
      'results': [
        {'client_action_id': 'aceito', 'status': 'accepted'},
        {'client_action_id': 'recusado', 'status': 'rejected'},
        {'client_action_id': 'erro', 'status': 'error'},
        {'client_action_id': 'vazio'},
      ],
    });
    final api = _Api()..responder = (_) => answer;
    final service = TelemetrySyncService(
      userId: gateUser,
      store: store,
      api: api,
    );
    for (var i = 0; i < 8; i++) {
      await service.flushTenant(gateTenant);
    }
    expect(
      (await store.eventsForTenant(gateTenant)).map((e) => e.localId),
      unorderedEquals(['erro', 'sem-resposta', 'vazio']),
    );
  });

  group('passadas automáticas', () {
    late GateWorld world;
    late _Api api;
    late ProviderContainer container;
    var now = DateTime.utc(2026, 12, 25, 12);

    setUp(() async {
      world = GateWorld(accepted: true)..signIn();
      api = _Api()..error = const ApiNetworkError();
      now = DateTime.utc(2026, 12, 25, 12);
      await world.store.acceptManualCapture();
      container = ProviderContainer(
        overrides: [
          authStateProvider.overrideWith(() => _Auth(world)),
          bootstrapSessionProvider.overrideWith(
            (ref) => world.bootstrap.future,
          ),
          locationConsentStoreProvider.overrideWithValue(world.store),
          locationConsentSyncProvider.overrideWithValue(world.sync),
          telemetryLocalStoreProvider.overrideWithValue(world.telemetryStore),
          telemetryApiProvider.overrideWithValue(api),
          telemetryRetryGateProvider.overrideWithValue(
            TelemetryRetryGate(clock: () => now),
          ),
          syncQueueRepositoryProvider.overrideWithValue(world.queue),
          networkStatusProvider.overrideWith(_Network.new),
        ],
      );
      addTearDown(container.dispose);
      await container.read(authStateProvider.future);
      await container.read(bootstrapSessionProvider.future);
      container.read(autoSyncCoordinatorProvider.notifier).clock = () => now;
      await world.telemetryStore.enqueue(_event('posicao'));
      await world.telemetryStore.enqueue(_event('recusa', refusal: true));
    });

    AutoSyncCoordinator coordinator() =>
        container.read(autoSyncCoordinatorProvider.notifier);
    Future<int> buffered() async =>
        (await world.telemetryStore.eventsForTenant(gateTenant)).length;
    _Network network() =>
        container.read(networkStatusProvider.notifier) as _Network;

    Future<void> minutes(int count) async {
      for (var i = 0; i < count; i++) {
        await coordinator().syncIfPending();
        await coordinator().sendPositions();
        await _settle();
        now = now.add(const Duration(minutes: 1));
      }
    }

    test(
      '30 minutos falhando: nada some e a espera cresce até 5 min',
      () async {
        await minutes(31);
        expect(await buffered(), 2);
        expect(api.calls, 7); // minutos 0, 2, 6, 11, 16, 21 e 26
        await minutes(120);
        expect(await buffered(), 2);
        expect(api.calls, 31); // teto da espera: de 5 em 5, de 31 a 146
      },
    );

    test('a rede voltando respeita a espera; passada a espera, envia uma vez '
        'só', () async {
      await minutes(1);
      expect(api.calls, 1);
      for (var i = 0; i < 5; i++) {
        network().go(NetworkStatus.offline);
        network().go(NetworkStatus.online);
        await _settle();
      }
      expect(api.calls, 1);
      expect(await buffered(), 2);

      now = now.add(const Duration(minutes: 30));
      api.error = null;
      network().go(NetworkStatus.offline);
      network().go(NetworkStatus.online);
      await _settle();
      await minutes(2);
      expect(api.sent, unorderedEquals(['posicao', 'recusa']));
      expect(await buffered(), 0);
    });

    test('item retido por 400 genérico: o vizinho sai e há espera entre as '
        'tentativas', () async {
      api.error = null;
      api.responder = (events) {
        if (events.any((e) => e.clientActionId == 'posicao')) {
          throw const TelemetryUnidentifiedRefusal(isolateBatch: true);
        }
        return [
          for (final e in events)
            TelemetrySyncResult(
              clientActionId: e.clientActionId,
              status: 'accepted',
            ),
        ];
      };
      await minutes(1);
      expect(api.calls, 3); // o lote e um pedido por item
      expect(await buffered(), 1); // o vizinho saiu
      now = now.subtract(const Duration(seconds: 1));
      await coordinator().syncIfPending();
      await coordinator().sendPositions();
      expect(api.calls, 3); // ainda dentro do primeiro minuto
      now = now.add(const Duration(seconds: 1));
      await minutes(1);
      expect(api.calls, 4); // só o item retido, uma vez
      expect(await buffered(), 1);
      await minutes(1);
      expect(api.calls, 4); // a segunda espera é de dois minutos
      await minutes(1);
      expect(api.calls, 5);
      expect(await buffered(), 1);
    });

    test('entrar de novo depois da sessão vencida envia sem esperar', () async {
      api.error = const ApiSessionExpiredError();
      await minutes(1);
      expect(await buffered(), 2);
      api.error = null;
      final auth = container.read(authStateProvider.notifier) as _Auth;
      auth.setAuthState(gateAuthState(AuthStatus.expired));
      await _settle();
      auth.session++;
      auth.setAuthState(gateAuthState());
      await _settle();
      expect(api.sent, unorderedEquals(['posicao', 'recusa']));
      expect(await buffered(), 0);
    });
  });

  testWidgets('cinco voltas ao app falhando: nada some nem repete envio', (
    tester,
  ) async {
    final api = _Api()..error = const ApiNetworkError();
    final world = _AppWorld(api)..signIn();
    await world.store.acceptManualCapture();
    await world.telemetryStore.enqueue(_event('posicao'));
    await world.telemetryStore.enqueue(_event('recusa', refusal: true));
    await pumpGateApp(tester, world);
    for (var i = 0; i < 5; i++) {
      gateLifecycle(tester, AppLifecycleState.paused);
      await gateResume(tester);
    }
    expect((await world.telemetryStore.eventsForTenant(gateTenant)).length, 2);
    expect(api.calls, 1);
  });
}
