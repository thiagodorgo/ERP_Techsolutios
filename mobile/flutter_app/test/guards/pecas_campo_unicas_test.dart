// T-15 — as peças do campo moram só na biblioteca comum (`shared/ui`), a cor
// delas sai só de `PsCores`, e nenhum nome de peça se repete.
import 'dart:io';

import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:erp_techsolutions_mobile/shared/theme/ps_cores.dart';
import 'package:erp_techsolutions_mobile/shared/ui/campo_kit.dart';
import 'package:erp_techsolutions_mobile/shared/ui/ps_componentes.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

const _kit = 'lib/shared/ui/campo_kit.dart';
const _atalho = 'lib/features/campo/ui/campo_kit.dart';

final _classe = RegExp(
  r'^(?:abstract |final |sealed |base )?(?:class|enum) ([A-Za-z]\w*)',
  multiLine: true,
);

/// Todo `.dart` de `lib/`, com o caminho em barras normais.
Map<String, String> _fontes() => {
  for (final f in Directory('lib').listSync(recursive: true).whereType<File>())
    if (f.path.endsWith('.dart'))
      f.path.replaceAll(r'\', '/'): f.readAsStringSync(),
};

/// O que fere a regra: cor do `ColorScheme` ou solta no kit, classe declarada
/// no atalho antigo, e peça pública declarada em dois arquivos.
List<String> ferem(Map<String, String> fontes) {
  final achados = <String>[];
  final kit = fontes[_kit] ?? '';
  if (kit.isEmpty) achados.add('$_kit não existe');
  for (final proibido in ['colorScheme', 'Color(0x', 'Colors.']) {
    if (kit.contains(proibido)) achados.add('$_kit usa $proibido');
  }
  if (fontes.containsKey(_atalho)) {
    achados.add('$_atalho reexporta o kit');
  }
  final pecas = {
    for (final m in _classe.allMatches(kit)) m[1]!,
    for (final e in fontes.entries)
      if (e.key.startsWith('lib/shared/ui/'))
        for (final m in _classe.allMatches(e.value)) m[1]!,
  };
  for (final e in fontes.entries) {
    if (e.key.startsWith('lib/shared/ui/')) continue;
    for (final m in _classe.allMatches(e.value)) {
      if (pecas.contains(m[1])) achados.add('${e.key} repete ${m[1]}');
    }
  }
  return achados;
}

/// O tom de estado do `ColorScheme`: fora do tema, a cor sai de `PsCores`, que
/// sabe a letra certa sobre cada fundo (CA-15 do B-PADRAO-MOBILE).
final _tomDoEsquema = RegExp(
  r'\.(?:error|onError|errorContainer|onErrorContainer|tertiary|onTertiary|'
  r'tertiaryContainer|onTertiaryContainer)\b',
);

List<String> tonsForaDePsCores(Map<String, String> fontes) => [
  for (final e in fontes.entries)
    if (!e.key.startsWith('lib/shared/theme/') &&
        (e.value.contains('colorScheme') || e.value.contains('ColorScheme')))
      for (final (i, linha) in e.value.split('\n').indexed)
        if (_tomDoEsquema.hasMatch(linha) &&
            RegExp(r'(?:\bcs|[sS]cheme)\s*\.').hasMatch(linha))
          '${e.key}:${i + 1}',
];

void main() {
  test('tom de estado sai de PsCores, nunca do ColorScheme', () {
    expect(tonsForaDePsCores(_fontes()), isEmpty);
    expect(
      tonsForaDePsCores({
        'lib/features/x.dart': 'final a = 1;\nTheme.of(c).colorScheme.error;',
        'lib/shared/theme/y.dart': 'colorScheme.error',
      }),
      ['lib/features/x.dart:2'],
    );
  });

  test('uma peça, um lugar, cor só por PsCores', () {
    expect(ferem(_fontes()), isEmpty);
  });

  for (final (nome, tema, cores) in [
    ('claro', ErpMobileTheme.light(), PsCores.claro),
    ('escuro', ErpMobileTheme.dark(), PsCores.escuro),
    (
      'alto contraste',
      ErpMobileTheme.highContrast(),
      PsCores.altoContrasteCores,
    ),
  ]) {
    testWidgets('o botão principal de campo passa pelo kit comum em $nome', (
      tester,
    ) async {
      var toques = 0;
      await tester.pumpWidget(
        MaterialApp(
          theme: tema,
          home: Scaffold(
            body: MediaQuery(
              data: MediaQueryData(textScaler: TextScaler.linear(2)),
              child: CampoBotaoPrincipal(
                rotulo: 'Confirmar o registro da evidência',
                icone: Icons.check,
                onPressed: () => toques++,
              ),
            ),
          ),
        ),
      );
      final botao = find.widgetWithText(
        PsPrimaryButton,
        'Confirmar o registro da evidência',
      );
      expect(botao, findsOneWidget);
      expect(tester.getSize(botao).height, greaterThanOrEqualTo(52));
      await tester.tap(botao);
      expect(toques, 1);
      expect(tester.takeException(), isNull);
    });

    testWidgets('os selos usam o tom semântico do tema $nome', (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          theme: tema,
          home: Builder(
            builder: (context) {
              for (final (tom, frente, fundo) in [
                (CampoTom.sucesso, cores.sucesso, cores.sucessoFundo),
                (CampoTom.atencao, cores.atencao, cores.atencaoFundo),
                (CampoTom.pendente, cores.pendente, cores.pendenteFundo),
              ]) {
                final selo = campoTom(context, tom);
                expect(selo.fundo, fundo);
                expect(selo.frente, cores.textoSobreEstado(frente));
              }
              return const SizedBox.shrink();
            },
          ),
        ),
      );
    });
  }

  test('controle: a guarda enxerga a cor solta e a peça repetida', () {
    final fontes = _fontes();
    fontes[_kit] = '${fontes[_kit]}\nfinal x = Theme.of(c).colorScheme;';
    fontes['lib/features/x.dart'] = 'class CampoFaixa {}';
    expect(ferem(fontes), [
      '$_kit usa colorScheme',
      'lib/features/x.dart repete CampoFaixa',
    ]);
  });
}
