import 'package:erp_techsolutions_mobile/features/campo/ui/atendimento_concluido_tela.dart';
import 'package:erp_techsolutions_mobile/features/campo/ui/campo_kit.dart';
import 'package:flutter_test/flutter_test.dart';

import 'campo_test_support.dart';

/// B-LEG-M10-07 — Atendimento concluído, guincho e prestador (maquete 2affb3ba aprovada em 18/12).
void main() {
  AtendimentoConcluidoTela guincho({
    ComissaoSituacao c = ComissaoSituacao.confirmada,
    CampoSituacao s = CampoSituacao.normal,
    void Function()? onOk,
  }) => AtendimentoConcluidoTela(
    tipo: TipoAtendimento.guincho,
    codigoOs: 'OS-2891',
    finalizadoEm: '13/06 · 11:24',
    servico: 'Reboque · veículo avariado',
    cliente: 'Indústria Alfa',
    veiculo: osExemplo.veiculo,
    comissao: c,
    valorComissao: 'R\$ 48,00',
    detalheComissao: '12% do serviço',
    distanciaKm: '18,4',
    tempo: '1h12',
    situacao: s,
    onOk: onOk,
  );

  for (final tema in temasCampo.entries) {
    testWidgets(
      'guincho no tema ${tema.key}: comissão, distância, tempo, resumo e OK',
      (tester) async {
        var ok = 0;
        await montarCampo(
          tester,
          guincho(onOk: () => ok++),
          tema: tema.value(),
        );
        expect(find.text('Atendimento concluído'), findsOneWidget);
        expect(find.text('Guincho'), findsOneWidget);
        expect(find.text('Sua comissão'), findsOneWidget);
        expect(find.text('R\$ 48,00'), findsOneWidget);
        expect(find.text('18,4'), findsOneWidget);
        expect(find.text('1h12'), findsOneWidget);
        await tester.scrollUntilVisible(find.text('VW Nivus 2023'), 200);
        await tester.tap(find.text('OK'));
        expect(ok, 1);
        esperarAlvosDe44(tester);
        expect(tester.takeException(), isNull);
      },
    );
  }

  testWidgets('prestador, estimativa e sem comissão', (tester) async {
    await montarCampo(
      tester,
      const AtendimentoConcluidoTela(
        tipo: TipoAtendimento.prestador,
        codigoOs: 'OS-3104',
        finalizadoEm: '13/06 · 15:02',
        servico: 'Manutenção de impressora',
        cliente: 'Indústria Alfa',
        equipamento: 'Impressora térmica · linha T',
        comissao: ComissaoSituacao.estimada,
        valorComissao: 'R\$ 35,00',
      ),
    );
    expect(find.text('Prestador'), findsOneWidget);
    expect(find.text('≈ R\$ 35,00'), findsOneWidget);
    expect(find.text('Impressora térmica · linha T'), findsOneWidget);
    await montarCampo(tester, guincho(c: ComissaoSituacao.semComissao));
    expect(find.text('Sua comissão'), findsNothing);
  });

  testWidgets('estados do §7 e tela estreita', (tester) async {
    await montarCampo(tester, guincho(s: CampoSituacao.carregando));
    expect(find.bySemanticsLabel('Carregando o resumo'), findsOneWidget);
    await montarCampo(tester, guincho(s: CampoSituacao.erro));
    expect(find.text('Tentar de novo'), findsOneWidget);
    await montarCampo(tester, guincho(s: CampoSituacao.semAcesso));
    expect(find.text('Acesso não permitido'), findsOneWidget);
    await montarCampo(tester, guincho(s: CampoSituacao.offline));
    expect(find.text('Concluído no aparelho'), findsOneWidget);
    expect(find.text('≈ R\$ 48,00'), findsOneWidget);
    await montarCampo(tester, guincho(s: CampoSituacao.falha));
    expect(find.text('A central não aceitou a conclusão'), findsOneWidget);
    await montarCampo(tester, guincho(s: CampoSituacao.desatualizado));
    expect(
      find.textContaining('O valor da comissão pode ter mudado'),
      findsOneWidget,
    );
    await montarCampo(tester, guincho(), largura: 360);
    expect(tester.takeException(), isNull);
  });
}
