import 'package:erp_techsolutions_mobile/features/campo/ui/atendimento_concluido_tela.dart';
import 'package:erp_techsolutions_mobile/features/campo/ui/campo_kit.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';

import '../../capturas/captura_helper.dart';

/// B-APP-ACERTOS — a 360 dp com letra 130%: a foto tirada diz o que é e o
/// resumo diz quantas fotos ficaram.
Future<void> _montar(WidgetTester t, Widget tela) async {
  fixarTela(t, const Size(360, 780));
  await t.runAsync(() async {
    await loadRoboto();
    await loadMaterialIcons();
  });
  t.platformDispatcher.textScaleFactorTestValue = 1.3;
  addTearDown(t.platformDispatcher.clearTextScaleFactorTestValue);
  await t.pumpWidget(
    RepaintBoundary(
      key: capturaKey,
      child: MaterialApp(theme: temaDe(AppThemeMode.light), home: tela),
    ),
  );
  await t.pump();
}

AtendimentoConcluidoTela _tela(int? fotos) => AtendimentoConcluidoTela(
  // O resumo que conta as fotos ("3 fotos") é o do guincho; o do prestador
  // (d14mbp) fala a assinatura volátil e não enumera as fotos.
  tipo: TipoAtendimento.guincho,
  codigoOs: 'OS-2891',
  servico: 'Manutenção',
  cliente: 'Indústria Alfa',
  situacao: CampoSituacao.offline,
  minutosAtualizado: null,
  fotos: fotos,
);

void main() {
  testWidgets('foto já tirada mostra o rótulo', (t) async {
    await _montar(
      t,
      const Scaffold(
        body: Wrap(
          spacing: 8,
          children: [
            CampoFoto(rotulo: 'Foto 1', situacao: CampoFotoSituacao.noAparelho),
            CampoFoto(rotulo: 'Foto 2', situacao: CampoFotoSituacao.enviada),
            CampoFoto(
              rotulo: 'Adicionar foto',
              situacao: CampoFotoSituacao.adicionar,
            ),
          ],
        ),
      ),
    );
    expect(find.text('Foto 1'), findsOneWidget);
    expect(find.text('Foto 2'), findsOneWidget);
    for (final etiqueta in ['No aparelho', 'Enviada']) {
      final paragrafo = t.renderObject<RenderParagraph>(find.text(etiqueta));
      expect(paragrafo.didExceedMaxLines, isFalse, reason: etiqueta);
    }
    expect(t.takeException(), isNull);
    await capturar(t, 'fotos-com-titulo-360-130');
  });

  for (final caso in <int?, String>{
    3: 'A conclusão, 3 fotos e a assinatura ficam',
    1: 'A conclusão, 1 foto e a assinatura ficam',
    0: 'A conclusão e a assinatura ficam',
    null: 'A conclusão, as fotos e a assinatura ficam',
  }.entries) {
    testWidgets('resumo sem internet com ${caso.key} fotos', (t) async {
      await _montar(t, _tela(caso.key));
      expect(find.textContaining(caso.value), findsOneWidget);
      expect(t.takeException(), isNull);
      await capturar(t, 'resumo-${caso.key}-fotos-360-130');
    });
  }
}
