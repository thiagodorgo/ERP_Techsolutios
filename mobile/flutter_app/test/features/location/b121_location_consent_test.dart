import 'package:erp_techsolutions_mobile/core/appearance/app_appearance.dart';
import 'package:erp_techsolutions_mobile/core/appearance/app_appearance_providers.dart';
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
  group('B-121 LocationConsentScreen', () {
    testWidgets('1. estado pendente encaminha o aceite para o portão', (
      t,
    ) async {
      await t.pumpWidget(_wrap(InMemoryLocationConsentStore()));
      await t.pumpAndSettle();

      expect(find.text('Consentimento pendente'), findsOneWidget);
      expect(find.byKey(const Key('consent-gate-note')), findsOneWidget);
      expect(find.byKey(const Key('consent-accept')), findsNothing);
      expect(find.byKey(const Key('consent-decline')), findsNothing);
      expect(find.byKey(const Key('consent-revoke')), findsNothing);
    });

    testWidgets('2. exibe texto LGPD de captura manual (sem background)', (
      t,
    ) async {
      await t.pumpWidget(_wrap(InMemoryLocationConsentStore()));
      await t.pumpAndSettle();

      await t.ensureVisible(find.byKey(const Key('consent-row-fechado')));
      await t.tap(find.byKey(const Key('consent-row-fechado')));
      await t.pumpAndSettle();
      expect(
        find.textContaining('nada é capturado com o app fechado ou minimizado'),
        findsOneWidget,
      );
    });

    testWidgets('3. tela de privacidade não cria aceite', (t) async {
      final store = InMemoryLocationConsentStore();
      await t.pumpWidget(_wrap(store));
      await t.pumpAndSettle();

      expect(find.byKey(const Key('consent-accept')), findsNothing);
      expect(find.byKey(const Key('consent-decline')), findsNothing);
      expect(await store.hasAcceptedManualCapture(), isFalse);
    });

    testWidgets('4. estado concedido permite revogar', (t) async {
      final store = InMemoryLocationConsentStore(accepted: true);
      final aparenciaA = [
        screenAppearanceProvider(
          kLocationConsentAppearanceKey,
        ).overrideWithValue(const AsyncValue.data(AppAppearance.a)),
      ]; // B-GUI-00: a A da Localização
      await t.pumpWidget(_wrap(store, extra: aparenciaA));
      await t.pumpAndSettle();

      expect(find.byKey(const Key('consent-revoke')), findsOneWidget);

      await t.tap(find.byKey(const Key('consent-revoke')));
      await t.pumpAndSettle();
      expect(find.text('Retirar o aceite da localização?'), findsOneWidget);
      await t.tap(find.text('Retirar e bloquear'));
      await t.pumpAndSettle();

      expect(find.text('Consentimento pendente'), findsOneWidget);
      expect(await store.hasAcceptedManualCapture(), isFalse);
    });

    testWidgets('5. GPS disponivel exibe chip Disponivel', (t) async {
      await t.pumpWidget(
        _wrap(InMemoryLocationConsentStore(accepted: true), gps: true),
      );
      await t.pumpAndSettle();

      expect(find.text('Disponível'), findsNWidgets(2));
    });

    testWidgets('6. GPS indisponivel exibe chip Indisponivel', (t) async {
      await t.pumpWidget(
        _wrap(InMemoryLocationConsentStore(accepted: true), gps: false),
      );
      await t.pumpAndSettle();

      expect(find.text('Indisponível'), findsNWidgets(2));
    });
  });
}
