// B-MARCA-SO-PATIO-SUL (devmarca-ms2-1950 · D-DONO-2312-APP-MARCA-PATIO-SUL) —
// guarda da marca: a marca antiga "TechSolutions" não pode voltar em `lib/`
// (qualquer arquivo Dart) nem nos dois manifestos (Android e iOS). A marca
// vive em lib/shared/brand/patiosul_brand.dart, e o nome das telas/manifestos
// sai de lá; este teste prende a remoção da marca antiga.
//
// O identificador do pacote (pubspec `name:`, applicationId/namespace do
// Android) NÃO está no escopo desta guarda: ele não muda nesta rodada.
import 'dart:io';

import 'package:erp_techsolutions_mobile/shared/brand/patiosul_brand.dart';
import 'package:erp_techsolutions_mobile/shared/brand/patiosul_logo.dart';
import 'package:flutter/widgets.dart';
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

  test('o logo do app é o mesmo arquivo da web, nas duas versões', () {
    expect(patiosulLogoAsset, 'assets/brand/patiosul-logo.png');
    expect(patiosulLogoEscuroAsset, 'assets/brand/patiosul-logo-escuro.png');
    for (final asset in [patiosulLogoAsset, patiosulLogoEscuroAsset]) {
      expect(
        File(asset).readAsBytesSync(),
        File(
          '../../frontend/src/brand/${asset.split('/').last}',
        ).readAsBytesSync(),
        reason: asset,
      );
    }
    final pubspec = File('pubspec.yaml').readAsStringSync();
    expect(pubspec, contains(patiosulLogoAsset));
    expect(pubspec, contains(patiosulLogoEscuroAsset));
  });

  testWidgets('o logo escolhe a versão pelo fundo e diz o nome da marca', (
    tester,
  ) async {
    for (final (fundo, asset) in [
      (const Color(0xFFFFFFFF), patiosulLogoEscuroAsset),
      (const Color(0xFF232626), patiosulLogoAsset),
    ]) {
      await tester.pumpWidget(
        Directionality(
          textDirection: TextDirection.ltr,
          child: Center(child: PatiosulLogo(fundo: fundo)),
        ),
      );
      final imagem = tester.widget<Image>(find.byType(Image));
      expect((imagem.image as AssetImage).assetName, asset);
      expect(imagem.semanticLabel, 'Pátio Sul Brasil');
    }
  });

  test(
    'o ícone do celular é a caminhonete da marca, não o padrão do Flutter',
    () {
      const res = 'android/app/src/main/res';
      expect(
        File('android/app/src/main/AndroidManifest.xml').readAsStringSync(),
        contains('android:icon="@mipmap/ic_launcher"'),
      );
      final adaptativo = File(
        '$res/mipmap-anydpi-v26/ic_launcher.xml',
      ).readAsStringSync();
      expect(adaptativo, contains('@color/ic_launcher_background'));
      expect(adaptativo, contains('@mipmap/ic_launcher_foreground'));
      expect(
        File('$res/values/colors.xml').readAsStringSync(),
        contains('name="ic_launcher_background">#232626<'),
      );
      // O desenho de cada tamanho é comparado com a caminhonete, ponto a ponto, em
      // frontend/tests/marca-icone-unico.guard.test.ts.
    },
  );

  // O Android recusa "--" dentro de comentário XML, e o CI não gera o instalador.
  test('nenhum XML do Android tem "--" dentro de comentário', () {
    final ruins = <String>[];
    var comentarios = 0;
    for (final f in Directory('android/app/src').listSync(recursive: true)) {
      if (f is! File || !f.path.endsWith('.xml')) continue;
      final texto = f.readAsStringSync();
      for (final c in RegExp(r'<!--([\s\S]*?)-->').allMatches(texto)) {
        comentarios++;
        if (c.group(1)!.contains('--')) ruins.add(f.path);
      }
    }
    expect(comentarios, greaterThan(0));
    expect(ruins, isEmpty);
  });
}
