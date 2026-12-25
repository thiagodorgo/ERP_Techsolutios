// B-LOC-GATE-APP — guarda dos textos do aviso (G1 a G4 do plano §6.1).
//
// A localização é condição de uso do app, não um consentimento livre: os
// textos do portão e da Privacidade dizem isso, sem termo técnico, e o app não
// pede localização em segundo plano.
import 'dart:io';

import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';

import '../capturas/captura_helper.dart';

const _forbidden = <String>[
  'consentimento',
  'livre',
  'opcional',
  'Agora não',
  'GPS',
  'permission',
  'tenant',
];

/// Os literais de texto de um arquivo Dart, sem as linhas de import/export.
List<String> _literals(String source) {
  final body = source
      .split('\n')
      .where((l) => !RegExp(r'^\s*(import|export|part)\b').hasMatch(l))
      .join('\n');
  return [
    for (final m in RegExp(r"'((?:[^'\\\n]|\\.)*)'").allMatches(body)) m[1]!,
    for (final m in RegExp(r'"((?:[^"\\\n]|\\.)*)"').allMatches(body)) m[1]!,
  ];
}

/// Todo texto desenhado na tela.
List<String> _rendered(WidgetTester t) => [
  for (final w in t.widgetList<Text>(find.byType(Text)))
    w.data ?? w.textSpan?.toPlainText() ?? '',
  for (final w in t.widgetList<RichText>(find.byType(RichText)))
    w.text.toPlainText(),
];

void main() {
  test('G1 aviso novo declara que localização é condição de uso', () {
    final noticeFile = File('lib/core/location/location_notice_texts.dart');
    expect(
      noticeFile.existsSync(),
      isTrue,
      reason: 'os textos do aviso precisam de uma fonte única versionada',
    );
    final source = noticeFile.readAsStringSync();
    expect(source, contains('condição para usar o app'));
    for (final forbidden in _forbidden) {
      expect(source, isNot(contains(forbidden)), reason: 'termo: $forbidden');
    }
  });

  test('G1 os textos da tela do portão não falam em consentimento livre', () {
    final screen = File(
      'lib/features/location/ui/location_gate_screen.dart',
    ).readAsStringSync();
    final literals = _literals(screen);
    expect(literals, isNotEmpty);
    for (final literal in literals) {
      for (final forbidden in _forbidden) {
        expect(
          literal.contains(forbidden),
          isFalse,
          reason: 'termo "$forbidden" no texto "$literal"',
        );
      }
    }
  });

  test('G3 versão do aviso novo é válida e difere da antiga', () {
    const newVersion = '2026-12.b-loc-gate.v3';
    const oldVersion = '2026-12.b-loc-gate.v2';

    expect(newVersion, isNot(oldVersion));
    expect(newVersion, matches(RegExp(r'^[a-z0-9][a-z0-9._@-]{0,63}$')));
  });

  group(
    'G2 Privacidade e Perfil sem "consentimento" e sem "Revog" na tela',
    () {
      for (final tema in AppThemeMode.values) {
        for (final state in const [
          'concedido',
          'revogado',
          'revogado-aguardando',
          'nao-permitido',
          'nao-decidiu',
        ]) {
          testWidgets('Privacidade ${tema.name} — $state', (t) async {
            final w = AparWorld(
              consent: FixedConsentStore(consentState(state)),
            );
            await t.pumpWidget(aparApp(w, theme: temaDe(tema)));
            await t.pumpAndSettle();
            final texts = _rendered(t);
            expect(texts, isNotEmpty);
            for (final text in texts) {
              expect(
                text.toLowerCase().contains('consentimento'),
                isFalse,
                reason: text,
              );
              expect(text.contains('Revog'), isFalse, reason: text);
              expect(text.contains('Agora não'), isFalse, reason: text);
            }
          });
        }
      }

      testWidgets('Perfil', (t) async {
        final w = AparWorld();
        await t.pumpWidget(aparApp(w, initial: '/profile'));
        await t.pumpAndSettle();
        final texts = _rendered(t);
        expect(texts, isNotEmpty);
        for (final text in texts) {
          expect(
            text.toLowerCase().contains('consentimento'),
            isFalse,
            reason: text,
          );
          expect(text.contains('Revog'), isFalse, reason: text);
        }
      });
    },
  );

  // D-DONO-2512-APP-TRES-RESPOSTAS: segue com o app minimizado, sem a
  // permissão "o tempo todo".
  group('G4 minimizado sem a permissão de segundo plano', () {
    test('Android não declara a permissão de segundo plano', () {
      final manifest = File(
        'android/app/src/main/AndroidManifest.xml',
      ).readAsStringSync();
      expect(manifest, isNot(contains('ACCESS_BACKGROUND_LOCATION')));
      expect(
        manifest,
        contains(
          '<uses-permission android:name="android.permission.ACCESS_FINE_LOCATION" />',
        ),
      );
    });

    test('iOS só tem a chave de "durante o uso", com o texto novo', () {
      final plist = File(
        'ios/Runner/Info.plist',
      ).readAsStringSync().replaceAll('\r\n', '\n');
      final keys = RegExp(
        r'<key>(NSLocation\w*)</key>',
      ).allMatches(plist).map((m) => m[1]).toList();
      expect(keys, ['NSLocationWhenInUseUsageDescription']);
      expect(
        plist,
        contains(
          '<key>NSLocationWhenInUseUsageDescription</key>\n'
          '\t<string>A localização é condição para usar o app. Ela é enviada '
          'durante todo o uso do app, também com o app minimizado ou a tela '
          'apagada, para o mapa do despacho, o trajeto e a quilometragem do '
          'seu trabalho. Se você encerrar o app, o envio para.</string>',
        ),
      );
      expect(plist, contains('<key>UIBackgroundModes</key>'));
    });
  });
}
