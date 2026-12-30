// T-15 — as peças do campo moram só na biblioteca comum (`shared/ui`), a cor
// delas sai só de `PsCores`, e nenhum nome de peça se repete.
import 'dart:io';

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
  if (_classe.hasMatch(fontes[_atalho] ?? '')) {
    achados.add('$_atalho declara peça');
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

void main() {
  test('uma peça, um lugar, cor só por PsCores', () {
    expect(ferem(_fontes()), isEmpty);
  });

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
