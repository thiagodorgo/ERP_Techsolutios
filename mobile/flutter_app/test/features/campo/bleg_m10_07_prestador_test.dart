import 'package:erp_techsolutions_mobile/shared/ui/campo_kit.dart';
import 'package:erp_techsolutions_mobile/features/campo/ui/prestador_telas.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'campo_test_support.dart';

/// B-LEG-M10-07 — Prestador: diagnóstico, execução, resumo e estoque do
/// técnico (maquete 2affb3ba aprovada em 18/12).
void main() {
  const equipamento = EquipamentoCliente(
    nome: 'Quadro elétrico trifásico',
    linha: 'Marca Beta · Linha 250A',
    placa: 'ABC1D23',
  );
  const materiais = [
    MaterialPrestador(
      nome: 'Fusível 20A',
      codigo: 'ELE-0031',
      quantidade: '4 un',
    ),
    MaterialPrestador(
      nome: 'Fita isolante',
      codigo: 'CON-0009',
      quantidade: '1 rolo',
    ),
  ];
  FilledButton botao(WidgetTester tester, String rotulo) =>
      tester.widget<FilledButton>(find.widgetWithText(FilledButton, rotulo));

  PrestadorDiagnosticoTela diag({
    String texto = '',
    CampoSituacao s = CampoSituacao.normal,
    ValueChanged<String>? onAvancar,
  }) => PrestadorDiagnosticoTela(
    codigoOs: 'OS-2891',
    cliente: 'Indústria Alfa',
    equipamento: equipamento,
    defeito: 'Disjuntor geral desarmando de forma intermitente sob carga.',
    diagnostico: texto,
    fotos: const [CampoFotoSituacao.enviada, CampoFotoSituacao.noAparelho],
    situacao: s,
    onAvancar: onAvancar,
  );

  for (final tema in temasCampo.entries) {
    testWidgets(
      'diagnóstico no tema ${tema.key}: "Avançar" trava até escrever',
      (tester) async {
        String? enviado;
        await montarCampo(
          tester,
          diag(onAvancar: (t) => enviado = t),
          tema: tema.value(),
        );
        expect(find.text('Atendimento'), findsWidgets);
        expect(find.text('Defeito relatado'), findsOneWidget);
        expect(find.text('Quadro elétrico trifásico'), findsOneWidget);
        expect(
          find.text('Descreva o diagnóstico em pelo menos 8 caracteres'),
          findsOneWidget,
        );
        expect(botao(tester, 'Ir para a execução').onPressed, isNull);
        await tester.enterText(
          find.byKey(const Key('prestador-diagnostico')),
          'Contator K1 carbonizado.',
        );
        await tester.pump();
        await tester.tap(find.text('Ir para a execução'));
        expect(enviado, 'Contator K1 carbonizado.');
        esperarAlvosDe44(tester);
        expect(tester.takeException(), isNull);
      },
    );
  }

  testWidgets('execução: material, sem material e "Adicionar"', (tester) async {
    var adicionar = 0;
    MaterialPrestador? tirado;
    await montarCampo(
      tester,
      PrestadorExecucaoTela(
        codigoOs: 'OS-2891',
        cliente: 'Indústria Alfa',
        servico: 'Troquei o contator K1.',
        materiais: materiais,
        onAdicionarMaterial: () => adicionar++,
        onTirarMaterial: (m) => tirado = m,
      ),
    );
    expect(find.text('Fusível 20A · 4 un'), findsOneWidget);
    expect(botao(tester, 'Revisar e concluir').onPressed, isNotNull);
    await tester.ensureVisible(
      find.byWidgetPredicate(
        (w) =>
            w is Semantics &&
            w.properties.label == 'Tirar Fita isolante da lista',
      ),
    );
    await tester.pumpAndSettle();
    await tester.tap(
      find.byWidgetPredicate(
        (w) =>
            w is Semantics &&
            w.properties.label == 'Tirar Fita isolante da lista',
      ),
    );
    expect(tirado, materiais[1]);
    await tester.tap(find.text('Adicionar').first);
    expect(adicionar, 1);
    await montarCampo(
      tester,
      PrestadorExecucaoTela(
        key: UniqueKey(),
        codigoOs: 'OS-2891',
        cliente: 'Indústria Alfa',
      ),
    );
    expect(find.text('Nenhum material lançado'), findsOneWidget);
    expect(
      find.text('Descreva o serviço executado para concluir'),
      findsOneWidget,
    );
  });

  testWidgets(
    'resumo: "Concluir" trava sem assinatura; a folha só salva com nome e traço',
    (tester) async {
      PrestadorResumoTela resumo(AssinaturaCliente? a) => PrestadorResumoTela(
        codigoOs: 'OS-2891',
        cliente: 'Indústria Alfa',
        equipamento: 'Quadro elétrico trifásico',
        avaliacao: 'Contator K1 carbonizado.',
        servico: 'Troquei o contator K1.',
        materiais: materiais,
        assinatura: a,
      );
      await montarCampo(tester, resumo(null));
      await tester.scrollUntilVisible(
        find.text('Adicionar assinatura do cliente'),
        200,
      );
      expect(find.text('Adicionar assinatura do cliente'), findsOneWidget);
      expect(
        find.text('Colete a assinatura do cliente para concluir'),
        findsOneWidget,
      );
      expect(botao(tester, 'Concluir').onPressed, isNull);

      AssinaturaCliente? salva;
      await montarCampo(
        tester,
        Scaffold(body: AssinaturaClienteFolha(onSalvar: (a) => salva = a)),
      );
      expect(botao(tester, 'Confirmar assinatura').onPressed, isNull);
      await tester.enterText(
        find.byKey(const Key('assinatura-nome')),
        'Responsável no local',
      );
      await tester.drag(
        find.bySemanticsLabel('Quadro para assinar, vazio'),
        const Offset(120, 20),
      );
      await tester.pump();
      await tester.tap(find.text('Confirmar assinatura'));
      expect(salva?.nome, 'Responsável no local');
      expect(salva?.tracos, isNotEmpty);

      await montarCampo(tester, resumo(salva));
      await tester.scrollUntilVisible(find.text('Responsável no local'), 200);
      expect(
        find.bySemanticsLabel(
          'Assinatura do cliente coletada: Responsável no local',
        ),
        findsOneWidget,
      );
      expect(botao(tester, 'Concluir').onPressed, isNotNull);
      // A assinatura não vai ao servidor: a tela diz isso.
      expect(find.text(avisoAssinaturaSoNaTela), findsOneWidget);
    },
  );

  testWidgets(
    'estoque do técnico: lista, escolhidas, busca sem resultado e viatura vazia',
    (tester) async {
      PecaEstoque? adicionada;
      await montarCampo(
        tester,
        EstoqueTecnicoTela(
          viatura: 'Van-01',
          pecas: const [
            PecaEstoque(nome: 'Fusível 20A', saldo: '24 un'),
            PecaEstoque(nome: 'Contatora 18A', saldo: '3 un'),
          ],
          onAdicionar: (p) => adicionada = p,
        ),
      );
      expect(find.text('Estoque do técnico'), findsOneWidget);
      expect(find.text('Van-01'), findsOneWidget);
      expect(
        find.widgetWithText(FilledButton, 'Selecione as peças'),
        findsOneWidget,
      );
      await tester.tap(find.byKey(const Key('stock-item-Fusível 20A')));
      await tester.pumpAndSettle();
      await tester.tap(find.bySemanticsLabel('Adicionar Fusível 20A'));
      expect(adicionada?.nome, 'Fusível 20A');
      await montarCampo(
        tester,
        const EstoqueTecnicoTela(
          viatura: 'Van-01',
          pecas: [
            PecaEstoque(nome: 'Fusível 20A', saldo: '24 un', selecionada: 2),
            PecaEstoque(nome: 'Contatora 18A', saldo: '3 un', selecionada: 1),
          ],
        ),
      );
      expect(find.text('Adicionar 3 peças à OS'), findsOneWidget);
      await montarCampo(
        tester,
        const EstoqueTecnicoTela(
          viatura: 'Van-01',
          pecas: [],
          busca: 'disjuntor 63A',
        ),
      );
      expect(find.text('Nenhuma peça encontrada'), findsOneWidget);
      await montarCampo(
        tester,
        const EstoqueTecnicoTela(viatura: 'Van-01', pecas: []),
      );
      expect(find.text('Sua viatura está sem peças'), findsOneWidget);
    },
  );

  testWidgets('estados do §7 e tela estreita', (tester) async {
    await montarCampo(tester, diag(s: CampoSituacao.carregando));
    expect(find.bySemanticsLabel('Carregando o atendimento'), findsOneWidget);
    await montarCampo(tester, diag(s: CampoSituacao.erro));
    expect(find.text('Tentar de novo'), findsOneWidget);
    await montarCampo(tester, diag(s: CampoSituacao.semAcesso));
    expect(find.text('Acesso não permitido'), findsOneWidget);
    await montarCampo(tester, diag(s: CampoSituacao.offline, texto: 'ok'));
    expect(find.textContaining('Sem conexão'), findsWidgets);
    await montarCampo(tester, diag(s: CampoSituacao.fila));
    expect(find.text('Ver fila de envio'), findsOneWidget);
    await montarCampo(tester, diag(s: CampoSituacao.desatualizado));
    expect(find.textContaining('pode ter mudado'), findsWidgets);
    await montarCampo(
      tester,
      const EstoqueTecnicoTela(
        viatura: 'Van-01',
        pecas: [],
        situacao: CampoSituacao.carregando,
      ),
    );
    expect(
      find.bySemanticsLabel('Carregando o estoque da viatura'),
      findsOneWidget,
    );
    await montarCampo(
      tester,
      diag(texto: 'Contator K1 carbonizado.'),
      largura: 360,
    );
    expect(tester.takeException(), isNull);
  });
}
