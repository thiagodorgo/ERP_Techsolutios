import 'dart:async';

import 'package:erp_techsolutions_mobile/features/navigation/domain/nav_contract.dart';
import 'package:erp_techsolutions_mobile/features/navigation/ui/nav_map.dart';
import 'package:erp_techsolutions_mobile/features/navigation/ui/nav_map_native.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'nav_test_doubles.dart';

void main() {
  test(
    'T-34 seta acompanha o rumo do mapa sem depender de fonte do fornecedor',
    () {
      final properties = navPositionLayerProperties();
      expect(properties.iconRotationAlignment, 'map');
      expect(properties.iconRotate, ['get', 'heading']);
      expect(properties.iconAllowOverlap, isTrue);
      expect(properties.iconIgnorePlacement, isTrue);
      expect(properties.textField, isNull);
    },
  );
  testWidgets('T-27 mapa só nasce depois de desligar cache em disco', (
    tester,
  ) async {
    final privacy = Completer<void>();
    final limits = <int>[];
    var draws = 0;
    await tester.pumpWidget(
      MaterialApp(
        home: buildNavMap(
          NavMapSpec(
            style: 'https://maps.example/style',
            route: route,
            position: const NavPoint(-23, -46),
            heading: 90,
            recenter: 0,
            onFailed: () {},
          ),
          cacheLimit: (value) {
            limits.add(value);
            return privacy.future;
          },
          platformView: (map) {
            draws++;
            expect(map.styleString, 'https://maps.example/style');
            expect(map.initialCameraPosition!.bearing, 90);
            return const SizedBox(key: Key('native-double'));
          },
        ),
      ),
    );
    expect(limits, [0]);
    expect(draws, 0);
    privacy.complete();
    await tester.pump();
    expect(find.byKey(const Key('native-double')), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets(
    'T-28 falha ao desligar cache não cria mapa nem expõe erro técnico',
    (tester) async {
      var failed = false;
      var draws = 0;
      await tester.pumpWidget(
        MaterialApp(
          home: buildNavMap(
            NavMapSpec(
              style: 'https://maps.example/style',
              route: route,
              position: const NavPoint(-23, -46),
              heading: 0,
              recenter: 0,
              onFailed: () => failed = true,
            ),
            cacheLimit: (_) async => throw StateError('private-error'),
            platformView: (_) {
              draws++;
              return const SizedBox();
            },
          ),
        ),
      );
      await tester.pump();
      expect(failed, isTrue);
      expect(draws, 0);
      expect(find.text('Mapa indisponível. Use Abrir no GPS.'), findsOneWidget);
      expect(find.textContaining('private-error'), findsNothing);
      await tester.pumpWidget(const SizedBox());
    },
  );
}
