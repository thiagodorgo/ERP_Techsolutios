import 'package:erp_techsolutions_mobile/features/campo/ui/checklist_coleta_tela.dart';
import 'package:erp_techsolutions_mobile/shared/ui/campo_kit.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'campo_test_support.dart';

void main() {
  for (final tema in temasCampo.entries) {
    testWidgets('coleta com o conteúdo do modelo no tema ${tema.key}', (
      tester,
    ) async {
      var voltou = false;
      await montarCampo(
        tester,
        ChecklistColetaTela(
          titulo: 'Checklist de coleta',
          identificacao: 'OS-2891 · Indústria Alfa',
          campos: const [
            TextField(decoration: InputDecoration(labelText: 'Lacre')),
            Text('Foto da etiqueta do pátio'),
          ],
          onVoltar: () => voltou = true,
        ),
        tema: tema.value(),
      );
      expect(find.text('Checklist de coleta'), findsOneWidget);
      expect(find.text('Guincho'), findsOneWidget);
      expect(find.text('Foto da etiqueta do pátio'), findsOneWidget);
      await tester.enterText(find.byType(TextField), 'A-123');
      expect(find.text('A-123'), findsOneWidget);
      final voltar = find.byTooltip('Voltar');
      expect(tester.getSize(voltar).shortestSide, greaterThanOrEqualTo(48));
      await tester.tap(voltar);
      expect(voltou, isTrue);
      expect(tester.takeException(), isNull);
    });
  }

  testWidgets('carregando, vazio, erro e sem acesso', (tester) async {
    var tentou = false;
    for (final (situacao, mensagem) in [
      (CampoSituacao.carregando, 'Carregando a vistoria'),
      (CampoSituacao.normal, 'Nenhum campo nesta vistoria'),
      (CampoSituacao.erro, 'Não foi possível abrir a vistoria'),
      (CampoSituacao.semAcesso, 'Acesso não permitido'),
    ]) {
      await montarCampo(
        tester,
        ChecklistColetaTela(
          titulo: 'Checklist de coleta',
          situacao: situacao,
          onVoltar: () {},
          onTentarDeNovo: () => tentou = true,
        ),
      );
      if (situacao == CampoSituacao.carregando) {
        expect(find.bySemanticsLabel(mensagem), findsOneWidget);
      } else {
        expect(find.text(mensagem), findsOneWidget);
      }
      if (situacao == CampoSituacao.erro) {
        await tester.tap(find.text('Tentar de novo'));
        expect(tentou, isTrue);
      }
      expect(tester.takeException(), isNull);
    }
  });
}
