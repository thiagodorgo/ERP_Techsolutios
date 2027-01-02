// Tela apagada não é desconexão: o acesso só termina quando o rastreamento
// termina. E quem não pode enviar localização não pede ao servidor o que ele
// vai recusar.
import 'package:erp_techsolutions_mobile/core/sync/auto_sync_coordinator.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_api.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_codec.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_event.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_providers.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/misc.dart' show Override;
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:geolocator/geolocator.dart' as geo;

import '../../capturas/captura_helper.dart' show loadRoboto;
import '../../support/location_gate_test_support.dart';

class _Api implements TelemetryApi {
  int calls = 0;

  @override
  Future<List<TelemetrySyncResult>> sendBatch(
    List<TelemetryEvent> events,
  ) async {
    calls++;
    return [
      for (final event in events)
        TelemetrySyncResult(
          clientActionId: event.clientActionId,
          status: 'accepted',
        ),
    ];
  }
}

class _World extends GateWorld {
  _World({super.send}) : super(accepted: true);

  final telemetryApi = _Api();

  @override
  List<Override> get overrides => [
    ...super.overrides,
    telemetryApiProvider.overrideWithValue(telemetryApi),
  ];
}

void _screenOff(WidgetTester tester) {
  gateLifecycle(tester, AppLifecycleState.inactive);
  gateLifecycle(tester, AppLifecycleState.hidden);
  gateLifecycle(tester, AppLifecycleState.paused);
}

void main() {
  setUpAll(loadRoboto);
  setUp(() => FlutterSecureStorage.setMockInitialValues({}));

  testWidgets('tela apagada com a localização seguindo não desconecta', (
    tester,
  ) async {
    final world = _World()..signIn();
    await pumpGateApp(tester, world);
    expect(world.telemetry.isCapturing, isTrue);

    _screenOff(tester);
    await settleGate(tester);
    expect(world.telemetry.isCapturing, isTrue);
    expect(world.telemetry.disconnects, 0);

    await gateResume(tester);
    expect(world.telemetry.starts, 1);
    expect(world.telemetry.disconnects, 0);
  });

  testWidgets('fechar o app desconecta', (tester) async {
    final world = _World()..signIn();
    await pumpGateApp(tester, world);
    _screenOff(tester);
    gateLifecycle(tester, AppLifecycleState.detached);
    expect(world.telemetry.disconnects, 1);
    expect(world.telemetry.isCapturing, isFalse);
  });

  testWidgets('desligar a localização com a tela apagada desconecta', (
    tester,
  ) async {
    final world = _World()..signIn();
    await pumpGateApp(tester, world);
    _screenOff(tester);
    final before = world.telemetry.disconnects;

    world.port.serviceEnabled = false;
    world.port.serviceStatuses.add(geo.ServiceStatus.disabled);
    await settleGate(tester);
    expect(world.telemetry.isCapturing, isFalse);
    expect(world.telemetry.disconnects, before + 1);
  });

  testWidgets('perder a permissão desconecta', (tester) async {
    final world = _World()..signIn();
    await pumpGateApp(tester, world);
    _screenOff(tester);
    final before = world.telemetry.disconnects;

    world.port.permission = geo.LocationPermission.deniedForever;
    await gateResume(tester);
    expect(world.telemetry.isCapturing, isFalse);
    expect(world.telemetry.disconnects, before + 1);
  });

  testWidgets('quem não envia localização desconecta ao minimizar', (
    tester,
  ) async {
    final world = _World(send: false)..signIn();
    await pumpGateApp(tester, world);
    _screenOff(tester);
    expect(world.telemetry.disconnects, 1);
  });

  for (final send in [true, false]) {
    testWidgets(
      send
          ? 'com a permissão de enviar, o acesso guardado sai'
          : 'sem a permissão de enviar, nada vai ao servidor e nada some',
      (tester) async {
        final world = _World(send: send)..signIn();
        await world.telemetryStore.enqueue(
          TelemetryEvent(
            localId: 'acesso',
            tenantId: gateTenant,
            userId: gateUser,
            clientActionId: 'acesso',
            eventType: TelemetryEventType.appConnect,
            capturedAt: DateTime.utc(2027, 1, 2, 17),
            syncStatus: SyncStatus.pending,
            retryCount: 0,
            createdAt: DateTime.utc(2027, 1, 2, 17),
          ),
        );
        final container = await pumpGateApp(tester, world);
        await tester.pump(const Duration(minutes: 1));
        await container
            .read(autoSyncCoordinatorProvider.notifier)
            .triggerManual();
        await settleGate(tester);

        final left = await world.telemetryStore.eventsForTenant(gateTenant);
        expect(world.telemetryApi.calls, send ? 1 : 0);
        expect(left, hasLength(send ? 0 : 1));
      },
    );
  }
}
