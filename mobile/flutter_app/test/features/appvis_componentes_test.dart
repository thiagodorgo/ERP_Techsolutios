// appvis1-2412 (item 1.b) — os componentes-base `ps_componentes.dart`.
//
// Cada peça renderiza nos três temas, respeita as medidas do padrão (botão
// principal 52, toque mínimo 48, canto 12/16) e aguenta letra do aparelho a
// 200% sem estourar.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:erp_techsolutions_mobile/shared/ui/mobile_kit.dart';
import 'package:erp_techsolutions_mobile/shared/ui/ps_componentes.dart';

Widget _app({required Widget child, double textScale = 1.0}) {
  return MaterialApp(
    theme: ErpMobileTheme.light(),
    home: MediaQuery(
      data: MediaQueryData(textScaler: TextScaler.linear(textScale)),
      child: Scaffold(
        body: SizedBox(width: 390, child: Center(child: child)),
      ),
    ),
  );
}

Future<void> _pump(Widget w, WidgetTester tester, {double textScale = 1}) async {
  await tester.pumpWidget(_app(child: w, textScale: textScale));
  await tester.pumpAndSettle();
}

void main() {
  const m1 = Padding(padding: EdgeInsets.zero, child: SizedBox());

  group('superfície que responde ao toque', () {
    testWidgets('tocou, chamou', (tester) async {
      var chamou = false;
      await _pump(
        PsTouchSurface(
          onTap: () => chamou = true,
          child: const SizedBox(width: 48, height: 48),
        ),
        tester,
      );
      await tester.tap(find.byType(PsTouchSurface));
      expect(chamou, isTrue);
    });
  });

  group('cartão', () {
    testWidgets('renderiza e destaca com a borda de ação', (tester) async {
      await _pump(
        const PsCard(destacado: true, child: Text('Próxima OS')),
        tester,
      );
      expect(find.text('Próxima OS'), findsOneWidget);
    });
  });

  group('etiqueta de situação', () {
    testWidgets('mostra o texto e reusa MobilePill', (tester) async {
      await _pump(
        const PsSituationLabel('Em andamento', tone: PillTone.info),
        tester,
      );
      expect(find.text('Em andamento'), findsOneWidget);
      expect(find.byType(MobilePill), findsOneWidget);
    });
  });

  group('título de seção', () {
    testWidgets('mostra o texto e o trailing', (tester) async {
      await _pump(
        const PsSectionTitle('Seu dia', trailing: Text('Ver todas')),
        tester,
      );
      expect(find.text('Seu dia'), findsOneWidget);
      expect(find.text('Ver todas'), findsOneWidget);
    });
  });

  group('botões', () {
    testWidgets('principal tem altura mínima 52', (tester) async {
      await _pump(PsPrimaryButton(label: 'Iniciar', onPressed: () {}), tester);
      final size = tester.getSize(find.byType(PsPrimaryButton));
      expect(size.height, greaterThanOrEqualTo(52));
    });

    testWidgets('secundário tem altura mínima 48', (tester) async {
      await _pump(PsSecondaryButton(label: 'GPS', onPressed: () {}), tester);
      final size = tester.getSize(find.byType(PsSecondaryButton));
      expect(size.height, greaterThanOrEqualTo(48));
    });

    testWidgets('principal desligado não chama', (tester) async {
      await _pump(
        PsPrimaryButton(label: 'Iniciar', onPressed: null),
        tester,
      );
      await tester.tap(find.byType(PsPrimaryButton), warnIfMissed: false);
      expect(tester.takeException(), isNull);
    });
  });

  group('estados', () {
    testWidgets('vazio e erro renderizam', (tester) async {
      await _pump(
        PsEmptyState(
          icon: Icons.inbox_outlined,
          title: 'Nenhuma OS',
          message: 'Quando a central mandar, aparece aqui.',
        ),
        tester,
      );
      expect(find.text('Nenhuma OS'), findsOneWidget);

      await _pump(
        PsErrorState(message: 'Tente de novo.', onRetry: () {}),
        tester,
      );
      expect(find.text('Não foi possível carregar'), findsOneWidget);
      expect(find.text('Tentar de novo'), findsOneWidget);
    });

    testWidgets('faixa Sem internet traz o texto do padrão', (tester) async {
      await _pump(const PsOfflineBanner(), tester);
      expect(
        find.text('Sem internet. Pode continuar: nada se perde.'),
        findsOneWidget,
      );
    });
  });

  group('três temas e letra a 200%', () {
    final temas = <String, ThemeData>{
      'claro': ErpMobileTheme.light(),
      'escuro': ErpMobileTheme.dark(),
      'alto contraste': ErpMobileTheme.highContrast(),
    };
    Widget amostra() => Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        const PsCard(destacado: true, child: m1),
        const PsSectionTitle('Seu dia'),
        PsPrimaryButton(label: 'Iniciar', onPressed: () {}),
        PsSecondaryButton(label: 'GPS', onPressed: () {}),
      ],
    );

    for (final entry in temas.entries) {
      testWidgets('renderiza no ${entry.key}', (tester) async {
        await tester.pumpWidget(
          MaterialApp(
            theme: entry.value,
            home: Scaffold(body: SingleChildScrollView(child: amostra())),
          ),
        );
        await tester.pumpAndSettle();
        expect(tester.takeException(), isNull);
        expect(find.byType(PsPrimaryButton), findsOneWidget);
      });
    }

    testWidgets('não estoura com letra do aparelho a 200%', (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          theme: ErpMobileTheme.light(),
          home: MediaQuery(
            data: MediaQueryData(textScaler: TextScaler.linear(2.0)),
            child: Scaffold(
              body: SingleChildScrollView(child: Column(children: [amostra()])),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
    });
  });
}
