// appvis1-2412 — CORREÇÕES DA BASE (24/12). As três peças revisadas pelo
// orquestrador, cada uma nos três temas:
//   1. Etiqueta de situação ganha a borda da maquete (cor do próprio texto).
//   2. Esqueleto de carga: barras com fundo superficie2 e contorno em borda.
//   3. Botão principal desligado: contorno fino, texto em contraste cheio e a
//      nota que diz por quê.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:erp_techsolutions_mobile/shared/theme/ps_cores.dart';
import 'package:erp_techsolutions_mobile/shared/ui/mobile_kit.dart';
import 'package:erp_techsolutions_mobile/shared/ui/ps_componentes.dart';

final _temas = <String, (ThemeData, PsCores)>{
  'claro': (ErpMobileTheme.light(), PsCores.claro),
  'escuro': (ErpMobileTheme.dark(), PsCores.escuro),
  'alto contraste': (ErpMobileTheme.highContrast(), PsCores.altoContrasteCores),
};

Widget _app(ThemeData theme, Widget child) {
  return MaterialApp(
    theme: theme,
    home: Scaffold(
      body: SingleChildScrollView(child: Center(child: child)),
    ),
  );
}

void main() {
  _temas.forEach((nome, entrada) {
    final (tema, cores) = entrada;
    group('correções da base · $nome', () {
      testWidgets('etiqueta tem a borda na cor do próprio texto', (
        tester,
      ) async {
        await tester.pumpWidget(
          _app(
            tema,
            const PsSituationLabel('A caminho', tone: PillTone.scheduled),
          ),
        );
        await tester.pumpAndSettle();

        final wrapper = tester.widget<Container>(
          find
              .ancestor(
                of: find.byType(MobilePill),
                matching: find.byType(Container),
              )
              .first,
        );
        final border =
            ((wrapper.decoration! as BoxDecoration).border! as Border)
                .top
                .color;
        final esperada = MobilePill.colorsFor(PillTone.scheduled, cores).$2;
        expect(border, esperada);
      });

      testWidgets('esqueleto: barras em superficie2 com contorno em borda', (
        tester,
      ) async {
        await tester.pumpWidget(_app(tema, const PsSkeleton(rows: 2)));
        await tester.pumpAndSettle();

        final barras = tester
            .widgetList<Container>(
              find.descendant(
                of: find.byType(PsSkeleton),
                matching: find.byType(Container),
              ),
            )
            .where((w) => w.decoration is BoxDecoration)
            .toList();
        expect(barras, isNotEmpty);
        for (final barra in barras) {
          final deco = barra.decoration! as BoxDecoration;
          expect(deco.color, cores.superficie2);
          expect((deco.border! as Border).top.color, cores.borda);
        }
      });

      testWidgets('botão principal desligado: contorno e nota do porquê', (
        tester,
      ) async {
        await tester.pumpWidget(
          _app(
            tema,
            const PsPrimaryButton(
              label: 'Iniciar',
              onPressed: null,
              disabledHint: 'Sem permissão para iniciar.',
            ),
          ),
        );
        await tester.pumpAndSettle();

        expect(find.text('Sem permissão para iniciar.'), findsOneWidget);
        final box = tester.widget<Container>(
          find
              .descendant(
                of: find.byType(PsPrimaryButton),
                matching: find.byType(Container),
              )
              .first,
        );
        final deco = (box.decoration! as BoxDecoration);
        expect(deco.border, isNotNull);
        expect((deco.border! as Border).top.color, cores.texto);
      });
    });
  });
}
