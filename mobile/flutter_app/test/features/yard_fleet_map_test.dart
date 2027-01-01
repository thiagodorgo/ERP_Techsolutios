// O mapa da frota só existe quando o servidor libera posições.
import 'package:erp_techsolutions_mobile/features/authority/ui/authority_map_style.dart';
import 'package:erp_techsolutions_mobile/features/yard_operation/yard_fleet.dart';
import 'package:erp_techsolutions_mobile/features/yard_operation/yard_fleet_map.dart';
import 'package:erp_techsolutions_mobile/features/yard_operation/yard_fleet_map_native.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:maplibre_gl/maplibre_gl.dart';

import 'yard_inspection_server_fake.dart';

Future<List<YardFleetMapSpec>> _open(
  WidgetTester tester,
  YardServerFake server, {
  bool hasMap = true,
}) async {
  final specs = <YardFleetMapSpec>[];
  await openYardHome(
    tester,
    server,
    yardReadPermissions,
    overrides: [
      yardFleetMapBuilderProvider.overrideWithValue(
        hasMap
            ? (spec) {
                specs.add(spec);
                return const Placeholder();
              }
            : null,
      ),
    ],
  );
  await tapVisible(tester, find.text('Frota do pátio'));
  return specs;
}

void main() {
  testWidgets('sem posições liberadas, não há mapa nem coordenada', (
    tester,
  ) async {
    // O dublê devolve uma coordenada mesmo com a liberação negada.
    final specs = await _open(tester, YardServerFake());
    expect(specs, isEmpty);
    expect(find.byType(Placeholder), findsNothing);
    expect(find.textContaining('mapa'), findsNothing);
    await tapVisible(tester, find.byKey(const ValueKey('fleet-v-ABC1D23')));
    expect(find.text('Última posição'), findsNothing);
  });

  testWidgets('liberadas, o mapa traz só quem tem posição', (tester) async {
    final specs = await _open(
      tester,
      YardServerFake()..fleet = yardFleet(positions: true),
    );
    expect(specs.last.vehicles.map((v) => v.plate), ['ABC1D23']);
    await tapVisible(tester, find.byKey(const ValueKey('fleet-v-ABC1D23')));
    expect(find.text('Última posição'), findsOneWidget);
  });

  testWidgets('liberadas, mas ninguém com posição: sem mapa', (tester) async {
    final specs = await _open(
      tester,
      YardServerFake()
        ..fleet = yardFleet(
          positions: true,
          vehicles: [yardFleetVehicle('DEF4G56', 'available')],
        ),
    );
    expect(specs, isEmpty);
  });

  testWidgets('tocar no veículo do mapa mostra a linha dele aberta', (
    tester,
  ) async {
    final specs = await _open(
      tester,
      YardServerFake()..fleet = yardFleet(positions: true),
    );
    specs.last.onSelect(specs.last.vehicles.single);
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('fleet-v-DEF4G56')), findsNothing);
    expect(find.text('Última posição'), findsOneWidget);
  });

  testWidgets('mapa que não carrega deixa a lista', (tester) async {
    final specs = await _open(
      tester,
      YardServerFake()..fleet = yardFleet(positions: true),
    );
    specs.last.onFailed();
    await tester.pumpAndSettle();
    expect(find.text('Mapa indisponível'), findsOneWidget);
    expect(find.byKey(const ValueKey('fleet-v-ABC1D23')), findsOneWidget);
  });

  testWidgets('na página web fica só a lista', (tester) async {
    await _open(
      tester,
      YardServerFake()..fleet = yardFleet(positions: true),
      hasMap: false,
    );
    expect(find.byType(Placeholder), findsNothing);
    expect(find.byKey(const ValueKey('fleet-v-ABC1D23')), findsOneWidget);
  });

  testWidgets('o mapa do aparelho abre no veículo e avisa se não carregar', (
    tester,
  ) async {
    MapLibreMap? drawn;
    var failures = 0;
    final fleet = YardFleet.fromJson(yardFleet(positions: true));
    await tester.pumpWidget(
      MaterialApp(
        home: buildYardFleetMap(
          YardFleetMapSpec(
            vehicles: [fleet.vehicles.first],
            theme: AuthorityMapTheme.dark,
            colorOf: (_) => Colors.blue,
            onSelect: (_) {},
            onFailed: () => failures++,
          ),
          platformView: (map) {
            drawn = map;
            return const SizedBox();
          },
        ),
      ),
    );
    expect(drawn!.initialCameraPosition!.target, const LatLng(-23.5, -46.6));
    expect(drawn!.styleString, authorityMapStyle(AuthorityMapTheme.dark));
    await tester.pump(const Duration(seconds: 9));
    expect(failures, 0);
    await tester.pump(const Duration(seconds: 2));
    expect(failures, 1);
  });
}
