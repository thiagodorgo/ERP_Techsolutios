import 'package:erp_techsolutions_mobile/shared/ui/campo_kit.dart';
import 'package:erp_techsolutions_mobile/features/campo/ui/checkin_chegada_tela.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:flutter/material.dart';

import 'campo_test_support.dart';

/// B-LEG-M10-07 — Check-in de chegada (maquete 2affb3ba aprovada em 18/12).
void main() {
  for (final etapa in CheckinEtapa.values) {
    testWidgets('L2-01/02/03 offline ${etapa.name}: um aviso e um código', (
      t,
    ) async {
      await montarCampo(
        t,
        CheckinChegadaTela(
          os: osExemplo,
          etapa: etapa,
          situacao: CampoSituacao.offline,
          minutosAtualizado: null,
        ),
      );
      expect(
        find.text('Sem conexão · fica guardado no aparelho'),
        findsOneWidget,
      );
      expect(find.textContaining(osExemplo.codigo), findsOneWidget);
      expect(find.textContaining('O GPS do aparelho abre'), findsNothing);
      expect(t.takeException(), isNull);
    });
  }

  testWidgets('L2-05/08 rota sem horário tem ação direta de motivo', (t) async {
    var motivo = 0;
    await montarCampo(
      t,
      CheckinChegadaTela(
        os: osExemplo,
        etapa: CheckinEtapa.rota,
        minutosAtualizado: null,
        onNaoFoiPossivel: () => motivo++,
      ),
    );
    expect(find.text('A caminho'), findsOneWidget);
    expect(find.text('Mais ações'), findsNothing);
    await t.scrollUntilVisible(find.byKey(const Key('checkin-block')), 250);
    await t.tap(find.byKey(const Key('checkin-block')));
    expect(motivo, 1);
  });

  testWidgets('L2-06 localização desligada tem um aviso e uma ação', (t) async {
    var ativou = 0;
    await montarCampo(
      t,
      CheckinChegadaTela(
        os: osExemplo,
        etapa: CheckinEtapa.semLocalizacao,
        localizacaoDesligada: true,
        onAtivarLocalizacao: () => ativou++,
      ),
    );
    expect(find.text('Localização desligada'), findsOneWidget);
    await t.tap(find.text('Ativar localização'));
    expect(ativou, 1);
  });

  for (final tema in temasCampo.entries) {
    testWidgets(
      'A iniciar no tema ${tema.key}: GPS, cartão da OS e "Iniciar atendimento"',
      (tester) async {
        var iniciou = 0;
        await montarCampo(
          tester,
          CheckinChegadaTela(
            os: osExemplo,
            etapa: CheckinEtapa.iniciar,
            distancia: '1,2 km · 4 min',
            onIniciar: () => iniciou++,
          ),
          tema: tema.value(),
        );
        expect(find.text('Início'), findsWidgets);
        expect(find.text('A iniciar'), findsWidgets);
        expect(find.text('1,2 km · 4 min'), findsOneWidget);
        expect(find.text('Abrir no GPS'), findsOneWidget);
        expect(find.text('VW Nivus 2023'), findsOneWidget);
        await tester.tap(find.text('Iniciar atendimento'));
        expect(iniciou, 1);
        esperarAlvosDe44(tester);
        expect(tester.takeException(), isNull);
      },
    );
  }

  testWidgets('cada etapa mostra o próximo passo', (tester) async {
    await montarCampo(
      tester,
      const CheckinChegadaTela(
        os: osExemplo,
        etapa: CheckinEtapa.rota,
        horaSaida: '10:12',
        previsaoChegada: '10:16',
      ),
    );
    expect(find.text('Cheguei no local'), findsOneWidget);
    expect(find.text('A caminho desde 10:12'), findsOneWidget);

    await montarCampo(
      tester,
      const CheckinChegadaTela(
        os: osExemplo,
        etapa: CheckinEtapa.noEndereco,
        distancia: 'Você está a 40 m',
      ),
    );
    expect(find.text('Confirmar chegada'), findsOneWidget);
    expect(find.text('Perto do endereço'), findsOneWidget);

    await montarCampo(
      tester,
      const CheckinChegadaTela(
        os: osExemplo,
        etapa: CheckinEtapa.longe,
        distancia: 'a 2,3 km',
      ),
    );
    expect(find.text('Ainda não'), findsOneWidget);
    expect(find.text('Confirmar assim'), findsOneWidget);

    await montarCampo(
      tester,
      const CheckinChegadaTela(
        os: osExemplo,
        etapa: CheckinEtapa.semLocalizacao,
      ),
    );
    expect(find.text('Ativar localização'), findsOneWidget);
    expect(find.text('Localização desligada'), findsOneWidget);
  });

  testWidgets('estados do §7', (tester) async {
    await montarCampo(
      tester,
      const CheckinChegadaTela(
        os: osExemplo,
        etapa: CheckinEtapa.rota,
        situacao: CampoSituacao.carregando,
      ),
    );
    expect(find.bySemanticsLabel('Carregando a OS'), findsOneWidget);
    await montarCampo(
      tester,
      const CheckinChegadaTela(
        os: osExemplo,
        etapa: CheckinEtapa.rota,
        situacao: CampoSituacao.erro,
      ),
    );
    expect(find.text('Tentar de novo'), findsOneWidget);
    await montarCampo(
      tester,
      const CheckinChegadaTela(
        os: osExemplo,
        etapa: CheckinEtapa.rota,
        situacao: CampoSituacao.semAcesso,
      ),
    );
    expect(find.text('Acesso não permitido'), findsOneWidget);
    await montarCampo(
      tester,
      const CheckinChegadaTela(
        os: osExemplo,
        etapa: CheckinEtapa.rota,
        situacao: CampoSituacao.offline,
      ),
    );
    expect(
      find.text('Sem conexão · fica guardado no aparelho'),
      findsOneWidget,
    );
    expect(find.text('Cheguei no local'), findsOneWidget);
    await montarCampo(
      tester,
      const CheckinChegadaTela(
        os: osExemplo,
        etapa: CheckinEtapa.rota,
        situacao: CampoSituacao.fila,
      ),
    );
    expect(
      find.text('"Iniciar atendimento" guardado no aparelho'),
      findsOneWidget,
    );
    expect(find.text('Ver fila de envio'), findsOneWidget);
    await montarCampo(
      tester,
      const CheckinChegadaTela(
        os: osExemplo,
        etapa: CheckinEtapa.rota,
        situacao: CampoSituacao.falha,
      ),
    );
    expect(find.text('A central não aceitou o envio'), findsOneWidget);
    await montarCampo(
      tester,
      const CheckinChegadaTela(
        os: osExemplo,
        etapa: CheckinEtapa.rota,
        situacao: CampoSituacao.desatualizado,
      ),
    );
    expect(find.text('Atualizar'), findsOneWidget);
    await montarCampo(
      tester,
      const CheckinChegadaTela(
        os: osExemplo,
        etapa: CheckinEtapa.rota,
        situacao: CampoSituacao.atualizando,
      ),
    );
    expect(find.text('Atualizando…'), findsOneWidget);
  });

  testWidgets('cabe em 360 px', (tester) async {
    await montarCampo(
      tester,
      const CheckinChegadaTela(
        os: osExemplo,
        etapa: CheckinEtapa.longe,
        distancia: 'a 2,3 km',
      ),
      largura: 360,
    );
    expect(tester.takeException(), isNull);
  });
}
