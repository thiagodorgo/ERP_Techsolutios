// B-APP-APARENCIA (F1) — a tela de localização nas aparências B e C
// (`localizacao-consentimento-3opcoes.reference.html`; plano §2.1, Emendas 1 a
// 3). Os 14 estados da maquete têm par na B e na C; as chaves que os testes da
// A prendem existem nas três, com o mesmo efeito.
//
// B-LOC-GATE-APP (Emendas 2 e 3): o aceite passou para o portão de entrada.
// A Privacidade segue com as três aparências, mas perde "Permitir" e "Agora
// não": sem aceite, as três mostram a mesma nota do portão
// (`consent-gate-note`), no lugar onde ficavam as ações; com aceite, só
// "Retirar o aceite", com confirmação. As palavras seguem o §5.2 do plano.
import 'dart:async';

import 'package:erp_techsolutions_mobile/core/appearance/app_appearance.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/location/location_consent_store.dart';
import 'package:erp_techsolutions_mobile/features/location/ui/location_consent_screen.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:erp_techsolutions_mobile/shared/ui/mobile_kit.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';

import '../../capturas/captura_helper.dart';

const _key = kLocationConsentAppearanceKey;
const _rootA = Key('consent-organization-card'); // só a A tem este cartão
const _rootB = Key('aparencia-localizacao-consentimento-B');
const _rootC = Key('aparencia-localizacao-consentimento-C');
const _gateNote = Key('consent-gate-note');
const _gateNoteText =
    'O aviso é aceito na entrada do app. Volte ao início para continuar.';

/// Sem aceite, a tela só aponta o portão: nem "Permitir" nem "Agora não" nem
/// "Retirar o aceite"; a nota exata, uma vez.
void _expectGateNoteOnly(WidgetTester t) {
  expect(find.byKey(_gateNote), findsOneWidget);
  expect(t.widget<Text>(find.byKey(_gateNote)).data, _gateNoteText);
  expect(find.byKey(const Key('consent-accept')), findsNothing);
  expect(find.byKey(const Key('consent-decline')), findsNothing);
  expect(find.byKey(const Key('consent-revoke')), findsNothing);
  expect(find.text('Agora não'), findsNothing);
}

Future<AparWorld> _pump(
  WidgetTester t,
  AppAppearance appearance, {
  String state = 'nao-decidiu',
  bool send = true,
  bool gps = true,
}) async {
  final w = AparWorld(
    consent: FixedConsentStore(consentState(state)),
    prefs: {_key: appearance},
  );
  await t.pumpWidget(aparApp(w, send: send, gps: gps));
  await t.pumpAndSettle();
  return w;
}

void _expectOnly(Key root) {
  for (final k in [_rootA, _rootB, _rootC]) {
    expect(
      find.byKey(k),
      k == root ? findsOneWidget : findsNothing,
      reason: 'só $root na tela',
    );
  }
}

String _bannerText(WidgetTester t, String key) {
  final texts = t
      .widgetList<Text>(
        find.descendant(of: find.byKey(Key(key)), matching: find.byType(Text)),
      )
      .map((w) => w.data ?? '')
      .join(' ');
  return texts;
}

String _tileValue(WidgetTester t, String key) =>
    t.widget<MobileStatTile>(find.byKey(Key(key))).value;

void main() {
  group('despacho', () {
    for (final ap in AppAppearance.values) {
      testWidgets('D${ap.letter}. preferência ${ap.letter} mostra a vista '
          '${ap.letter}', (t) async {
        await _pump(t, ap);
        _expectOnly(switch (ap) {
          AppAppearance.a => _rootA,
          AppAppearance.b => _rootB,
          AppAppearance.c => _rootC,
        });
      });
    }

    testWidgets('D4. com sessão autenticada e o bootstrap recarregando, a tela '
        'mostra o carregamento e nunca desenha a A antes da B', (t) async {
      final w = AparWorld(prefs: {_key: AppAppearance.b});
      final bootstrap = Completer<BootstrapSession>();
      await t.pumpWidget(aparApp(w, bootstrap: bootstrap.future));
      await t.pump();
      await t.pump(const Duration(milliseconds: 50));
      expect(find.byType(CircularProgressIndicator), findsOneWidget);
      _expectOnly(const Key('nenhuma'));
      bootstrap.complete(aparSession());
      await t.pumpAndSettle();
      _expectOnly(_rootB);
    });

    testWidgets('D5. sem sessão autenticada (sessão carregando), a tela '
        'desenha o padrão da tela (B)', (t) async {
      final w = AparWorld(prefs: {_key: AppAppearance.c});
      await t.pumpWidget(
        aparApp(
          w,
          authenticated: false,
          bootstrap: Completer<BootstrapSession>().future,
        ),
      );
      await t.pumpAndSettle();
      _expectOnly(_rootB);
    });

    testWidgets('D6. keystore que não responde: em até 3 s a tela sai do '
        'carregamento no padrão da tela (B)', (t) async {
      final w = AparWorld(appearanceStore: PendingAppAppearanceStore());
      await t.pumpWidget(aparApp(w));
      await t.pump();
      expect(find.byType(CircularProgressIndicator), findsOneWidget);
      await t.pump(const Duration(milliseconds: 2900));
      expect(find.byKey(_rootB), findsNothing);
      await t.pump(const Duration(milliseconds: 150));
      await t.pump();
      _expectOnly(_rootB);
    });

    testWidgets('D7. keystore que não responde e a tela fechada antes do teto: '
        'nenhum Timer fica pendente', (t) async {
      final w = AparWorld(appearanceStore: PendingAppAppearanceStore());
      await t.pumpWidget(aparApp(w));
      await t.pump(const Duration(milliseconds: 500));
      await t.pumpWidget(const SizedBox());
      // O fim do teste confere que nenhum Timer ficou pendente.
    });
  });

  group('B, "Como o protótipo"', () {
    testWidgets('B1. sem decisão: apresentação, 3 blocos, a nota do portão '
        'antes da lista, check nas 4 linhas', (t) async {
      await _pump(t, AppAppearance.b);
      expect(find.byType(MobileIntroHeader), findsOneWidget);
      expect(find.byType(MobileStatusBlock), findsNWidgets(3));
      _expectGateNoteOnly(t);
      expect(
        t.getRect(find.byKey(_gateNote)).bottom,
        lessThan(t.getRect(find.byKey(const Key('consent-row-uso'))).top),
      );
      for (final id in ['uso', 'quando', 'fechado', 'mudar']) {
        expect(find.byKey(Key('consent-row-check-$id')), findsOneWidget);
      }
      expect(find.byKey(const Key('consent-row-check-registro')), findsNothing);
      expect(find.text('Privacidade · Localização'), findsOneWidget);
    });

    testWidgets('B2. confirme de novo: a faixa de atenção com o texto', (
      t,
    ) async {
      await _pump(t, AppAppearance.b, state: 'confirme');
      expect(
        _bannerText(t, 'consent-b-reconfirm-banner'),
        contains('Confirme de novo: a sua organização não registrou'),
      );
      _expectGateNoteOnly(t);
    });

    testWidgets('B3. concedido e registrado: cartão verde, 2 blocos, faixa, '
        'check nas 4 linhas e "Retirar o aceite" vermelho no fim', (t) async {
      await _pump(t, AppAppearance.b, state: 'concedido');
      final card = t.widget<MobileStatusCard>(
        find.byKey(const Key('consent-status-card')),
      );
      expect(card.success, isTrue);
      expect(card.title, 'Aviso aceito');
      expect(find.byType(MobileStatusBlock), findsNWidgets(2));
      expect(
        _bannerText(t, 'consent-b-organization-banner'),
        contains('Registrado na sua organização em'),
      );
      for (final id in ['uso', 'quando', 'fechado', 'mudar']) {
        expect(find.byKey(Key('consent-row-check-$id')), findsOneWidget);
      }
      expect(
        t.widget(find.byKey(const Key('consent-revoke'))),
        isA<MobileDangerOutlineButton>(),
      );
      expect(
        t.getRect(find.byKey(const Key('consent-revoke'))).top,
        greaterThan(t.getRect(find.byKey(const Key('consent-row-gps'))).top),
      );
    });

    for (final (state, short) in [
      ('aguardando', 'Aguardando conexão'),
      ('sem-cadastro', 'Sem cadastro'),
      ('erro', 'Aguardando conexão'),
    ]) {
      testWidgets('B-$state. concedido sem registro: cartão verde e o bloco da '
          'organização "$short"', (t) async {
        await _pump(t, AppAppearance.b, state: state);
        expect(
          t
              .widget<MobileStatusCard>(
                find.byKey(const Key('consent-status-card')),
              )
              .success,
          isTrue,
        );
        expect(
          t
              .widget<MobileStatusBlock>(
                find.byKey(const Key('consent-b-block-organization')),
              )
              .value,
          short,
        );
      });
    }

    for (final (state, subtitle) in [
      ('revogado', 'Aceite retirado. Nada é capturado.'),
      ('revogado-aguardando', 'Aceite retirado. Nada é capturado.'),
      ('nao-permitido', 'Aviso não aceito. Nada é capturado.'),
    ]) {
      testWidgets('B-$state. o cartão é o neutro, nunca verde, e só a nota do '
          'portão', (t) async {
        await _pump(t, AppAppearance.b, state: state);
        final card = t.widget<MobileStatusCard>(
          find.byKey(const Key('consent-status-card')),
        );
        expect(card.success, isFalse);
        expect(card.subtitle, subtitle);
        _expectGateNoteOnly(t);
      });
    }

    testWidgets('B-desatualizado. a data antiga é o aviso', (t) async {
      await _pump(t, AppAppearance.b, state: 'desatualizado');
      expect(
        _bannerText(t, 'consent-b-organization-banner'),
        contains('em 10/11'),
      );
    });

    testWidgets('B-gps-off. o bloco do GPS diz Indisponível', (t) async {
      await _pump(t, AppAppearance.b, state: 'gps-off', gps: false);
      final block = t.widget<MobileStatusBlock>(
        find.byKey(const Key('consent-b-block-gps')),
      );
      expect(block.value, 'Indisponível');
      expect(block.tone, PillTone.danger);
    });

    testWidgets('B-bloqueado. acesso não permitido, sem ações', (t) async {
      await _pump(t, AppAppearance.b, send: false);
      expect(find.text('Acesso não permitido'), findsOneWidget);
      expect(find.byKey(const Key('consent-accept')), findsNothing);
      expect(find.byKey(const Key('consent-revoke')), findsNothing);
      expect(find.byKey(_rootB), findsOneWidget);
    });

    testWidgets('B-bloqueado-com. com aceite, o "Retirar o aceite" continua, '
        'vermelho', (t) async {
      await _pump(t, AppAppearance.b, state: 'concedido', send: false);
      expect(find.text('Acesso não permitido'), findsOneWidget);
      expect(
        t.widget(find.byKey(const Key('consent-revoke'))),
        isA<MobileDangerOutlineButton>(),
      );
    });

    testWidgets('B-carregando. a decisão carregando mostra o indicador', (
      t,
    ) async {
      final w = AparWorld(
        consent: _NeverStore(),
        prefs: {_key: AppAppearance.b},
      );
      await t.pumpWidget(aparApp(w));
      await t.pump(const Duration(milliseconds: 100));
      expect(find.byType(CircularProgressIndicator), findsOneWidget);
      expect(find.byKey(_rootB), findsNothing);
      // O título da B é um só, também carregando (a A diria "Localização em
      // campo" enquanto não há decisão).
      expect(find.text('Privacidade · Localização'), findsOneWidget);
    });

    testWidgets('B-ação. "Retirar o aceite" pede confirmação; Cancelar não '
        'muda nada; confirmar vai à organização e a tela vira a nota do '
        'portão', (t) async {
      final w = await _liveAccepted(AppAppearance.b);
      await t.pumpWidget(aparApp(w));
      await t.pumpAndSettle();
      expect(w.api.calls, ['grant']);
      await _confirmRevoke(t, w);
    });
  });

  group('C, "Resumo e ações fixas"', () {
    testWidgets('C1. sem decisão: faixa da decisão, 3 blocos e a nota do '
        'portão na barra fixa', (t) async {
      await _pump(t, AppAppearance.c);
      expect(find.byType(MobileStatTile), findsNWidgets(3));
      expect(_tileValue(t, 'consent-c-block-capture'), 'Desligada');
      final sticky = find.byKey(const Key('consent-c-sticky'));
      _expectGateNoteOnly(t);
      expect(
        find.descendant(of: sticky, matching: find.byKey(_gateNote)),
        findsOneWidget,
      );
      expect(find.text('Localização em campo'), findsOneWidget);
    });

    testWidgets('C2. confirme de novo: a faixa da organização com o texto', (
      t,
    ) async {
      await _pump(t, AppAppearance.c, state: 'confirme');
      expect(
        _bannerText(t, 'consent-c-organization-banner'),
        contains('Confirme de novo'),
      );
    });

    testWidgets('C3. concedido e registrado: Captura "Com o app aberto" e '
        '"Retirar o aceite" vermelho na barra', (t) async {
      await _pump(t, AppAppearance.c, state: 'concedido');
      expect(_tileValue(t, 'consent-c-block-capture'), 'Com o app aberto');
      expect(_tileValue(t, 'consent-c-block-organization'), 'Registrado');
      expect(
        t.widget(find.byKey(const Key('consent-revoke'))),
        isA<MobileDangerOutlineButton>(),
      );
    });

    testWidgets('C4. concedido e pendente mostra "Só no aparelho", e o '
        'detalhe da Captura explica', (t) async {
      await _pump(t, AppAppearance.c, state: 'aguardando');
      expect(_tileValue(t, 'consent-c-block-capture'), 'Só no aparelho');
      await t.tap(find.byKey(const Key('consent-c-block-capture')));
      await t.pumpAndSettle();
      expect(find.text(locationCaptureDeviceOnlyDetailForTest), findsOneWidget);
      expect(
        t
            .widget<MobileStatTile>(
              find.byKey(const Key('consent-c-block-capture')),
            )
            .selected,
        isTrue,
      );
    });

    for (final state in ['sem-cadastro', 'erro']) {
      testWidgets('C-$state. concedido sem registro: "Só no aparelho"', (
        t,
      ) async {
        await _pump(t, AppAppearance.c, state: state);
        expect(_tileValue(t, 'consent-c-block-capture'), 'Só no aparelho');
      });
    }

    for (final state in ['revogado', 'revogado-aguardando', 'nao-permitido']) {
      testWidgets('C-$state. sem aceite: Captura Desligada e só a nota do '
          'portão', (t) async {
        await _pump(t, AppAppearance.c, state: state);
        expect(_tileValue(t, 'consent-c-block-capture'), 'Desligada');
        _expectGateNoteOnly(t);
      });
    }

    testWidgets('C-desatualizado. a data antiga é o aviso', (t) async {
      await _pump(t, AppAppearance.c, state: 'desatualizado');
      expect(
        _bannerText(t, 'consent-c-organization-banner'),
        contains('em 10/11'),
      );
    });

    testWidgets('C-gps-off. GPS Indisponível e Captura Desligada', (t) async {
      await _pump(t, AppAppearance.c, state: 'gps-off', gps: false);
      expect(_tileValue(t, 'consent-c-block-gps'), 'Indisponível');
      expect(_tileValue(t, 'consent-c-block-capture'), 'Desligada');
    });

    testWidgets('C-bloqueado. acesso não permitido, sem ações', (t) async {
      await _pump(t, AppAppearance.c, send: false);
      expect(find.text('Acesso não permitido'), findsOneWidget);
      expect(find.byKey(_rootC), findsOneWidget);
      expect(find.byKey(const Key('consent-accept')), findsNothing);
    });

    testWidgets('C-bloqueado-com. com aceite, o "Retirar o aceite" continua, '
        'vermelho', (t) async {
      await _pump(t, AppAppearance.c, state: 'concedido', send: false);
      expect(
        t.widget(find.byKey(const Key('consent-revoke'))),
        isA<MobileDangerOutlineButton>(),
      );
    });

    testWidgets('C-carregando. a decisão carregando mostra o indicador', (
      t,
    ) async {
      final w = AparWorld(
        consent: _NeverStore(),
        prefs: {_key: AppAppearance.c},
      );
      await t.pumpWidget(aparApp(w));
      await t.pump(const Duration(milliseconds: 100));
      expect(find.byType(CircularProgressIndicator), findsOneWidget);
      expect(find.byKey(_rootC), findsNothing);
      // A C segue o título da A (sem decisão: "Localização em campo").
      expect(find.text('Localização em campo'), findsOneWidget);
    });

    testWidgets('C-bloco. tocar num bloco abre a linha dele, marcado', (
      t,
    ) async {
      await _pump(t, AppAppearance.c, state: 'concedido');
      await t.tap(find.byKey(const Key('consent-c-block-gps')));
      await t.pumpAndSettle();
      expect(
        t
            .widget<MobileExpandableRow>(
              find.byKey(const Key('consent-row-gps')),
            )
            .expanded,
        isTrue,
      );
      expect(
        t
            .widget<MobileStatTile>(
              find.byKey(const Key('consent-c-block-gps')),
            )
            .selected,
        isTrue,
      );
    });

    testWidgets('C-ação. "Retirar o aceite" com confirmação vai à '
        'organização como "não" e a Captura fica Desligada', (t) async {
      final w = await _liveAccepted(AppAppearance.c);
      await t.pumpWidget(aparApp(w));
      await t.pumpAndSettle();
      expect(_tileValue(t, 'consent-c-block-capture'), isNot('Desligada'));
      await _confirmRevoke(t, w);
      expect(_tileValue(t, 'consent-c-block-capture'), 'Desligada');
    });
  });

  group('W11 e a11y (com a Roboto)', () {
    setUpAll(loadRoboto);
    for (final size in const [Size(390, 812), Size(360, 740)]) {
      for (final ap in [AppAppearance.b, AppAppearance.c]) {
        for (final state in ['nao-decidiu', 'confirme']) {
          testWidgets('W11-${ap.letter} ${size.width.toInt()}×'
              '${size.height.toInt()} $state: a nota do portão inteira sem '
              'rolar', (t) async {
            fixarTela(t, size);
            await _pump(t, ap, state: state);
            final screen = t.getRect(find.byType(LocationConsentScreen));
            final nav = t.getRect(find.byType(MobileBottomNav));
            final rect = t.getRect(find.byKey(_gateNote));
            expect(
              rect.top >= screen.top && rect.bottom <= nav.top,
              isTrue,
              reason: 'W11: a nota inteira na área visível ($rect, nav $nav)',
            );
          });
        }
      }
    }

    for (final ap in [AppAppearance.b, AppAppearance.c]) {
      for (final state in ['nao-decidiu', 'concedido']) {
        testWidgets('A11Y-${ap.letter} $state: alvos de 48 px e rótulos', (
          t,
        ) async {
          fixarTela(t, const Size(390, 812));
          final handle = t.ensureSemantics();
          await _pump(t, ap, state: state);
          await expectLater(t, meetsGuideline(androidTapTargetGuideline));
          await expectLater(t, meetsGuideline(labeledTapTargetGuideline));
          handle.dispose();
        });
      }
    }
  });

  // Conferência visual do orquestrador (conf-visual-583-orq.md, CV-1 a CV-6):
  // cada ajuste preso por um teste novo.
  group('conferência visual', () {
    testWidgets('CV-1. B sem decisão: "AVISO" diz "Aceite pendente", sem '
        'bolinha', (t) async {
      await _pump(t, AppAppearance.b);
      final block = find.byKey(const Key('consent-status-card'));
      expect(t.widget<MobileStatusBlock>(block).value, 'Aceite pendente');
      expect(
        find.descendant(
          of: block,
          matching: find.byKey(const Key('mobile-status-block-dot')),
        ),
        findsNothing,
      );
      expect(
        find.descendant(
          of: find.byKey(const Key('consent-b-block-gps')),
          matching: find.byKey(const Key('mobile-status-block-dot')),
        ),
        findsOneWidget,
      );
    });

    group('com a Roboto', () {
      setUpAll(loadRoboto);
      for (final size in const [Size(390, 812), Size(360, 740)]) {
        testWidgets('CV-1b. B sem decisão a ${size.width.toInt()}: '
            '"Aceite" inteiro numa linha (nunca quebra no meio)', (t) async {
          fixarTela(t, size);
          await _pump(t, AppAppearance.b);
          final paragraph = t.renderObject<RenderParagraph>(
            find.text('Aceite pendente'),
          );
          // O começo e o fim da palavra ficam na mesma linha.
          final start = paragraph.getOffsetForCaret(
            const TextPosition(offset: 0),
            Rect.zero,
          );
          final end = paragraph.getOffsetForCaret(
            const TextPosition(
              offset: 'Aceite'.length,
              affinity: TextAffinity.upstream,
            ),
            Rect.zero,
          );
          expect(end.dy, start.dy);
        });
      }
    });

    testWidgets('CV-2. B: "Retirar o aceite" no vermelho de contorno do kit', (
      t,
    ) async {
      await _pump(t, AppAppearance.b, state: 'concedido');
      final button = t.widget<MobileDangerOutlineButton>(
        find.byKey(const Key('consent-revoke')),
      );
      expect(button.label, 'Retirar o aceite');
      expect(find.byKey(const Key('consent-decline')), findsNothing);
    });

    testWidgets('CV-2c. C: "Retirar o aceite" no vermelho de contorno do kit', (
      t,
    ) async {
      await _pump(t, AppAppearance.c, state: 'concedido');
      final button = t.widget<MobileDangerOutlineButton>(
        find.byKey(const Key('consent-revoke')),
      );
      expect(button.label, 'Retirar o aceite');
      expect(find.byKey(const Key('consent-decline')), findsNothing);
    });

    testWidgets('CV-3. B: a lista usa o ✓ simples, neutro', (t) async {
      await _pump(t, AppAppearance.b);
      for (final id in ['uso', 'quando', 'fechado', 'mudar']) {
        final icon = t.widget<Icon>(find.byKey(Key('consent-row-check-$id')));
        expect(icon.icon, Icons.check);
        expect(icon.color, ErpMobileTheme.ink);
      }
    });

    testWidgets('CV-4. B concedido: a faixa "Registrado…" no verde-claro de '
        'sucesso', (t) async {
      await _pump(t, AppAppearance.b, state: 'concedido');
      final box = t
          .widgetList<Container>(
            find.descendant(
              of: find.byKey(const Key('consent-b-organization-banner')),
              matching: find.byType(Container),
            ),
          )
          .first;
      final deco = box.decoration! as BoxDecoration;
      expect(deco.color, const Color(0xFFECFDF5));
      expect((deco.border! as Border).top.color, const Color(0xFFA7F3D0));
    });

    for (final ap in [AppAppearance.a, AppAppearance.c]) {
      testWidgets('CV-5${ap.letter}. "Com o app fechado, nada" com o ícone ⊘', (
        t,
      ) async {
        await _pump(t, ap);
        final icon = t
            .widgetList<Icon>(
              find.descendant(
                of: find.byKey(const Key('consent-row-fechado')),
                matching: find.byType(Icon),
              ),
            )
            .first;
        expect(icon.icon, Icons.block_outlined);
      });
    }

    testWidgets('CV-6 (medida). Aberta pelo Perfil, a tela tem a seta de '
        'voltar nas 3 aparências', (t) async {
      for (final ap in AppAppearance.values) {
        final w = AparWorld(prefs: {_key: ap});
        await t.pumpWidget(aparApp(w, initial: '/profile'));
        await t.pumpAndSettle();
        // Na A, a linha de Privacidade é a de hoje (o texto "Localização");
        // na B e na C, a linha nova.
        final link = ap == AppAppearance.a
            ? find.text('Localização')
            : find.byKey(Key('profile-location-row-${ap.letter}'));
        await t.ensureVisible(link);
        await t.pumpAndSettle();
        await t.tap(link);
        await t.pumpAndSettle();
        expect(find.byType(LocationConsentScreen), findsOneWidget);
        expect(find.byType(BackButton), findsOneWidget, reason: ap.letter);
        await t.pumpWidget(const SizedBox());
      }
    });
  });
}

/// O texto do detalhe da Captura quando a posição fica no aparelho.
const locationCaptureDeviceOnlyDetailForTest =
    'A posição fica guardada no celular e só vai para a sua organização '
    'depois que a sua decisão for registrada.';

/// Um registro que nunca responde (o estado "carregando" da decisão).
class _NeverStore extends FixedConsentStore {
  _NeverStore() : super(consentState('nao-decidiu'));

  @override
  Future<LocationConsentStatus> status() =>
      Completer<LocationConsentStatus>().future;
}

/// O mundo de verdade com o aviso aceito e registrado na organização.
Future<AparWorld> _liveAccepted(AppAppearance appearance) async {
  final w = AparWorld.live(prefs: {_key: appearance});
  await w.sync.accept(aparTenant);
  return w;
}

/// "Retirar o aceite": Cancelar não muda nada; "Retirar e bloquear" vai à
/// organização e a tela passa à nota do portão.
Future<void> _confirmRevoke(WidgetTester t, AparWorld w) async {
  final revoke = find.byKey(const Key('consent-revoke'));
  await t.ensureVisible(revoke);
  await t.pumpAndSettle();
  await t.tap(revoke);
  await t.pumpAndSettle();
  expect(find.text('Retirar o aceite da localização?'), findsOneWidget);
  await t.tap(find.text('Cancelar'));
  await t.pumpAndSettle();
  expect(w.api.calls, ['grant']);
  expect(revoke, findsOneWidget);

  await t.ensureVisible(revoke);
  await t.pumpAndSettle();
  await t.tap(revoke);
  await t.pumpAndSettle();
  await t.tap(find.text('Retirar e bloquear'));
  await t.pumpAndSettle();
  expect(w.api.calls, ['grant', 'revoke']);
  expect(
    (await w.consentStore.status()).kind,
    LocationConsentDecisionKind.revoked,
  );
  _expectGateNoteOnly(t);
}
