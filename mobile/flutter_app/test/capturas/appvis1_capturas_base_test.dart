// appvis1 — capturas das três peças corrigidas da base (comum do app) nos 3
// temas (CORREÇÕES DA BASE, 24/12): etiqueta com borda, esqueleto superficie2
// + contorno, botão desligado com contorno e nota. Não é golden: grava PNG na
// pasta de `ERP_CAPTURAS_DIR`; sem a variável, o teste é pulado.
// Nome: `base-<tema>-390.png`.
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:erp_techsolutions_mobile/shared/ui/mobile_kit.dart';
import 'package:erp_techsolutions_mobile/shared/ui/ps_componentes.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'captura_helper.dart';

Widget _base(ThemeData theme) => RepaintBoundary(
  key: capturaKey,
  child: MaterialApp(
    debugShowCheckedModeBanner: false,
    theme: theme,
    themeAnimationDuration: Duration.zero,
    home: Scaffold(
      body: SingleChildScrollView(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: const [
            PsSituationLabel('A caminho', tone: PillTone.scheduled),
            SizedBox(height: 24),
            SizedBox(width: double.infinity, child: PsSkeleton(rows: 2)),
            SizedBox(height: 24),
            PsPrimaryButton(
              label: 'Iniciar',
              onPressed: null,
              disabledHint: 'Sem permissão para iniciar.',
            ),
          ],
        ),
      ),
    ),
  ),
);

void main() {
  final skip = capturasDir == null
      ? 'sem ERP_CAPTURAS_DIR: captura só sob pedido, fora do repositório'
      : null;

  setUpAll(() async {
    if (skip != null) return;
    await loadRoboto();
    await loadMaterialIcons();
  });

  for (final tema in AppThemeMode.values) {
    testWidgets('base-${tema.name}-390', skip: skip != null, (t) async {
      fixarTela(t, const Size(390, 812));
      await t.pumpWidget(_base(temaDe(tema)));
      await t.pumpAndSettle();
      await capturar(t, 'base-${tema.name}-390');
    });
  }
}
