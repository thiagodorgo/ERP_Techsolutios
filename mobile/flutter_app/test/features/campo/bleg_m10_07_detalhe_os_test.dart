import 'package:erp_techsolutions_mobile/features/campo/ui/campo_kit.dart';
import 'package:erp_techsolutions_mobile/features/campo/ui/detalhe_os_tela.dart';
import 'package:flutter_test/flutter_test.dart';

import 'campo_test_support.dart';

/// B-LEG-M10-07 — Detalhe da OS (maquete 1ee8ad9f aprovada em 18/12).
void main() {
  for (final tema in temasCampo.entries) {
    testWidgets(
      'A iniciar no tema ${tema.key}: OS, veículo, local, SLA, contato e o botão do fluxo',
      (tester) async {
        var toques = 0;
        await montarCampo(
          tester,
          DetalheOsTela(
            os: osExemplo,
            etapa: DetalheOsEtapa.iniciar,
            onAcaoPrincipal: () => toques++,
          ),
          tema: tema.value(),
        );
        expect(find.text('Detalhe da OS'), findsOneWidget);
        expect(find.text('A iniciar'), findsOneWidget);
        expect(find.text('OS-2891'), findsOneWidget);
        expect(find.text('Prioridade Alta'), findsOneWidget);
        expect(find.text('ABC-1D**'), findsOneWidget);
        expect(find.text('Abrir no GPS'), findsOneWidget);
        expect(
          find.textContaining('atualiza sozinho a cada 15 min'),
          findsOneWidget,
        );
        await tester.scrollUntilVisible(
          find.text('Atendente da portaria'),
          200,
        );
        expect(find.text('Atendente da portaria'), findsOneWidget);
        await tester.tap(find.text('Iniciar atendimento'));
        expect(toques, 1);
        esperarAlvosDe44(tester);
        expect(tester.takeException(), isNull);
      },
    );
  }

  testWidgets('o botão do rodapé acompanha a etapa', (tester) async {
    for (final par in {
      DetalheOsEtapa.rota: 'Cheguei no local',
      DetalheOsEtapa.noLocal: 'Checklist de coleta',
      DetalheOsEtapa.concluida: 'Ver o resumo',
      DetalheOsEtapa.cancelada: 'Voltar para as OS',
      DetalheOsEtapa.conflito: 'Ver fila de envio',
    }.entries) {
      await montarCampo(tester, DetalheOsTela(os: osExemplo, etapa: par.key));
      expect(find.text(par.value), findsOneWidget, reason: '${par.key}');
    }
  });

  testWidgets(
    'estados do §7: carregando, erro, sem acesso, offline, fila, falha, desatualizado',
    (tester) async {
      await montarCampo(
        tester,
        const DetalheOsTela(
          os: osExemplo,
          etapa: DetalheOsEtapa.iniciar,
          situacao: CampoSituacao.carregando,
        ),
      );
      expect(find.bySemanticsLabel('Carregando a OS'), findsOneWidget);
      expect(find.text('OS-2891'), findsNothing);

      await montarCampo(
        tester,
        const DetalheOsTela(
          os: osExemplo,
          etapa: DetalheOsEtapa.iniciar,
          situacao: CampoSituacao.erro,
        ),
      );
      expect(find.text('Não foi possível carregar a OS'), findsOneWidget);
      expect(find.text('Tentar de novo'), findsOneWidget);

      await montarCampo(
        tester,
        const DetalheOsTela(
          os: osExemplo,
          etapa: DetalheOsEtapa.iniciar,
          situacao: CampoSituacao.semAcesso,
        ),
      );
      expect(find.text('Acesso não permitido'), findsOneWidget);
      expect(find.text('OS-2891'), findsNothing);

      await montarCampo(
        tester,
        const DetalheOsTela(
          os: osExemplo,
          etapa: DetalheOsEtapa.iniciar,
          situacao: CampoSituacao.offline,
        ),
      );
      expect(find.textContaining('Sem conexão'), findsWidgets);
      expect(find.text('Iniciar atendimento'), findsOneWidget);

      await montarCampo(
        tester,
        const DetalheOsTela(
          os: osExemplo,
          etapa: DetalheOsEtapa.iniciar,
          situacao: CampoSituacao.fila,
        ),
      );
      expect(find.text('Na fila'), findsOneWidget);
      expect(find.text('Ver fila de envio'), findsOneWidget);

      await montarCampo(
        tester,
        const DetalheOsTela(
          os: osExemplo,
          etapa: DetalheOsEtapa.rota,
          situacao: CampoSituacao.falha,
        ),
      );
      expect(find.text('Falha'), findsOneWidget);
      expect(find.text('Ver fila de envio'), findsOneWidget);

      await montarCampo(
        tester,
        const DetalheOsTela(
          os: osExemplo,
          etapa: DetalheOsEtapa.iniciar,
          situacao: CampoSituacao.desatualizado,
        ),
      );
      expect(find.text('Atualizar'), findsOneWidget);
    },
  );

  testWidgets('OS que não está mais com você não mostra dados da OS', (
    tester,
  ) async {
    await montarCampo(
      tester,
      const DetalheOsTela(os: osExemplo, etapa: DetalheOsEtapa.naoEstaComVoce),
    );
    expect(find.text('Esta OS não está mais com você'), findsOneWidget);
    expect(find.text('ABC-1D**'), findsNothing);
  });

  testWidgets('cabe em 360 px sem estouro', (tester) async {
    await montarCampo(
      tester,
      const DetalheOsTela(
        os: osExemplo,
        etapa: DetalheOsEtapa.rota,
        textoSituacao: ('A caminho desde 10:12', 'Previsão de chegada 10:16.'),
      ),
      largura: 360,
    );
    expect(tester.takeException(), isNull);
    expect(find.text('A caminho desde 10:12'), findsOneWidget);
  });
}
