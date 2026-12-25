// B-MARCA-SO-PATIO-SUL (devmarca-ms2-1950 · D-DONO-2312-APP-MARCA-PATIO-SUL) —
// guarda da marca: a marca antiga "TechSolutions" não pode voltar em `lib/`
// (qualquer arquivo Dart) nem nos dois manifestos (Android e iOS). A marca
// vive em lib/shared/brand/patiosul_brand.dart, e o nome das telas/manifestos
// sai de lá; este teste prende a remoção da marca antiga.
//
// O identificador do pacote (pubspec `name:`, applicationId/namespace do
// Android) NÃO está no escopo desta guarda: ele não muda nesta rodada.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

/// Nacho da marca antiga, em qualquer caixa (casa "Techsolutions", "techsolution", etc.).
const _marcaAntiga = 'techsolution';

List<String> _alvos() {
  final alvos = <String>[];
  for (final f in Directory('lib').listSync(recursive: true)) {
    if (f is File && f.path.endsWith('.dart')) alvos.add(f.path);
  }
  alvos.add('android/app/src/main/AndroidManifest.xml');
  alvos.add('ios/Runner/Info.plist');
  return alvos;
}

void main() {
  test(
    'a marca antiga "TechSolutions" não aparece em lib/ nem nos manifestos',
    () {
      final violacoes = <String>[];
      for (final caminho in _alvos()) {
        final texto = File(caminho).readAsStringSync();
        if (texto.toLowerCase().contains(_marcaAntiga)) {
          violacoes.add(caminho);
        }
      }
      expect(
        violacoes,
        isEmpty,
        reason: 'arquivos ainda com a marca antiga: ${violacoes.join(', ')}',
      );
    },
  );
}
