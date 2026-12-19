import 'package:erp_techsolutions_mobile/features/campo/domain/campo_os.dart';
import 'package:erp_techsolutions_mobile/features/campo/ui/campo_kit.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

/// B-LEG-M10-07 — apoio dos testes das telas do app de campo.

const osExemplo = CampoOs(
  codigo: 'OS-2891',
  servico: 'Reboque · veículo avariado',
  cliente: 'Indústria Alfa',
  veiculo: CampoVeiculo(
    placa: 'ABC-1D**',
    tipo: 'Carro de passeio',
    modelo: 'VW Nivus 2023',
    cor: 'Prata',
  ),
  endereco: 'Av. Afonso Pena, 2000 — Centro',
  janela: '13/06 · 10:00–12:00',
  prioridade: 'Prioridade Alta',
  distancia: '1,2 km · 4 min',
  sla: 'Janela até 12:00 · 1h48 restante',
  contatoNome: 'Atendente da portaria',
  contatoPapel: 'Responsável no local',
  contatoTelefone: '(31) 4000-0000',
);

/// Os três temas pessoais do app (claro, escuro, alto contraste).
final temasCampo = <String, ThemeData Function()>{
  'claro': ErpMobileTheme.light,
  'escuro': ErpMobileTheme.dark,
  'alto contraste': ErpMobileTheme.highContrast,
};

/// Monta a tela num aparelho de [largura] × 812 com o tema dado.
Future<void> montarCampo(
  WidgetTester tester,
  Widget tela, {
  ThemeData? tema,
  double largura = 390,
}) async {
  tester.view.physicalSize = Size(largura, 812);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(
    MaterialApp(theme: tema ?? ErpMobileTheme.light(), home: tela),
  );
  await tester.pump();
}

/// Todo alvo tocável visível tem pelo menos 44 dp nos dois lados.
void esperarAlvosDe44(WidgetTester tester) {
  final finder = find.byWidgetPredicate(
    (w) => w is IconButton || w is FilledButton || w is OutlinedButton,
  );
  for (final e in finder.evaluate()) {
    final size = tester.getSize(find.byWidget(e.widget).first);
    expect(
      size.height,
      greaterThanOrEqualTo(campoAlvoMinimo - 0.01),
      reason: 'alvo ${e.widget.runtimeType} com ${size.height} dp',
    );
  }
}
