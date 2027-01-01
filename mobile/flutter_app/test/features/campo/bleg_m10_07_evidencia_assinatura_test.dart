import 'package:erp_techsolutions_mobile/shared/ui/campo_kit.dart';
import 'package:erp_techsolutions_mobile/features/campo/ui/evidencia_assinatura_telas.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'campo_test_support.dart';

/// B-LEG-M10-07 — Registro de evidência e assinatura deitada (maquete
/// 37d335d8 aprovada em 18/12).
void main() {
  testWidgets(
    'erro na confirmação mantém o desenho aberto para tentar de novo',
    (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          home: AssinaturaPaisagemTela(
            tracosIniciais: '10,10 30,25',
            onConfirmar: (_) async => throw StateError('Falha ao gravar'),
          ),
        ),
      );
      await tester.tap(find.text('Confirmar assinatura'));
      await tester.pumpAndSettle();
      expect(
        find.text('Não foi possível confirmar a assinatura.'),
        findsOneWidget,
      );
      expect(
        find.bySemanticsLabel('Quadro com a assinatura do cliente'),
        findsOneWidget,
      );
      expect(
        tester
            .widget<FilledButton>(
              find.widgetWithText(FilledButton, 'Confirmar assinatura'),
            )
            .onPressed,
        isNotNull,
      );
    },
  );

  const rascunho = ArquivoEvidencia(
    id: 'foto-1',
    titulo: 'Foto da etiqueta',
    envio: EnvioEvidencia.rascunho,
  );
  const recusado = ArquivoEvidencia(
    id: 'documento-2',
    titulo: 'Termo de aceite',
    descricao: 'Termo entregue na portaria.',
    envio: EnvioEvidencia.falha,
    documento: true,
  );

  for (final tema in temasCampo.entries) {
    testWidgets(
      'evidência avulsa com descrição obrigatória no tema ${tema.key}',
      (tester) async {
        var anexos = 0;
        String? reenviado;
        (String, String)? salvo;
        await montarCampo(
          tester,
          RegistroEvidenciaTela(
            codigoOs: 'OS-2891',
            arquivos: const [rascunho, recusado],
            onAnexar: () => anexos++,
            onReenviar: (arquivo) => reenviado = arquivo.id,
            onSalvarDescricao: (id, texto) async {
              salvo = (id, texto);
            },
          ),
          tema: tema.value(),
          largura: 360,
        );
        final anexar = find.widgetWithText(FilledButton, 'Anexar');
        expect(anexar, findsOneWidget);
        expect(find.text('Fotos e documentos'), findsOneWidget);
        expect(find.byType(CampoLinhaAtualizacao), findsNothing);
        expect(tester.getSize(anexar).height, greaterThanOrEqualTo(48));
        await tester.tap(anexar);
        expect(anexos, 1);
        expect(find.text('Antes'), findsNothing);
        expect(find.text('Durante'), findsNothing);
        expect(find.text('Depois'), findsNothing);
        expect(find.text('Coletar assinatura'), findsNothing);
        expect(find.widgetWithText(OutlinedButton, 'Rascunho'), findsNothing);
        expect(find.text('Falha no envio'), findsOneWidget);
        await tester.tap(find.text('Reenviar'));
        expect(reenviado, recusado.id);

        await tester.tap(find.text('Rascunho'));
        await tester.pumpAndSettle();
        final salvar = find.widgetWithText(FilledButton, 'Salvar');
        await tester.tap(salvar);
        await tester.pumpAndSettle();
        expect(find.text('Escreva a descrição'), findsOneWidget);
        expect(salvo, isNull);
        await tester.enterText(
          find.byType(TextFormField),
          '  Etiqueta do bem.  ',
        );
        await tester.tap(salvar);
        await tester.pumpAndSettle();
        expect(salvo, (rascunho.id, 'Etiqueta do bem.'));
        expect(tester.takeException(), isNull);
      },
    );
  }

  testWidgets('evidência avulsa: vazio, carregando, erro e sem acesso', (
    tester,
  ) async {
    for (final (situacao, texto) in [
      (CampoSituacao.normal, 'Nada anexado'),
      (CampoSituacao.carregando, 'Carregando as evidências'),
      (CampoSituacao.erro, 'Não foi possível carregar as evidências'),
      (CampoSituacao.semAcesso, 'Acesso não permitido'),
    ]) {
      await montarCampo(
        tester,
        RegistroEvidenciaTela(
          codigoOs: 'OS-2891',
          arquivos: const [],
          situacao: situacao,
        ),
      );
      expect(
        situacao == CampoSituacao.carregando
            ? find.bySemanticsLabel(texto)
            : find.text(texto),
        findsOneWidget,
      );
    }
  });

  Future<void> deitado(WidgetTester tester, Widget w, {ThemeData? tema}) async {
    tester.view.physicalSize = const Size(812, 390);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(MaterialApp(theme: tema, home: w));
    await tester.pump();
  }

  for (final tema in temasCampo.entries) {
    testWidgets(
      'assinatura deitada no tema ${tema.key}: "Confirmar" só com traço',
      (tester) async {
        String? tracos;
        await deitado(
          tester,
          AssinaturaPaisagemTela(onConfirmar: (t) => tracos = t),
          tema: tema.value(),
        );
        expect(find.text('Assine no quadro'), findsOneWidget);
        FilledButton confirmar() => tester.widget<FilledButton>(
          find.widgetWithText(FilledButton, 'Confirmar assinatura'),
        );
        expect(confirmar().onPressed, isNull);
        await tester.drag(
          find.bySemanticsLabel('Quadro de assinatura vazio'),
          const Offset(200, 30),
        );
        await tester.pump();
        expect(confirmar().onPressed, isNotNull);
        await tester.tap(find.text('Confirmar assinatura'));
        expect(tracos, isNotEmpty);
        await tester.tap(find.text('Limpar'));
        await tester.pump();
        expect(confirmar().onPressed, isNull);
        esperarAlvosDe44(tester);
        expect(tester.takeException(), isNull);
      },
    );
  }

  testWidgets('cliente ausente pede o motivo; sem acesso e sem conexão', (
    tester,
  ) async {
    String? motivo;
    await deitado(
      tester,
      AssinaturaPaisagemTela(onRegistrarAusencia: (m) => motivo = m),
    );
    await tester.tap(find.text('Cliente ausente'));
    await tester.pump();
    FilledButton registrar() => tester.widget<FilledButton>(
      find.widgetWithText(FilledButton, 'Registrar ausência'),
    );
    expect(registrar().onPressed, isNull);
    await tester.enterText(
      find.byKey(const Key('assinatura-ausente-motivo')),
      'Portaria fechada',
    );
    await tester.pump();
    await tester.tap(find.text('Registrar ausência'));
    expect(motivo, 'Portaria fechada');
    expect(find.text('Voltar a assinar'), findsOneWidget);
    await deitado(
      tester,
      const AssinaturaPaisagemTela(situacao: CampoSituacao.semAcesso),
    );
    expect(
      find.text('Seu perfil não pode colher assinatura nesta OS.'),
      findsOneWidget,
    );
    await deitado(
      tester,
      const AssinaturaPaisagemTela(situacao: CampoSituacao.offline),
    );
    expect(find.text('Sem conexão: fica no aparelho'), findsOneWidget);
  });
}
