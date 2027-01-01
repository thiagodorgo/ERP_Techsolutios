import 'package:erp_techsolutions_mobile/app/router.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_blob_store.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_picker.dart';
import 'package:erp_techsolutions_mobile/features/authority/state/authority_auth_notifier.dart';
import 'package:erp_techsolutions_mobile/features/authority/data/authority_position_source.dart';
import 'package:erp_techsolutions_mobile/features/authority/ui/authority_map.dart';
import 'package:erp_techsolutions_mobile/features/authority/ui/authority_request_removal_screen.dart';
import 'package:erp_techsolutions_mobile/shared/ui/pending_work.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_bridge.dart';
import 'package:erp_techsolutions_mobile/field_web/field_web_app.dart';
import 'package:erp_techsolutions_mobile/field_web/field_web_session.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import '../../support/location_gate_test_support.dart';
import 'b_app_autoridade_b2_telas_support.dart';
import 'b_app_autoridade_mapa_support.dart';
import '../../field_web/field_web_unified_test.dart' show UnifiedTab;

Future<void> fillRequest(WidgetTester t) async {
  await t.enterText(find.byKey(const Key('authority-plate')), 'ABC1D23');
  await t.pumpAndSettle();
  await t.enterText(
    find.byKey(const Key('authority-location')),
    'Rua de teste, 10',
  );
  await t.pumpAndSettle();
  await t.enterText(
    find.byKey(const Key('authority-reason')),
    'Estacionamento irregular',
  );
  await t.pumpAndSettle();
  FocusManager.instance.primaryFocus?.unfocus();
  await t.pumpAndSettle();
  await t.ensureVisible(find.text('Adicionar foto'));
  await t.pumpAndSettle();
  await t.tap(find.text('Adicionar foto'));
  await t.pumpAndSettle();
  await t.tap(find.text('Galeria'));
  await t.pumpAndSettle();
  expect(find.byType(Image), findsWidgets);
}

Future<void> expectRequest(WidgetTester t) async {
  expect(find.byType(Image), findsWidgets);
  await t.drag(find.byType(ListView).first, const Offset(0, 1000));
  await t.pumpAndSettle();
  expect(
    t
        .widget<TextField>(find.byKey(const Key('authority-plate')))
        .controller!
        .text,
    'ABC1D23',
  );
  expect(
    t
        .widget<TextField>(find.byKey(const Key('authority-location')))
        .controller!
        .text,
    'Rua de teste, 10',
  );
  expect(
    t
        .widget<TextField>(find.byKey(const Key('authority-reason')))
        .controller!
        .text,
    'Estacionamento irregular',
  );
}

void main() {
  for (final logout in [false, true]) {
    testWidgets(
      'D01-T1 web ${logout ? 'sair' : 'trocar organização'} preserva pedido',
      (t) async {
        final tab = (await t.runAsync(() async {
          final tab = UnifiedTab(
            authority: true,
            yard: true,
            capabilities: const {'profile', 'request_removal'},
          );
          await tab.enter();
          return tab;
        }))!;
        final container = ProviderContainer(
          overrides: [
            fieldWebSessionProvider.overrideWithValue(tab.session),
            authorityOfflineQueueProvider.overrideWithValue(false),
            connectivityBridgeProvider.overrideWith((ref) {}),
            authorityAuthStateProvider.overrideWith(
              () => Sessao(canUploadPhotos: true),
            ),
            authorityRepositoryProvider.overrideWithValue(ServidorMapa()),
            authorityRemovalStoreProvider.overrideWithValue(Cofre()),
            authorityPositionSourceProvider.overrideWithValue(Gps()),
            authorityMapBuilderProvider.overrideWithValue(Mapa().build),
            evidencePickerProvider.overrideWithValue(Galeria()),
            evidenceBlobStoreProvider.overrideWithValue(
              InMemoryEvidenceBlobStore(),
            ),
          ],
        );
        addTearDown(container.dispose);
        await t.pumpWidget(
          UncontrolledProviderScope(
            container: container,
            child: const FieldWebApp(),
          ),
        );
        await t.pumpAndSettle();
        container.read(fieldWebRouterProvider).go('/authority/request-removal');
        await t.pumpAndSettle();
        await fillRequest(t);
        if (logout) {
          await t.tap(find.byTooltip('Sair'));
        } else {
          await t.tap(find.byTooltip('Trocar organização'));
          await t.pumpAndSettle();
          await t.tap(find.text('Outra organização'));
        }
        await t.pumpAndSettle();
        expect(find.byType(AlertDialog), findsOneWidget);
        await t.tap(find.textContaining(RegExp(r'^(Continuar|Ficar aqui)$')));
        await t.pumpAndSettle();
        await expectRequest(t);
        expect(tab.session.authenticated, isTrue);
        expect(tab.session.session!.user.tenantId, 'org-test');
        await t.pumpWidget(const SizedBox.shrink());
        container.dispose();
        await t.pump();
      },
    );
  }
  for (final target in ['Início', 'Perfil', 'Voltar']) {
    testWidgets('D01-T1 pedido preservado ao cancelar $target', (t) async {
      final world = GateWorld(accepted: true)..signIn();
      final container = await pumpGateApp(
        t,
        world,
        extraOverrides: [
          authorityAuthStateProvider.overrideWith(
            () => Sessao(canUploadPhotos: true),
          ),
          authorityRepositoryProvider.overrideWithValue(ServidorMapa()),
          authorityRemovalStoreProvider.overrideWithValue(Cofre()),
          authorityPositionSourceProvider.overrideWithValue(Gps()),
          authorityMapBuilderProvider.overrideWithValue(Mapa().build),
          evidencePickerProvider.overrideWithValue(Galeria()),
          evidenceBlobStoreProvider.overrideWithValue(
            InMemoryEvidenceBlobStore(),
          ),
        ],
      );
      final router = container.read(appRouterProvider);
      router.go('/authority/request-removal');
      await t.pumpAndSettle();
      await fillRequest(t);
      expect(container.read(pendingWorkProvider).hasPending, isTrue);
      Future<bool>? back;
      if (target == 'Voltar') {
        back = t.binding.handlePopRoute();
      } else {
        await t.tap(find.text(target).last);
      }
      await t.pumpAndSettle();
      expect(find.byType(AlertDialog), findsOneWidget);
      await t.tap(find.textContaining(RegExp(r'^(Continuar|Ficar aqui)$')));
      await t.pumpAndSettle();
      await expectRequest(t);
      expect(find.byType(AuthorityRequestRemovalScreen), findsOneWidget);
      if (back != null) await back;
      if (target != 'Voltar') {
        await t.tap(find.text(target).last);
        await t.pumpAndSettle();
        await t.tap(find.text('Descartar'));
        await t.pumpAndSettle();
        expect(find.byType(AuthorityRequestRemovalScreen), findsNothing);
        expect(container.read(pendingWorkProvider).hasPending, isFalse);
      }
      await t.pumpWidget(const SizedBox.shrink());
      container.dispose();
      await t.pump();
    });
  }
}
