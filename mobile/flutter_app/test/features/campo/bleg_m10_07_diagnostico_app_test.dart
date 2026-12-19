import 'package:erp_techsolutions_mobile/features/campo/ui/campo_kit.dart';
import 'package:erp_techsolutions_mobile/features/campo/ui/diagnostico_app_tela.dart';
import 'package:flutter_test/flutter_test.dart';

import 'campo_test_support.dart';

/// B-LEG-M10-07 — Diagnóstico do app (maquete 2affb3ba aprovada em 18/12).
void main() {
  const erros = [
    DiagnosticoErro(
      selo: 'Rede',
      tom: CampoTom.atencao,
      titulo: 'Envio de foto demorou',
      detalhe: 'Hoje 10:41 · tentou de novo sozinho',
    ),
  ];

  for (final tema in temasCampo.entries) {
    testWidgets(
      'no tema ${tema.key}: organização, versão, fila, conexão e erros protegidos',
      (tester) async {
        var fila = 0;
        await montarCampo(
          tester,
          DiagnosticoAppTela(
            organizacao: 'Organização demo',
            versao: '1.8.0',
            acoesPendentes: 3,
            acoesComFalha: 1,
            ultimoEnvio: 'Hoje 10:42',
            conexao: DiagnosticoConexao.instavel,
            erros: erros,
            onVerFila: () => fila++,
          ),
          tema: tema.value(),
        );
        expect(find.text('Diagnóstico'), findsOneWidget);
        expect(find.text('Organização demo'), findsOneWidget);
        expect(find.text('3 ações · 1 com falha'), findsOneWidget);
        expect(find.text('Online · instável'), findsOneWidget);
        expect(find.text('Envio de foto demorou'), findsOneWidget);
        await tester.scrollUntilVisible(find.text('Ver fila de envio'), 200);
        await tester.tap(find.text('Ver fila de envio'));
        expect(fila, 1);
        esperarAlvosDe44(tester);
        expect(tester.takeException(), isNull);
      },
    );
  }

  testWidgets('sem erros e nada a enviar', (tester) async {
    await montarCampo(
      tester,
      const DiagnosticoAppTela(
        organizacao: 'Organização demo',
        versao: '1.8.0',
        acoesPendentes: 0,
        ultimoEnvio: 'Hoje 10:42',
        conexao: DiagnosticoConexao.estavel,
      ),
    );
    expect(find.text('Nada a enviar'), findsOneWidget);
    expect(find.text('Nenhum erro recente'), findsOneWidget);
  });

  testWidgets('estados do §7 e tela estreita', (tester) async {
    DiagnosticoAppTela tela(CampoSituacao s) => DiagnosticoAppTela(
      organizacao: 'Organização demo',
      versao: '1.8.0',
      acoesPendentes: 2,
      ultimoEnvio: 'Hoje 10:42',
      conexao: DiagnosticoConexao.estavel,
      situacao: s,
    );
    await montarCampo(tester, tela(CampoSituacao.carregando));
    expect(find.bySemanticsLabel('Carregando o diagnóstico'), findsOneWidget);
    await montarCampo(tester, tela(CampoSituacao.erro));
    expect(find.text('Tentar de novo'), findsOneWidget);
    await montarCampo(tester, tela(CampoSituacao.semAcesso));
    expect(find.text('Acesso não permitido'), findsOneWidget);
    await montarCampo(tester, tela(CampoSituacao.offline));
    expect(find.textContaining('Sem conexão'), findsWidgets);
    await montarCampo(tester, tela(CampoSituacao.desatualizado));
    expect(
      find.textContaining('Não deu para falar com a central'),
      findsOneWidget,
    );
    await montarCampo(tester, tela(CampoSituacao.normal), largura: 360);
    expect(tester.takeException(), isNull);
  });
}
