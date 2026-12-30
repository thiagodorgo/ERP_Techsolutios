import 'dart:async';
import 'dart:io';

import 'package:erp_techsolutions_mobile/features/campo/ui/evidencia_assinatura_telas.dart';
import 'package:erp_techsolutions_mobile/features/campo/ui/revisar_leitura_recibo_tela.dart';
import 'package:erp_techsolutions_mobile/features/campo/ui/prestador_telas.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'captura_helper.dart';

void main() {
  final skip = capturasDir == null;
  const fotoRecibo = String.fromEnvironment('ERP_CAPTURA_FOTO_RECIBO');
  final fotoExemplo = fotoRecibo.isEmpty ? null : FileImage(File(fotoRecibo));
  setUpAll(() async {
    if (skip) return;
    await loadRoboto();
    await loadMaterialIcons();
    if (fotoExemplo != null) {
      final stream = fotoExemplo.resolve(ImageConfiguration.empty);
      final carregada = Completer<void>();
      final listener = ImageStreamListener((imagem, _) {
        imagem.dispose();
        carregada.complete();
      }, onError: (erro, pilha) => carregada.completeError(erro, pilha));
      stream.addListener(listener);
      try {
        await carregada.future.timeout(const Duration(seconds: 15));
      } finally {
        stream.removeListener(listener);
      }
    }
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
            onCarregarDescricao: (_) async =>
                'Etiqueta da unidade fotografada.',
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
              PecaEstoque(
                nome: 'Fusível de proteção',
                saldo: '12 un',
                codigo: 'ELE-0214',
                disponivel: 12,
              ),
              PecaEstoque(
                nome: 'Conector de pressão',
                saldo: '8 un',
                codigo: 'ELE-0330',
                disponivel: 8,
              ),
              PecaEstoque(
                nome: 'Relé auxiliar',
                saldo: '3 un',
                codigo: 'ELE-0452',
                disponivel: 3,
              ),
            ],
          ),
        ),
        (
          'assinatura',
          AssinaturaPaisagemTela(
            tracosIniciais:
                '230,100 240,84 251,70 260,79 255,98 248,108;'
                '253,101 270,92 282,80 286,84 279,96 289,100 311,87 327,90;'
                '230,120 271,111 314,106 348,103',
            onConfirmar: (_) {},
          ),
        ),
        (
          'recibo',
          RevisarLeituraReciboTela(
            leitura: LeituraRecibo.lida,
            titulo: 'Revisar comprovante',
            subtitulo: 'Comprovante da despesa',
            valor: const CampoLido(valor: '84,90'),
            data: const CampoLido(valor: '29/12/2026'),
            estabelecimento: const CampoLido(valor: '99 Cents Only Stores'),
            foto: fotoExemplo,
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
          if (nome == 'estoque' && size.width == 390) {
            for (final peca in (tela as EstoqueTecnicoTela).pecas) {
              expect(find.text(peca.nome), findsOneWidget);
            }
          }
          if (nome == 'estoque' && size.width != 390) {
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
          if (nome == 'evidencia' && size.width == 390) {
            await tester.tap(find.text('Foto da etiqueta'));
            await tester.pumpAndSettle();
            expect(
              find.text('Etiqueta da unidade fotografada.'),
              findsOneWidget,
            );
            await capturar(
              tester,
              'eapadrao-2812-evidencia-descricao-${modo.name}-390',
              pixelRatio: 1,
            );
            expect(tester.takeException(), isNull);
          }
        });
      }
    }
  }
}
