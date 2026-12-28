import 'package:erp_techsolutions_mobile/features/campo/ui/campo_kit.dart';
import 'package:erp_techsolutions_mobile/features/campo/ui/evidencia_assinatura_telas.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'campo_test_support.dart';

/// B-LEG-M10-07 — Registro de evidência e assinatura deitada (maquete
/// 37d335d8 aprovada em 18/12).
void main() {
  const arquivos = [
    ArquivoEvidencia(
      titulo: 'Foto · antes do serviço',
      detalhe: '09:12 · 2,4 MB · JPEG',
      envio: EnvioEvidencia.armazenado,
    ),
    ArquivoEvidencia(
      titulo: 'Foto · placa do equipamento',
      detalhe: '09:14 · 1,8 MB · JPEG',
      envio: EnvioEvidencia.enviando,
      progresso: 0.6,
    ),
    ArquivoEvidencia(
      titulo: 'Foto · etiqueta de série',
      detalhe: 'salvo 09:15 · aguardando conexão',
      envio: EnvioEvidencia.noAparelho,
    ),
    ArquivoEvidencia(
      titulo: 'Documento · termo de aceite',
      detalhe: 'leitura automática falhou',
      envio: EnvioEvidencia.falha,
      documento: true,
    ),
  ];
  RegistroEvidenciaTela tela({
    CampoSituacao s = CampoSituacao.normal,
    bool vazio = false,
    bool semCamera = false,
    ValueChanged<ArquivoEvidencia>? onReenviar,
    VoidCallback? onAssinar,
  }) => RegistroEvidenciaTela(
    codigoOs: 'OS-2891',
    equipamento: 'Split 12.000 BTUs',
    tipoServico: 'Manutenção',
    fotoAntes: vazio ? null : '09:12',
    arquivos: vazio ? const [] : arquivos,
    semCamera: semCamera,
    situacao: s,
    onReenviar: onReenviar,
    onColetarAssinatura: onAssinar,
  );

  for (final tema in temasCampo.entries) {
    testWidgets(
      'evidência no tema ${tema.key}: selos de envio, Reenviar e "Coletar assinatura"',
      (tester) async {
        ArquivoEvidencia? reenviado;
        var assinar = 0;
        await montarCampo(
          tester,
          tela(onReenviar: (a) => reenviado = a, onAssinar: () => assinar++),
          tema: tema.value(),
        );
        expect(find.text('Registro de Evidência'), findsOneWidget);
        expect(find.text('Antes'), findsOneWidget);
        expect(find.text('1 de 4 protegidas'), findsOneWidget);
        await tester.scrollUntilVisible(find.text('Falha na leitura'), 200);
        expect(find.text('Armazenado'), findsOneWidget);
        expect(find.text('Salvo no aparelho'), findsOneWidget);
        final reenviar = find.text('Reenviar');
        await Scrollable.ensureVisible(
          tester.element(reenviar),
          alignment: 0.5,
        );
        await tester.pump();
        await tester.tap(reenviar.hitTestable());
        expect(reenviado, arquivos[3]);
        await tester.tap(find.text('Coletar assinatura'));
        expect(assinar, 1);
        esperarAlvosDe44(tester);
        expect(tester.takeException(), isNull);
      },
    );
  }

  testWidgets('evidência: vazio, sem câmera e estados do §7', (tester) async {
    await montarCampo(tester, tela(vazio: true));
    expect(find.text('Nenhuma evidência ainda'), findsOneWidget);
    await montarCampo(tester, tela(semCamera: true));
    expect(
      find.textContaining('O app não tem acesso à câmera.'),
      findsOneWidget,
    );
    await montarCampo(tester, tela(s: CampoSituacao.carregando));
    expect(find.bySemanticsLabel('Carregando as evidências'), findsOneWidget);
    await montarCampo(tester, tela(s: CampoSituacao.erro));
    expect(
      find.text('Não foi possível carregar as evidências'),
      findsOneWidget,
    );
    await montarCampo(tester, tela(s: CampoSituacao.semAcesso));
    expect(find.text('Acesso não permitido'), findsOneWidget);
    await montarCampo(tester, tela(s: CampoSituacao.offline));
    expect(find.textContaining('Sem conexão'), findsWidgets);
    await montarCampo(tester, tela(s: CampoSituacao.desatualizado));
    expect(find.textContaining('Pode haver evidência nova'), findsOneWidget);
    await montarCampo(tester, tela(), largura: 360);
    expect(tester.takeException(), isNull);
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
