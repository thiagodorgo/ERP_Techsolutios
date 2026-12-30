import 'package:erp_techsolutions_mobile/features/campo/ui/evidencia_assinatura_telas.dart';
import 'package:erp_techsolutions_mobile/features/campo/ui/revisar_leitura_recibo_tela.dart';
import 'package:erp_techsolutions_mobile/features/campo/ui/prestador_telas.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'captura_helper.dart';

void main() {
  final skip = capturasDir == null;
  setUpAll(() async {
    if (skip) return;
    await loadRoboto();
    await loadMaterialIcons();
  });

  for (final modo in AppThemeMode.values) {
    for (final (size, escala) in [
      (const Size(390, 812), 1.0),
      (const Size(360, 800), 2.0),
    ]) {
      for (final (nome, tela) in [
        (
          'evidencia',
          RegistroEvidenciaTela(
            codigoOs: 'OS-2891',
            arquivos: const [
              ArquivoEvidencia(
                id: 'foto-1',
                titulo: 'Foto da etiqueta',
                envio: EnvioEvidencia.rascunho,
              ),
              ArquivoEvidencia(
                id: 'foto-2',
                titulo: 'Foto do painel',
                descricao: 'Etiqueta do equipamento no painel de controle.',
                envio: EnvioEvidencia.armazenado,
              ),
              ArquivoEvidencia(
                id: 'foto-3',
                titulo: 'Foto do lacre',
                descricao: 'Lacre de segurança na entrada da unidade.',
                envio: EnvioEvidencia.falha,
              ),
            ],
            minutosDesdeAtualizacao: 0,
            onVoltar: () {},
            onAnexar: () {},
            onReenviar: (_) {},
            onSalvarDescricao: (_, _) async {},
          ),
        ),
        (
          'estoque',
          const EstoqueTecnicoTela(
            viatura: 'Unidade 03',
            responsavel: 'Técnico de plantão',
            pecas: [
              PecaEstoque(
                nome: 'Disjuntor tripolar',
                saldo: '6 un',
                codigo: 'ELE-0102',
                disponivel: 6,
              ),
            ],
          ),
        ),
        ('assinatura', AssinaturaPaisagemTela(onConfirmar: (_) {})),
        (
          'recibo',
          RevisarLeituraReciboTela(
            leitura: LeituraRecibo.lida,
            titulo: 'Revisar comprovante',
            subtitulo: 'Comprovante da despesa',
            valor: const CampoLido(valor: '84,90'),
            data: const CampoLido(valor: '29/12/2026'),
            estabelecimento: const CampoLido(valor: 'Posto Central'),
            onConcluir: (_, _, _) {},
          ),
        ),
      ]) {
        testWidgets('$nome-${modo.name}-${size.width.toInt()}', skip: skip, (
          tester,
        ) async {
          fixarTela(tester, size);
          await tester.pumpWidget(
            RepaintBoundary(
              key: capturaKey,
              child: MaterialApp(
                debugShowCheckedModeBanner: false,
                theme: temaDe(modo),
                builder: (context, child) => MediaQuery(
                  data: MediaQuery.of(
                    context,
                  ).copyWith(textScaler: TextScaler.linear(escala)),
                  child: child!,
                ),
                home: tela,
              ),
            ),
          );
          await tester.pumpAndSettle();
          if (nome == 'assinatura') {
            expect(
              find.descendant(
                of: find.byType(AssinaturaPaisagemTela),
                matching: find.byWidgetPredicate(
                  (widget) => widget is RotatedBox && widget.quarterTurns == 1,
                ),
              ),
              findsOneWidget,
            );
          }
          if (nome == 'recibo' || nome == 'estoque') {
            expect(find.textContaining('Atualizado há'), findsNothing);
          }
          if (nome == 'estoque') {
            await tester.tap(find.text('Disjuntor tripolar'));
            await tester.pumpAndSettle();
            final codigo = find.text('ELE-0102').last;
            await tester.ensureVisible(codigo);
            await tester.pumpAndSettle();
            expect(find.text('CÓDIGO'), findsOneWidget);
            expect(tester.widget<Text>(codigo).maxLines, isNull);
          }
          await capturar(
            tester,
            'eapadrao-2812-$nome-${modo.name}-${size.width.toInt()}',
            pixelRatio: 1,
          );
          expect(tester.takeException(), isNull);
        });
      }
    }
  }
}
