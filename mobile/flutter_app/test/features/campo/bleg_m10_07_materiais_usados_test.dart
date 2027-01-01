import 'package:erp_techsolutions_mobile/shared/ui/campo_kit.dart';
import 'package:erp_techsolutions_mobile/features/campo/ui/materiais_usados_tela.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'campo_test_support.dart';

/// B-LEG-M10-07 — Materiais usados (maquete 2affb3ba aprovada em 18/12).
void main() {
  const cinta = MaterialUsado(
    nome: 'Cinta de amarração',
    codigo: 'MAT-0142',
    quantidade: 2,
    unidade: 'un',
    envio: MaterialEnvio.sincronizado,
    estoqueDisponivel: 6,
  );
  const lacre = MaterialUsado(
    nome: 'Lacre numerado',
    codigo: 'MAT-0210',
    quantidade: 1,
    unidade: 'un',
    envio: MaterialEnvio.pendente,
    estoqueDisponivel: 10,
  );
  MateriaisUsadosTela tela({
    List<MaterialUsado> m = const [cinta, lacre],
    CampoSituacao s = CampoSituacao.normal,
    ValueChanged<MaterialUsado>? onRemover,
    VoidCallback? onConfirmar,
  }) => MateriaisUsadosTela(
    codigoOs: 'OS-2891',
    cliente: 'Indústria Alfa',
    viatura: 'Viatura 07',
    materiais: m,
    situacao: s,
    onRemover: onRemover,
    onConfirmar: onConfirmar,
  );

  for (final tema in temasCampo.entries) {
    testWidgets(
      'no tema ${tema.key}: indicadores, cartões e "Confirmar consumo"',
      (tester) async {
        var confirmou = 0;
        MaterialUsado? removido;
        await montarCampo(
          tester,
          tela(onRemover: (m) => removido = m, onConfirmar: () => confirmou++),
          tema: tema.value(),
        );
        expect(find.text('Materiais usados'), findsOneWidget);
        expect(find.text('OS-2891 · Indústria Alfa'), findsOneWidget);
        expect(find.text('Materiais'), findsOneWidget);
        expect(find.text('Impacto est.'), findsNothing);
        expect(find.text('Cinta de amarração'), findsOneWidget);
        expect(find.text('Enviado'), findsOneWidget);
        expect(find.text('Pendente'), findsOneWidget);
        await tester.ensureVisible(
          find.widgetWithText(OutlinedButton, 'Remover').last,
        );
        await tester.pumpAndSettle();
        await tester.tap(find.bySemanticsLabel('Remover Lacre numerado'));
        expect(removido, lacre);
        await tester.tap(find.text('Confirmar consumo'));
        expect(confirmou, 1);
        esperarAlvosDe44(tester);
        expect(tester.takeException(), isNull);
      },
    );
  }

  testWidgets('quantidade acima do estoque trava o "Confirmar consumo"', (
    tester,
  ) async {
    const demais = MaterialUsado(
      nome: 'Cinta de amarração',
      codigo: 'MAT-0142',
      quantidade: 8,
      unidade: 'un',
      envio: MaterialEnvio.noAparelho,
      estoqueDisponivel: 6,
    );
    await montarCampo(tester, tela(m: const [demais]));
    expect(
      find.text('Só há 6 un na Viatura 07. Ajuste a quantidade.'),
      findsOneWidget,
    );
    final b = tester.widget<FilledButton>(
      find.widgetWithText(FilledButton, 'Confirmar consumo'),
    );
    expect(b.onPressed, isNull);
  });

  testWidgets('vazio e folhas de editar e remover', (tester) async {
    await montarCampo(tester, tela(m: const []));
    expect(find.text('Nenhum material'), findsOneWidget);
    expect(find.text('Adicionar material'), findsOneWidget);
    await montarCampo(
      tester,
      const Scaffold(
        body: EditarQuantidadeFolha(
          material: cinta,
          viatura: 'Viatura 07',
          quantidade: 2,
        ),
      ),
    );
    expect(find.text('Salvar'), findsOneWidget);
    expect(find.text('2 un'), findsOneWidget);
    await montarCampo(
      tester,
      const Scaffold(
        body: RemoverMaterialFolha(material: cinta, viatura: 'Viatura 07'),
      ),
    );
    expect(find.text('Remover Cinta de amarração?'), findsOneWidget);
  });

  testWidgets('estados do §7 e tela estreita', (tester) async {
    await montarCampo(tester, tela(s: CampoSituacao.carregando));
    expect(find.bySemanticsLabel('Carregando os materiais'), findsOneWidget);
    await montarCampo(tester, tela(s: CampoSituacao.erro));
    expect(find.text('Tentar de novo'), findsOneWidget);
    await montarCampo(tester, tela(s: CampoSituacao.semAcesso));
    expect(find.text('Acesso não permitido'), findsOneWidget);
    await montarCampo(tester, tela(s: CampoSituacao.offline));
    expect(find.textContaining('Sem conexão'), findsWidgets);
    await montarCampo(tester, tela(s: CampoSituacao.fila));
    expect(find.text('Ver fila de envio'), findsOneWidget);
    await montarCampo(tester, tela(s: CampoSituacao.desatualizado));
    expect(
      find.textContaining('O estoque da Viatura 07 pode ter mudado'),
      findsOneWidget,
    );
    await montarCampo(tester, tela(), largura: 360);
    expect(tester.takeException(), isNull);
  });
}
