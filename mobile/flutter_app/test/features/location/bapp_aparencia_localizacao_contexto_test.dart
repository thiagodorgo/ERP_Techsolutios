// B-APP-APARENCIA (F1) — a opção da localização também no Perfil (linha
// "Localização" de Privacidade) e no Início (o aviso), Emenda 1, A1: a mesma
// chave muda as peças juntas.
//
// B-LOC-GATE-APP (Emendas 2 e 3): o aceite passou para o portão de entrada.
// O Início não mostra mais cartão nem faixa da localização em aparência
// nenhuma (quem pede o aceite é o portão: b129 T1); a linha do Perfil segue
// nas três aparências, com as palavras novas ("Aceite retirado", "Aviso não
// aceito"), e continua abrindo a tela de localização na mesma aparência.
import 'package:erp_techsolutions_mobile/core/appearance/app_appearance.dart';
import 'package:erp_techsolutions_mobile/shared/ui/home_screen.dart';
import 'package:erp_techsolutions_mobile/shared/ui/mobile_kit.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import '../../capturas/captura_helper.dart';

const _key = kLocationConsentAppearanceKey;

const _situations = [
  (
    'nao-decidiu',
    'Pendente',
    'Aceite o aviso na entrada para continuar usando o app.',
  ),
  ('concedido', 'Permitido', 'Permitido durante o uso do app.'),
  ('revogado', 'Aceite retirado', 'Aceite retirado. Nada é capturado.'),
  ('nao-permitido', 'Aviso não aceito', 'Aviso não aceito. Nada é capturado.'),
];

Future<void> _pump(
  WidgetTester t,
  String initial,
  AppAppearance ap, {
  String state = 'nao-decidiu',
  bool send = true,
}) async {
  final w = AparWorld(
    consent: FixedConsentStore(consentState(state)),
    prefs: {_key: ap},
  );
  await t.pumpWidget(aparApp(w, initial: initial, send: send));
  await t.pumpAndSettle();
}

void main() {
  group('Perfil › Privacidade › Localização', () {
    testWidgets('PA. na A, a linha é igual à "Trocar de organização"', (
      t,
    ) async {
      await _pump(t, '/profile', AppAppearance.a, state: 'concedido');
      expect(find.byKey(const Key('profile-location-row-B')), findsNothing);
      expect(find.byKey(const Key('profile-location-row-C')), findsNothing);
      expect(find.byKey(const Key('profile-location-pill')), findsNothing);
      expect(find.text('Localização'), findsOneWidget);
    });

    for (final (state, short, line) in _situations) {
      testWidgets('PB-$state. na B, o selo "$short"', (t) async {
        await _pump(t, '/profile', AppAppearance.b, state: state);
        expect(find.byKey(const Key('profile-location-row-B')), findsOneWidget);
        expect(
          t
              .widget<MobilePill>(
                find.byKey(const Key('profile-location-pill')),
              )
              .label,
          short,
        );
      });

      testWidgets('PC-$state. na C, o ícone e "$line" embaixo', (t) async {
        await _pump(t, '/profile', AppAppearance.c, state: state);
        expect(find.byKey(const Key('profile-location-row-C')), findsOneWidget);
        expect(
          t.widget<Text>(find.byKey(const Key('profile-location-line'))).data,
          line,
        );
        expect(find.byKey(const Key('profile-location-pill')), findsNothing);
      });
    }

    for (final ap in AppAppearance.values) {
      testWidgets('P${ap.letter}-abre. a linha leva à tela de localização na '
          'mesma aparência', (t) async {
        await _pump(t, '/profile', ap);
        final row = ap == AppAppearance.a
            ? find.text('Localização')
            : find.byKey(Key('profile-location-row-${ap.letter}'));
        await t.ensureVisible(row);
        await t.pumpAndSettle();
        await t.tap(row);
        await t.pumpAndSettle();
        // A raiz de cada aparência (a A é a única com o cartão da
        // organização; ver `bapp_aparencia_localizacao_test.dart`).
        final roots = {
          AppAppearance.a: const Key('consent-organization-card'),
          AppAppearance.b: const Key('aparencia-localizacao-consentimento-B'),
          AppAppearance.c: const Key('aparencia-localizacao-consentimento-C'),
        };
        for (final MapEntry(key: other, value: root) in roots.entries) {
          expect(
            find.byKey(root),
            other == ap ? findsOneWidget : findsNothing,
            reason: 'só a ${ap.letter} na tela',
          );
        }
      });
    }
  });

  group('Início', () {
    for (final ap in AppAppearance.values) {
      for (final state in ['nao-decidiu', 'confirme', 'concedido']) {
        testWidgets('I${ap.letter}-$state. sem cartão nem faixa da '
            'localização; o aceite é no portão', (t) async {
          await _pump(t, '/', ap, state: state);
          expect(find.byType(HomeScreen), findsOneWidget);
          expect(
            find.byKey(const Key('location-consent-home-card')),
            findsNothing,
          );
          expect(find.text('Revisar'), findsNothing);
          expect(
            find.text(
              'Autorize o envio da sua localização durante o trabalho.',
            ),
            findsNothing,
          );
        });
      }

      testWidgets('I${ap.letter}-semperm. sem permissão de enviar: sem aviso', (
        t,
      ) async {
        await _pump(t, '/', ap, send: false);
        expect(
          find.byKey(const Key('location-consent-home-card')),
          findsNothing,
        );
        expect(find.text('Revisar'), findsNothing);
      });
    }
  });
}
