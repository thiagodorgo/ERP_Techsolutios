// B-MAPA-AWS-08 (F8): o aviso de privacidade do guincheiro — a tela de aceite
// de localização declara, na linha "Mapa, trajeto e quilometragem", que a
// posição (só latitude e longitude) é enviada à Amazon Web Services e aos
// fornecedores de dados de mapa dela, e pode ser processada fora do Brasil
// (A-M1; P-MAPA-2=A, novo aceite v2). Sem termo técnico no texto visível.

import 'package:erp_techsolutions_mobile/core/location/gps_service.dart';
import 'package:erp_techsolutions_mobile/core/location/location_consent_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/features/location/ui/location_consent_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/misc.dart' show Override;
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

Widget _wrap(
  LocationConsentStore store, {
  bool gps = true,
  List<Override> extra = const [],
}) {
  final router = GoRouter(
    initialLocation: '/location',
    routes: [
      GoRoute(
        path: '/location',
        builder: (_, _) => const LocationConsentScreen(),
      ),
    ],
  );
  return ProviderScope(
    overrides: [
      locationConsentStoreProvider.overrideWithValue(store),
      gpsAvailableProvider.overrideWith((_) async => gps),
      ...extra,
    ],
    child: MaterialApp.router(routerConfig: router),
  );
}

void main() {
  group('B-MAPA-AWS-08 aviso de operadores', () {
    testWidgets('T-M01 o texto de operadores aparece na tela de aceite', (
      t,
    ) async {
      await t.pumpWidget(_wrap(InMemoryLocationConsentStore()));
      await t.pumpAndSettle();

      // A linha "Mapa, trajeto e quilometragem" abre o detalhe logo abaixo.
      await t.ensureVisible(find.byKey(const Key('consent-row-uso')));
      await t.tap(find.byKey(const Key('consent-row-uso')));
      await t.pumpAndSettle();

      expect(
        find.textContaining('é enviada à Amazon Web Services'),
        findsOneWidget,
        reason: 'A-M1: a tela de aceite nomeia a Amazon Web Services',
      );
      expect(
        find.textContaining('fornecedores de dados de mapa'),
        findsOneWidget,
        reason: 'A-M1: e os fornecedores de dados de mapa dela',
      );
      expect(
        find.textContaining('processada fora do Brasil'),
        findsOneWidget,
        reason: 'A-M1: avisa do possível processamento fora do Brasil',
      );
    });
  });
}
