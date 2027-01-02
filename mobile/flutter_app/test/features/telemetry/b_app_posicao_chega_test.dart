// Com a tela apagada o relógio do app pode dormir. Aqui ele fica PARADO (o
// teste nunca avança os timers): só a hora do aparelho anda e as posições
// chegam. Os pontos têm de ser guardados e enviados assim mesmo.
import 'dart:async';

import 'package:erp_techsolutions_mobile/core/location/geolocator_device_location_provider.dart';
import 'package:erp_techsolutions_mobile/core/sync/auto_sync_coordinator.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_api.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_codec.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_event.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_providers.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_signal_source.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/misc.dart' show Override;
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:geolocator/geolocator.dart' as geo;

import '../../capturas/captura_helper.dart' show loadRoboto;
import '../../support/location_gate_test_support.dart';

class _Port extends FakeGatePort implements LocationUpdatesGeolocatorPort {
  StreamController<geo.Position>? updates;

  @override
  Stream<geo.Position> positionUpdates(geo.LocationSettings settings) =>
      (updates = StreamController<geo.Position>(sync: true)).stream;
}

class _Api implements TelemetryApi {
  final List<DateTime> sent = [];
  int calls = 0;
  bool fails = false;

  @override
  Future<List<TelemetrySyncResult>> sendBatch(
    List<TelemetryEvent> events,
  ) async {
    calls++;
    if (fails) throw StateError('fora do ar');
    sent.addAll([
      for (final e in events)
        if (e.latitude != null) e.capturedAt,
    ]);
    return [
      for (final e in events)
        TelemetrySyncResult(
          clientActionId: e.clientActionId,
          status: 'accepted',
        ),
    ];
  }
}

class _World extends GateWorld {
  _World() : super(accepted: true);

  final device = _Port();
  final telemetryApi = _Api();
  final opened = DateTime.utc(2027, 1, 2, 17, 25);
  late DateTime now = opened;

  late final provider = GeolocatorDeviceLocationProvider(
    port: device,
    consentStore: store,
    clock: () => now,
  );

  @override
  List<Override> get overrides => [
    for (final override in super.overrides)
      if (override.origin != telemetryCaptureServiceProvider) override,
    deviceLocationProvider.overrideWithValue(provider),
    telemetrySignalSourceProvider.overrideWithValue(
      const FixedTelemetrySignalSource(null),
    ),
    telemetryClockProvider.overrideWithValue(() => now),
    telemetryApiProvider.overrideWithValue(telemetryApi),
  ];

  /// A posição chega [after] depois da abertura; [step] desloca ~110 m cada.
  Future<void> arrive(WidgetTester tester, Duration after, int step) async {
    now = opened.add(after);
    device.updates!.add(
      geo.Position(
        latitude: -23 + step * 0.001,
        longitude: -46.6,
        timestamp: now,
        accuracy: 5,
        altitude: 0,
        altitudeAccuracy: 0,
        heading: 0,
        headingAccuracy: 0,
        speed: 0,
        speedAccuracy: 0,
      ),
    );
    await settle(tester);
  }

  /// Só microtarefas: nenhum timer do app vence.
  Future<void> settle(WidgetTester tester) async {
    for (var i = 0; i < 20; i++) {
      await tester.pump();
    }
  }

  Future<int> get stored async => (await telemetryStore.eventsForTenant(
    gateTenant,
  )).where((e) => e.latitude != null).length;
}

Future<_World> _screenOff(WidgetTester tester) async {
  final world = _World()..signIn();
  final container = await pumpGateApp(tester, world);
  container.read(autoSyncCoordinatorProvider.notifier).clock = () => world.now;
  expect(world.device.updates, isNotNull, reason: 'o fluxo contínuo abriu');
  gateLifecycle(tester, AppLifecycleState.paused);
  await world.settle(tester);
  return world;
}

void main() {
  setUpAll(loadRoboto);
  setUp(() => FlutterSecureStorage.setMockInitialValues({}));

  testWidgets('relógio parado: cada posição que chega é guardada e enviada', (
    tester,
  ) async {
    final world = await _screenOff(tester);
    for (var minute = 1; minute <= 4; minute++) {
      await world.arrive(tester, Duration(minutes: minute), minute);
    }
    expect(world.telemetryApi.sent, [
      for (var minute = 1; minute <= 4; minute++)
        world.opened.add(Duration(minutes: minute)),
    ]);
    expect(await world.stored, 0);
  });

  testWidgets('no máximo um ponto por minuto, e só se andou mais de 25 m', (
    tester,
  ) async {
    final world = await _screenOff(tester);
    // Navegando o aparelho entrega um ponto por segundo.
    for (var second = 60; second <= 240; second += 5) {
      await world.arrive(tester, Duration(seconds: second), second);
    }
    expect(world.telemetryApi.sent.length, 4);
    // Andou e parou: só a primeira parada conta.
    await world.arrive(tester, const Duration(minutes: 6), 300);
    expect(world.telemetryApi.sent.length, 5);
    await world.arrive(tester, const Duration(minutes: 7), 300);
    await world.arrive(tester, const Duration(minutes: 8), 300);
    expect(world.telemetryApi.sent.length, 5);
  });

  testWidgets('chegada um pouco adiantada não perde o minuto nem acelera', (
    tester,
  ) async {
    final world = await _screenOff(tester);
    for (var i = 1; i <= 20; i++) {
      await world.arrive(tester, Duration(seconds: 59 * i), i);
    }
    // 20 chegadas em 19 min 40 s: nunca mais que um ponto por minuto.
    expect(world.telemetryApi.sent.length, inInclusiveRange(18, 20));
  });

  testWidgets('envio falhando: espera o prazo de hoje e sai sem novo ponto', (
    tester,
  ) async {
    final world = await _screenOff(tester);
    world.telemetryApi.fails = true;
    await world.arrive(tester, const Duration(minutes: 1), 1);
    final tried = world.telemetryApi.calls;
    await world.arrive(tester, const Duration(minutes: 2), 2);
    expect(world.telemetryApi.calls, tried, reason: 'a espera é de 2 minutos');

    world.telemetryApi.fails = false;
    // Parado: nenhum ponto novo, mas a chegada leva o que ficou guardado.
    await world.arrive(tester, const Duration(minutes: 4), 2);
    expect(world.telemetryApi.sent, hasLength(2));
    expect(await world.stored, 0);
  });

  testWidgets('sem aceite nada é guardado nem enviado', (tester) async {
    final world = await _screenOff(tester);
    await world.store.clearManualCapture();
    await world.arrive(tester, const Duration(minutes: 1), 1);
    await world.arrive(tester, const Duration(minutes: 2), 2);
    expect(world.telemetryApi.sent, isEmpty);
    expect(await world.stored, 0);
  });
}
