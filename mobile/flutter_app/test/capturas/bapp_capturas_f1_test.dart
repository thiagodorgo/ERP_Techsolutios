// B-APP-APARENCIA (F1) — as capturas para a conferência visual do
// orquestrador (Emenda 2, R2-4); desde o B-APP-TEMAS, o layout único em cada
// um dos 3 temas pessoais. Não é golden: grava PNG fora do
// repositório, na pasta de `ERP_CAPTURAS_DIR`; sem a variável, o teste é
// pulado (o CI e a suíte não gravam nada, e os casos pulados não contam).
//
// Nome: `<tela>-<tema>-<estado>-<largura>.png`.
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'captura_helper.dart';

const _sizes = [Size(390, 812), Size(360, 740)];

const _locStates = [
  'nao-decidiu',
  'confirme',
  'concedido',
  'aguardando',
  'sem-cadastro',
  'erro',
  'revogado',
  'revogado-aguardando',
  'nao-permitido',
  'desatualizado',
  'gps-off',
  'bloqueado',
  'bloqueado-com',
];

const _profileStates = {
  'pend': 'nao-decidiu',
  'conc': 'concedido',
  'rev': 'revogado',
  'np': 'nao-permitido',
};

const _homeStates = {
  'pend': ('nao-decidiu', true),
  'confirme': ('confirme', true),
  'decidiu': ('concedido', true),
  'semperm': ('nao-decidiu', false),
};

void main() {
  final skip = capturasDir == null
      ? 'sem ERP_CAPTURAS_DIR: captura só sob pedido, fora do repositório'
      : null;

  setUpAll(() async {
    if (skip != null) return;
    await loadRoboto();
    await loadMaterialIcons();
  });

  for (final size in _sizes) {
    final w = size.width.toInt();
    for (final tema in AppThemeMode.values) {
      for (final state in _locStates) {
        testWidgets('localizacao-${tema.name}-$state-$w', skip: skip != null, (
          t,
        ) async {
          fixarTela(t, size);
          final blocked = state.startsWith('bloqueado');
          final world = AparWorld(
            consent: FixedConsentStore(
              consentState(
                state == 'bloqueado'
                    ? 'nao-decidiu'
                    : state == 'bloqueado-com'
                    ? 'concedido'
                    : state,
              ),
            ),
          );
          await t.pumpWidget(
            aparApp(
              world,
              send: !blocked,
              gps: state != 'gps-off',
              theme: temaDe(tema),
            ),
          );
          await t.pumpAndSettle();
          await capturar(t, 'localizacao-${tema.name}-$state-$w');
        });
      }

      for (final MapEntry(key: name, value: state) in _profileStates.entries) {
        testWidgets('perfil-${tema.name}-$name-$w', skip: skip != null, (
          t,
        ) async {
          fixarTela(t, size);
          final world = AparWorld(
            consent: FixedConsentStore(consentState(state)),
          );
          await t.pumpWidget(
            aparApp(world, initial: '/profile', theme: temaDe(tema)),
          );
          await t.pumpAndSettle();
          await capturar(t, 'perfil-${tema.name}-$name-$w');
        });
      }

      testWidgets('perfil-${tema.name}-tema-$w', skip: skip != null, (t) async {
        fixarTela(t, size);
        final world = AparWorld();
        await t.pumpWidget(
          aparApp(world, initial: '/profile', theme: temaDe(tema)),
        );
        await t.pumpAndSettle();
        await t.ensureVisible(
          find.byKey(const Key('theme-option-highContrast')),
        );
        await t.pumpAndSettle();
        await capturar(t, 'perfil-${tema.name}-tema-$w');
      });

      for (final MapEntry(key: name, value: (state, send))
          in _homeStates.entries) {
        testWidgets('inicio-${tema.name}-$name-$w', skip: skip != null, (
          t,
        ) async {
          fixarTela(t, size);
          final world = AparWorld(
            consent: FixedConsentStore(consentState(state)),
          );
          await t.pumpWidget(
            aparApp(world, initial: '/', send: send, theme: temaDe(tema)),
          );
          await t.pumpAndSettle();
          await capturar(t, 'inicio-${tema.name}-$name-$w');
        });
      }
    }
  }
}
