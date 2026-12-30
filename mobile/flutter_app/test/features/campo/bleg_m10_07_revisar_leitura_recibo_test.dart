import 'package:erp_techsolutions_mobile/shared/ui/campo_kit.dart';
import 'package:erp_techsolutions_mobile/features/campo/ui/revisar_leitura_recibo_tela.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'campo_test_support.dart';

/// B-LEG-M10-07 — Revisar leitura do recibo (maquete 2affb3ba aprovada em 18/12).
void main() {
  FilledButton concluir(WidgetTester tester) => tester.widget<FilledButton>(
    find.widgetWithText(FilledButton, 'Concluir'),
  );

  for (final tema in temasCampo.entries) {
    testWidgets(
      'lida no tema ${tema.key}: campos preenchidos e "Concluir" devolve os valores',
      (tester) async {
        List<String>? enviado;
        await montarCampo(
          tester,
          RevisarLeituraReciboTela(
            leitura: LeituraRecibo.lida,
            codigoOs: 'OS-2891',
            valor: const CampoLido(valor: 'R\$ 84,90', confianca: 'Conferido'),
            data: const CampoLido(valor: '13/06/2026', confianca: 'Conferido'),
            estabelecimento: const CampoLido(
              valor: 'Posto Centro',
              confianca: 'Confira',
              conferido: false,
            ),
            onConcluir: (v, d, e) {
              enviado = [v, d, e];
            },
          ),
          tema: tema.value(),
        );
        expect(find.text('Revisar leitura'), findsOneWidget);
        expect(find.text('Recibo · OS-2891'), findsOneWidget);
        expect(find.text('Confira'), findsOneWidget);
        expect(concluir(tester).onPressed, isNotNull);
        await tester.tap(find.text('Concluir'));
        expect(enviado, ['R\$ 84,90', '13/06/2026', 'Posto Centro']);
        esperarAlvosDe44(tester);
        expect(tester.takeException(), isNull);
      },
    );
  }

  testWidgets('sem estabelecimento: "Concluir" trava até o técnico digitar', (
    tester,
  ) async {
    await montarCampo(
      tester,
      RevisarLeituraReciboTela(
        onConcluir: (_, _, _) {},
        leitura: LeituraRecibo.semEstabelecimento,
        valor: const CampoLido(valor: 'R\$ 84,90', confianca: 'Conferido'),
        data: const CampoLido(valor: '13/06/2026', confianca: 'Conferido'),
      ),
    );
    expect(find.text('Informe o estabelecimento para concluir.'), findsWidgets);
    expect(concluir(tester).onPressed, isNull);
    await tester.enterText(
      find.byKey(const Key('recibo-estabelecimento')),
      'Posto Centro',
    );
    await tester.pump();
    expect(concluir(tester).onPressed, isNotNull);
  });

  testWidgets('lendo e não leu', (tester) async {
    await montarCampo(
      tester,
      const RevisarLeituraReciboTela(leitura: LeituraRecibo.lendo),
    );
    expect(
      find.text('Aguarde a leitura do recibo ou digite os valores.'),
      findsOneWidget,
    );
    await montarCampo(
      tester,
      const RevisarLeituraReciboTela(leitura: LeituraRecibo.naoLeu),
    );
    expect(find.textContaining('Não deu para ler o recibo.'), findsOneWidget);
    expect(
      find.text('Preencha valor, data e estabelecimento para concluir.'),
      findsOneWidget,
    );
    expect(concluir(tester).onPressed, isNull);
  });

  testWidgets('estados do §7 e tela estreita', (tester) async {
    await montarCampo(
      tester,
      const RevisarLeituraReciboTela(
        leitura: LeituraRecibo.lida,
        situacao: CampoSituacao.carregando,
      ),
    );
    expect(find.bySemanticsLabel('Carregando o recibo'), findsOneWidget);
    await montarCampo(
      tester,
      const RevisarLeituraReciboTela(
        leitura: LeituraRecibo.lida,
        situacao: CampoSituacao.erro,
      ),
    );
    expect(find.text('Tentar de novo'), findsOneWidget);
    await montarCampo(
      tester,
      const RevisarLeituraReciboTela(
        leitura: LeituraRecibo.lida,
        situacao: CampoSituacao.semAcesso,
      ),
    );
    expect(find.text('Acesso não permitido'), findsOneWidget);
    await montarCampo(
      tester,
      const RevisarLeituraReciboTela(
        leitura: LeituraRecibo.naoLeu,
        situacao: CampoSituacao.offline,
      ),
    );
    expect(find.textContaining('Sem conexão'), findsWidgets);
    await montarCampo(
      tester,
      const RevisarLeituraReciboTela(
        leitura: LeituraRecibo.lida,
        situacao: CampoSituacao.fila,
      ),
    );
    expect(find.text('Ver fila de envio'), findsOneWidget);
    await montarCampo(
      tester,
      const RevisarLeituraReciboTela(
        leitura: LeituraRecibo.lida,
        situacao: CampoSituacao.desatualizado,
      ),
    );
    expect(
      find.textContaining('O relatório de despesas pode ter mudado'),
      findsOneWidget,
    );
    await montarCampo(
      tester,
      const RevisarLeituraReciboTela(leitura: LeituraRecibo.naoLeu),
      largura: 360,
    );
    expect(tester.takeException(), isNull);
  });
}
