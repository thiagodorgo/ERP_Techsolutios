// devapploc3 — a posição sai sozinha: logo depois de guardada; sem rede fica e
// sai uma vez só; e outra pessoa no mesmo aparelho não herda posição.
import 'package:erp_techsolutions_mobile/core/auth/auth_notifier.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/location/device_location_provider.dart';
import 'package:erp_techsolutions_mobile/core/location/field_location_models.dart';
import 'package:erp_techsolutions_mobile/core/location/location_buffer_owner_store.dart';
import 'package:erp_techsolutions_mobile/core/location/location_consent_providers.dart';
import 'package:erp_techsolutions_mobile/core/location/location_consent_sync.dart';
import 'package:erp_techsolutions_mobile/core/network/api_error.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/auto_sync_coordinator.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_api.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_codec.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_event.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_providers.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../support/location_gate_test_support.dart';

class _Api implements TelemetryApi {
  final List<String> sent = [];
  int calls = 0;
  Object? error;

  @override
  Future<List<TelemetrySyncResult>> sendBatch(
    List<TelemetryEvent> events,
  ) async {
    calls++;
    final failure = error;
    if (failure != null) throw failure;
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

class _Network extends NetworkStatusNotifier {
  @override
  NetworkStatus build() => NetworkStatus.online;

  void go(NetworkStatus value) => state = value;
}

class _Place implements DeviceLocationProvider {
  double latitude = -23;

  @override
  Future<DeviceLocationResult> currentLocation() async =>
      DeviceLocationResult.available(
        FieldLocationFix(
          latitude: latitude,
          longitude: -46,
          recordedAt: DateTime.utc(2026, 12, 25, 12),
        ),
      );
}

class _Marks implements LocationBufferOwnerStore {
  final Map<String, String> values = {};

  @override
  Future<String?> readBufferOwner(String tenantId) async => values[tenantId];

  @override
  Future<void> writeBufferOwner(String tenantId, String userId) async =>
      values[tenantId] = userId;
}

Future<void> _settle() async {
  for (var i = 0; i < 20; i++) {
    await Future<void>.delayed(Duration.zero);
  }
}

void main() {
  late GateWorld world;
  late _Api api;
  late _Place place;
  late _Marks marks;
  late ProviderContainer container;

  setUp(() async {
    world = GateWorld(accepted: true)..signIn();
    api = _Api();
    place = _Place();
    marks = _Marks();
    final sync = LocationConsentSync(
      store: world.store,
      currentOwner: gateOwnerResolver,
      api: () => world.api,
      fieldLocationStore: () => world.fieldStore,
      telemetryStore: () => world.telemetryStore,
      bufferOwner: marks,
    );
    await world.store.acceptManualCapture();
    container = ProviderContainer(
      overrides: [
        authStateProvider.overrideWith(() => GateFakeAuth(world)),
        bootstrapSessionProvider.overrideWith((ref) => world.bootstrap.future),
        locationConsentStoreProvider.overrideWithValue(world.store),
        locationConsentSyncProvider.overrideWithValue(sync),
        telemetryLocalStoreProvider.overrideWithValue(world.telemetryStore),
        telemetryApiProvider.overrideWithValue(api),
        deviceLocationProvider.overrideWithValue(place),
        syncQueueRepositoryProvider.overrideWithValue(world.queue),
        networkStatusProvider.overrideWith(_Network.new),
      ],
    );
    addTearDown(container.dispose);
    await container.read(authStateProvider.future);
    await container.read(bootstrapSessionProvider.future);
    container.read(autoSyncCoordinatorProvider);
  });

  Future<void> capture() async {
    await container
        .read(telemetryCaptureServiceProvider)
        .captureHeartbeat(tenantId: gateTenant);
    await _settle();
  }

  Future<int> buffered() async =>
      (await world.telemetryStore.eventsForTenant(gateTenant)).length;

  _Network network() =>
      container.read(networkStatusProvider.notifier) as _Network;

  test('a posição guardada sai logo, sem toque', () async {
    await capture();
    expect(api.sent, hasLength(1));
    expect(await buffered(), 0);
  });

  test('sem rede guarda; quando volta sai uma vez só', () async {
    network().go(NetworkStatus.offline);
    await capture();
    place.latitude = -23.01;
    await capture();
    expect(api.calls, 0);
    expect(await buffered(), 2);

    network().go(NetworkStatus.online);
    await _settle();
    expect(api.sent, hasLength(2));
    expect(api.sent.toSet(), hasLength(2));
    expect(await buffered(), 0);

    await container.read(autoSyncCoordinatorProvider.notifier).syncIfPending();
    await _settle();
    expect(api.sent, hasLength(2));
  });

  test('falha no envio não vira laço: espera cada vez mais', () async {
    var now = DateTime.utc(2026, 12, 25, 12);
    final coordinator = container.read(autoSyncCoordinatorProvider.notifier)
      ..clock = () => now;
    api.error = const ApiNetworkError();
    await capture();
    expect(api.calls, 1);
    for (var i = 0; i < 5; i++) {
      await coordinator.sendPositions();
      await coordinator.syncIfPending();
    }
    expect(api.calls, 1);
    expect(await buffered(), 1);

    now = now.add(const Duration(minutes: 3));
    api.error = null;
    await coordinator.sendPositions();
    await _settle();
    expect(api.sent, hasLength(1));
    expect(await buffered(), 0);
  });

  test(
    'o que outra pessoa deixou no aparelho não sai na sessão desta',
    () async {
      marks.values[gateTenant] = 'outra-pessoa';
      network().go(NetworkStatus.offline);
      await world.telemetryStore.enqueue(
        TelemetryEvent(
          localId: 'de-outra',
          userId: 'outra-pessoa',
          tenantId: gateTenant,
          clientActionId: 'de-outra',
          eventType: TelemetryEventType.heartbeat,
          capturedAt: DateTime.utc(2026, 12, 25, 8),
          latitude: -10,
          longitude: -40,
          createdAt: DateTime.utc(2026, 12, 25, 8),
          syncStatus: SyncStatus.pending,
          retryCount: 0,
        ),
      );
      network().go(NetworkStatus.online);
      await _settle();
      expect(api.sent, isNot(contains('de-outra')));
      expect(await buffered(), 1);
      expect(marks.values[gateTenant], gateUser);
    },
  );
}
