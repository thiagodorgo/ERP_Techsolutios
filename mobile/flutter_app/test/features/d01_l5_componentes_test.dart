import 'package:erp_techsolutions_mobile/shared/ui/erp_scaffold.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

void main() {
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
