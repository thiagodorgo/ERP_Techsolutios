import 'package:erp_techsolutions_mobile/shared/ui/campo_kit.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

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
}
