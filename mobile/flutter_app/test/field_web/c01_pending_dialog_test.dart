import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:erp_techsolutions_mobile/field_web/guincho/field_tow_web_home_screen.dart';
import 'package:erp_techsolutions_mobile/field_web/guincho/field_tow_web_inspection_screen.dart';
import 'guincho/field_tow_web_test.dart'
    show Harness, ControlledTowApi, order, run;

void main() {
  for (final barrier in [false, true]) {
    testWidgets(
      'C01 chegada preserva texto ao cancelar descarte barrier=$barrier',
      (tester) async {
        final h = Harness();
        addTearDown(h.dispose);
        final api = ControlledTowApi(h, order(WorkOrderStatus.enRoute));
        await tester.pumpWidget(
          MaterialApp(home: FieldTowWebHomeScreen(api: api)),
        );
        await tester.pumpAndSettle();
        await tester.tap(find.text('OS-001'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('Cheguei ao local'));
        await tester.pumpAndSettle();
        await tester.enterText(find.byType(TextField), '23');
        if (barrier) {
          await tester.tapAt(const Offset(5, 5));
        } else {
          await tester.tap(find.text('Voltar'));
        }
        await tester.pumpAndSettle();
        expect(find.text('Descartar trabalho não enviado?'), findsOneWidget);
        await tester.tap(find.text('Ficar aqui'));
        await tester.pumpAndSettle();
        expect(find.text('23'), findsOneWidget);
        expect(api.statusCalls, 0);
        await tester.tap(find.text('Voltar'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('Descartar'));
        await tester.pumpAndSettle();
        expect(find.byType(AlertDialog), findsNothing);
        expect(api.statusCalls, 0);
        await tester.tap(find.text('Cheguei ao local'));
        await tester.pumpAndSettle();
        await tester.enterText(find.byType(TextField), '23');
        api.statusReceipt.complete();
        await tester.tap(find.text('Confirmar'));
        await tester.pumpAndSettle();
        expect(api.statusCalls, 1);
        expect(find.byType(AlertDialog), findsNothing);
        await tester.pumpWidget(const SizedBox.shrink());
      },
    );
  }
  for (final damage in [false, true]) {
    testWidgets('C01 evidencia preserva entrada ao voltar damage=$damage', (
      tester,
    ) async {
      final h = Harness();
      addTearDown(h.dispose);
      h.reply = (r) => {
        'data': r.path.endsWith('/render')
            ? {
                'id': 'template-1',
                'version': 1,
                'name': 'Coleta',
                'fields': [
                  {
                    'id': 'evidence',
                    'type': damage ? 'damage_map' : 'signature',
                    'label': 'Evidência',
                    'required': true,
                    'order': 1,
                  },
                ],
              }
            : {
                'run': {'status': 'in_progress'},
                'answers': <Object>[],
                'attachments': <Object>[],
              },
      };
      await tester.pumpWidget(
        MaterialApp(
          home: FieldTowWebInspectionScreen(api: h.api, run: run),
        ),
      );
      await tester.pumpAndSettle();
      final button = find.text(
        damage ? 'Marcar avarias' : 'Colher a assinatura',
      );
      await tester.ensureVisible(button);
      await tester.tap(button);
      await tester.pumpAndSettle();
      await tester.enterText(
        find.descendant(
          of: find.byType(AlertDialog),
          matching: find.byType(TextField),
        ),
        'EVIDÊNCIA NÃO ENVIADA',
      );
      await tester.tap(find.text('Voltar'));
      await tester.pumpAndSettle();
      expect(find.text('Descartar trabalho não enviado?'), findsOneWidget);
      await tester.tap(find.text('Ficar aqui'));
      await tester.pumpAndSettle();
      expect(find.text('EVIDÊNCIA NÃO ENVIADA'), findsOneWidget);
      expect(h.requests.where((r) => r.method == 'POST'), isEmpty);
      await tester.pumpWidget(const SizedBox.shrink());
    });
  }
}
