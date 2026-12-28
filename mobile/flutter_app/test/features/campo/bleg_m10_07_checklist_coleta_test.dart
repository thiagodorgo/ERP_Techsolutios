import 'package:erp_techsolutions_mobile/features/campo/ui/campo_kit.dart';
import 'package:erp_techsolutions_mobile/features/campo/ui/checklist_coleta_tela.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'campo_test_support.dart';

/// B-LEG-M10-07 — Checklist de coleta (maquete 37d335d8 aprovada em 18/12).
void main() {
  const avarias = [
    AvariaMarcada(vista: 'left', x: 0.3, y: 0.5, tipo: TipoAvaria.amassado),
    AvariaMarcada(vista: 'left', x: 0.7, y: 0.4, tipo: TipoAvaria.risco),
  ];
  ChecklistColetaTela tela({
    String tipo = 'sedan',
    List<String> faltando = const [],
    List<CampoFotoSituacao> fotos = const [],
    String? concluido,
    CampoSituacao s = CampoSituacao.normal,
    ValueChanged<String>? onVista,
    VoidCallback? onTrocarTipo,
    void Function(double, double)? onMarcar,
    VoidCallback? onContinuar,
    bool entrega = false,
  }) => ChecklistColetaTela(
    codigoOs: 'OS-2891',
    cliente: 'Indústria Alfa',
    tipoVeiculo: tipo,
    placa: 'ABC-1D23',
    odometro: faltando.isEmpty ? '58.421 km' : '',
    avarias: avarias,
    fotos: fotos,
    faltando: faltando,
    concluidoNoAparelho: concluido,
    situacao: s,
    entrega: entrega,
    onVista: onVista,
    onTrocarTipo: onTrocarTipo,
    onMarcarAvaria: onMarcar,
    onContinuar: onContinuar,
  );

  for (final tema in temasCampo.entries) {
    testWidgets(
      'no tema ${tema.key}: placa, tipo, vistas, mapa com 2 avarias, fotos 0/8 e "Continuar"',
      (tester) async {
        String? vista;
        var trocar = 0;
        (double, double)? ponto;
        var continuar = 0;
        await montarCampo(
          tester,
          tela(
            onVista: (v) => vista = v,
            onTrocarTipo: () => trocar++,
            onMarcar: (x, y) => ponto = (x, y),
            onContinuar: () => continuar++,
          ),
          tema: tema.value(),
        );
        expect(find.text('Checklist de Coleta'), findsOneWidget);
        expect(find.text('Carro'), findsOneWidget);
        expect(find.text('via cadastro'), findsOneWidget);
        await tester.tap(find.bySemanticsLabel('Frente'));
        expect(vista, 'front');
        await tester.tap(find.text('Trocar'));
        expect(trocar, 1);
        final rotuloMapa = RegExp(r'Lateral esquerda \(Carro\) com 2 avaria');
        expect(find.bySemanticsLabel(rotuloMapa), findsOneWidget);
        final mapa = find.byWidgetPredicate(
          (widget) =>
              widget is Semantics &&
              rotuloMapa.hasMatch(widget.properties.label ?? ''),
        );
        await Scrollable.ensureVisible(tester.element(mapa), alignment: 0.5);
        await tester.pump();
        await tester.tap(mapa.hitTestable());
        expect(ponto, isNotNull);
        expect(find.text('2 avaria(s) ›'), findsOneWidget);
        await tester.scrollUntilVisible(
          find.text('0/8'),
          200,
          scrollable: find.byType(Scrollable).first,
        );
        await tester.tap(find.text('Continuar'));
        expect(continuar, 1);
        esperarAlvosDe44(tester);
        expect(tester.takeException(), isNull);
      },
    );
  }

  testWidgets('faltando, fotos 8/8, concluído no aparelho, moto e entrega', (
    tester,
  ) async {
    await montarCampo(
      tester,
      tela(faltando: const ['odômetro', 'as 8 fotos do veículo']),
    );
    expect(
      find.textContaining('Falta preencher para continuar:'),
      findsOneWidget,
    );
    expect(find.text('Obrigatório'), findsOneWidget);
    await montarCampo(tester, tela(tipo: 'motorcycle'));
    expect(find.text('Moto'), findsOneWidget);
    await montarCampo(
      tester,
      tela(
        fotos: List.filled(8, CampoFotoSituacao.noAparelho),
        concluido: '10:32',
      ),
    );
    expect(find.text('Checklist salvo no aparelho'), findsOneWidget);
    expect(find.text('Ver fila de envio'), findsOneWidget);
    await tester.scrollUntilVisible(
      find.text('8/8'),
      200,
      scrollable: find.byType(Scrollable).first,
    );
    await montarCampo(tester, tela(entrega: true));
    expect(find.text('Checklist de Entrega'), findsOneWidget);
  });

  testWidgets('folhas de marcar avaria e de tipo de veículo', (tester) async {
    TipoAvaria? escolhido;
    await montarCampo(
      tester,
      Scaffold(
        body: MarcarAvariaFolha(
          vista: 'left',
          tipo: null,
          onTipo: (t) => escolhido = t,
        ),
      ),
    );
    expect(find.text('Marcar avaria'), findsOneWidget);
    expect(
      tester
          .widget<FilledButton>(
            find.widgetWithText(FilledButton, 'Foto e salvar'),
          )
          .onPressed,
      isNull,
    );
    await tester.tap(find.text('Risco'));
    expect(escolhido, TipoAvaria.risco);
    await montarCampo(
      tester,
      const Scaffold(
        body: MarcarAvariaFolha(vista: 'left', tipo: TipoAvaria.risco),
      ),
    );
    expect(
      tester
          .widget<FilledButton>(
            find.widgetWithText(FilledButton, 'Foto e salvar'),
          )
          .onPressed,
      isNotNull,
    );
    String? tipo;
    await montarCampo(
      tester,
      Scaffold(
        body: SingleChildScrollView(
          child: TipoVeiculoFolha(tipo: 'sedan', onEscolher: (t) => tipo = t),
        ),
      ),
    );
    for (final nome in [
      'Carro',
      'Picape',
      'Van',
      'Caminhão',
      'Ônibus',
      'Moto',
    ]) {
      expect(find.text(nome), findsOneWidget);
    }
    await tester.tap(find.text('Moto'));
    expect(tipo, 'motorcycle');
  });

  testWidgets('estados do §7 e tela estreita', (tester) async {
    await montarCampo(tester, tela(s: CampoSituacao.carregando));
    expect(find.bySemanticsLabel('Carregando o checklist'), findsOneWidget);
    await montarCampo(tester, tela(s: CampoSituacao.erro));
    expect(find.text('Não foi possível abrir o checklist'), findsOneWidget);
    await montarCampo(tester, tela(s: CampoSituacao.semAcesso));
    expect(find.text('Acesso não permitido'), findsOneWidget);
    await montarCampo(tester, tela(s: CampoSituacao.offline));
    expect(find.textContaining('Sem conexão'), findsWidgets);
    await montarCampo(tester, tela(s: CampoSituacao.desatualizado));
    expect(
      find.textContaining('O modelo do checklist mudou na central.'),
      findsOneWidget,
    );
    await montarCampo(tester, tela(), largura: 360);
    expect(tester.takeException(), isNull);
  });
}
