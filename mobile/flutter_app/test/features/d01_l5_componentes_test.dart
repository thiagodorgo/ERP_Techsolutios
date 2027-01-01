import 'package:erp_techsolutions_mobile/shared/ui/campo_kit.dart';
import 'package:erp_techsolutions_mobile/shared/ui/erp_scaffold.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

void main() {
  for (final situacao in [CampoSituacao.normal, CampoSituacao.desatualizado]) {
    testWidgets('horário exige dado real: ${situacao.name}', (t) async {
      await t.pumpWidget(
        MaterialApp(
          home: Scaffold(body: CampoTopoSituacao(situacao: situacao)),
        ),
      );
      expect(find.textContaining('Atualizado há'), findsNothing);
      expect(find.byIcon(Icons.schedule), findsNothing);
    });
  }
  testWidgets('horário real permanece visível', (t) async {
    await t.pumpWidget(
      const MaterialApp(
        home: Scaffold(
          body: CampoTopoSituacao(situacao: CampoSituacao.normal, minutos: 7),
        ),
      ),
    );
    expect(find.text('Atualizado há 7 min'), findsOneWidget);
  });
  for (final comVoltar in [false, true]) {
    testWidgets('seta opcional: $comVoltar', (t) async {
      var toques = 0;
      final router = GoRouter(
        routes: [
          GoRoute(
            path: '/',
            builder: (_, _) => ErpScaffold(
              title: 'Envios',
              onBack: comVoltar ? () => toques++ : null,
              body: const Text('Conteúdo'),
            ),
          ),
        ],
      );
      addTearDown(router.dispose);
      await t.pumpWidget(MaterialApp.router(routerConfig: router));
      expect(
        find.byType(BackButton),
        comVoltar ? findsOneWidget : findsNothing,
      );
      if (comVoltar) {
        await t.tap(find.byType(BackButton));
        expect(toques, 1);
      }
    });
  }
}
