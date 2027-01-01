import 'dart:async';

import 'package:erp_techsolutions_mobile/app/router.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_blob_store.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_picker.dart';
import 'package:erp_techsolutions_mobile/features/authority/data/authority_position_source.dart';
import 'package:erp_techsolutions_mobile/features/authority/domain/authority_position.dart';
import 'package:erp_techsolutions_mobile/features/authority/state/authority_auth_notifier.dart';
import 'package:erp_techsolutions_mobile/features/authority/ui/authority_map.dart';
import 'package:erp_techsolutions_mobile/features/authority/ui/authority_request_removal_screen.dart';
import 'package:erp_techsolutions_mobile/shared/ui/pending_work.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import '../../support/location_gate_test_support.dart';
import 'b_app_autoridade_b2_telas_support.dart';
import 'b_app_autoridade_mapa_support.dart';

void main() {
  for (final input in ['vazio', 'plate', 'location', 'reason', 'foto']) {
    testWidgets('C01 pedido com somente $input ao voltar', (t) async {
      final world = GateWorld(accepted: true)..signIn();
      final container = await pumpGateApp(
        t,
        world,
        extraOverrides: [
          authorityAuthStateProvider.overrideWith(
            () => Sessao(canUploadPhotos: true),
          ),
          authorityRepositoryProvider.overrideWithValue(
            ServidorMapa()..resposta = null,
          ),
          authorityRemovalStoreProvider.overrideWithValue(Cofre()),
          authorityPositionSourceProvider.overrideWithValue(
            Gps(
              const AuthorityPositionReading.no(
                AuthorityPositionProblem.unavailable,
              ),
            ),
          ),
          authorityMapBuilderProvider.overrideWithValue(Mapa().build),
          evidencePickerProvider.overrideWithValue(Galeria()),
          evidenceBlobStoreProvider.overrideWithValue(
            InMemoryEvidenceBlobStore(),
          ),
        ],
      );
      addTearDown(container.dispose);
      final router = container.read(appRouterProvider);
      router.go('/authority');
      await t.pumpAndSettle();
      unawaited(router.push<void>('/authority/request-removal'));
      await t.pumpAndSettle();
      if (input == 'foto') {
        await t.ensureVisible(find.text('Adicionar foto'));
        await t.tap(find.text('Adicionar foto'));
        await t.pumpAndSettle();
        await t.tap(find.text('Galeria'));
        await t.pumpAndSettle();
        expect(find.byType(Image), findsWidgets);
      } else if (input != 'vazio') {
        await t.enterText(find.byKey(Key('authority-$input')), 'Dado único');
        await t.pumpAndSettle();
        FocusManager.instance.primaryFocus?.unfocus();
        await t.pumpAndSettle();
      }
      final back = t.binding.handlePopRoute();
      await t.pumpAndSettle();
      if (input == 'vazio') {
        expect(find.byType(AlertDialog), findsNothing);
        expect(find.byType(AuthorityRequestRemovalScreen), findsNothing);
      } else {
        expect(find.byType(AlertDialog), findsOneWidget);
        await t.tap(find.textContaining(RegExp(r'^(Continuar|Ficar aqui)$')));
        await t.pumpAndSettle();
        expect(find.byType(AuthorityRequestRemovalScreen), findsOneWidget);
        if (input == 'foto') {
          expect(find.byType(Image), findsWidgets);
        } else {
          expect(
            t
                .widget<TextField>(find.byKey(Key('authority-$input')))
                .controller!
                .text,
            'Dado único',
          );
        }
      }
      await back;
      if (input != 'vazio') {
        final discard = t.binding.handlePopRoute();
        await t.pumpAndSettle();
        await t.tap(find.text('Descartar'));
        await t.pumpAndSettle();
        await discard;
        expect(find.byType(AuthorityRequestRemovalScreen), findsNothing);
      }
      expect(container.read(pendingWorkProvider).hasPending, isFalse);
      await t.pumpWidget(const SizedBox.shrink());
      container.dispose();
      await t.pump();
    });
  }
}
