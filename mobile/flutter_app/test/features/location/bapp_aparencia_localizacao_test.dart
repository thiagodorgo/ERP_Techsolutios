// B-APP-APARENCIA (F1) — a tela de localização
// (`localizacao-consentimento-3opcoes.reference.html`; plano §2.1, Emendas 1 a
// 3). Desde o B-APP-TEMAS o layout é um só, o B ("Como o protótipo"); os casos
// da A e da C ficam registrados como substituídos, no lugar de cada grupo.
//
// B-LOC-GATE-APP (Emendas 2 e 3): o aceite passou para o portão de entrada.
// A Privacidade perde "Permitir" e "Agora não": sem aceite, mostra a nota do
// portão (`consent-gate-note`), no lugar onde ficavam as ações; com aceite, só
// "Retirar o aceite", com confirmação. As palavras seguem o §5.2 do plano.
import 'dart:async';

import 'package:erp_techsolutions_mobile/core/location/location_consent_store.dart';
import 'package:erp_techsolutions_mobile/features/location/ui/location_consent_screen.dart';
import 'package:erp_techsolutions_mobile/shared/theme/ps_cores.dart';
import 'package:erp_techsolutions_mobile/shared/ui/mobile_kit.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';

import '../../capturas/captura_helper.dart';

const _root = Key('localizacao-consentimento');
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
  WidgetTester t, {
  String state = 'nao-decidiu',
  bool send = true,
  bool gps = true,
}) async {
  final w = AparWorld(consent: FixedConsentStore(consentState(state)));
  await t.pumpWidget(aparApp(w, send: send, gps: gps));
  await t.pumpAndSettle();
  return w;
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

void main() {
  // Grupo "despacho" (D-A, D-B, D-C, D4 a D7): escolhia a vista pela
  // preferência de aparência e esperava o cofre dela. A preferência saiu
  // (B-APP-TEMAS); substituído por este arquivo:"B1" (a tela abre direto na
  // vista única) e por test/features/bapp_temas_test.dart (o tema pessoal).

  group('B, "Como o protótipo"', () {
    testWidgets('B1. sem decisão: apresentação, 3 blocos, a nota do portão '
        'antes da lista, check nas 4 linhas', (t) async {
      await _pump(t);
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
      await _pump(t, state: 'confirme');
      expect(
        _bannerText(t, 'consent-b-reconfirm-banner'),
        contains('Confirme de novo: a sua organização não registrou'),
      );
      _expectGateNoteOnly(t);
    });

    testWidgets('B3. concedido e registrado: cartão verde, 2 blocos, faixa, '
        'check nas 4 linhas e "Retirar o aceite" vermelho no fim', (t) async {
      await _pump(t, state: 'concedido');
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
        await _pump(t, state: state);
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
        await _pump(t, state: state);
        final card = t.widget<MobileStatusCard>(
          find.byKey(const Key('consent-status-card')),
        );
        expect(card.success, isFalse);
        expect(card.subtitle, subtitle);
        _expectGateNoteOnly(t);
      });
    }

    testWidgets('B-desatualizado. a data antiga é o aviso', (t) async {
      await _pump(t, state: 'desatualizado');
      expect(
        _bannerText(t, 'consent-b-organization-banner'),
        contains('em 10/11'),
      );
    });

    testWidgets('B-gps-off. o bloco do GPS diz Indisponível', (t) async {
      await _pump(t, state: 'gps-off', gps: false);
      final block = t.widget<MobileStatusBlock>(
        find.byKey(const Key('consent-b-block-gps')),
      );
      expect(block.value, 'Indisponível');
      expect(block.tone, PillTone.danger);
    });

    testWidgets('B-bloqueado. acesso não permitido, sem ações', (t) async {
      await _pump(t, send: false);
      expect(find.text('Acesso não permitido'), findsOneWidget);
      expect(find.byKey(const Key('consent-accept')), findsNothing);
      expect(find.byKey(const Key('consent-revoke')), findsNothing);
      expect(find.byKey(_root), findsOneWidget);
    });

    testWidgets('B-bloqueado-com. com aceite, o "Retirar o aceite" continua, '
        'vermelho', (t) async {
      await _pump(t, state: 'concedido', send: false);
      expect(find.text('Acesso não permitido'), findsOneWidget);
      expect(
        t.widget(find.byKey(const Key('consent-revoke'))),
        isA<MobileDangerOutlineButton>(),
      );
    });

    testWidgets('B-carregando. a decisão carregando mostra o indicador', (
      t,
    ) async {
      final w = AparWorld(consent: _NeverStore());
      await t.pumpWidget(aparApp(w));
      await t.pump(const Duration(milliseconds: 100));
      expect(find.byType(CircularProgressIndicator), findsOneWidget);
      expect(find.byKey(_root), findsNothing);
      // O título é um só, também carregando.
      expect(find.text('Privacidade · Localização'), findsOneWidget);
    });

    testWidgets('B-ação. "Retirar o aceite" pede confirmação; Cancelar não '
        'muda nada; confirmar vai à organização e a tela vira a nota do '
        'portão', (t) async {
      final w = await _liveAccepted();
      await t.pumpWidget(aparApp(w));
      await t.pumpAndSettle();
      expect(w.api.calls, ['grant']);
      await _confirmRevoke(t, w);
    });
  });

  // Grupo "C, Resumo e ações fixas" (C1 a C4, C-sem-cadastro, C-erro,
  // C-revogado*, C-nao-permitido, C-desatualizado, C-gps-off, C-bloqueado*,
  // C-carregando, C-bloco, C-ação): a vista C saiu (B-APP-TEMAS). Substituído
  // pelos casos de mesmo estado do grupo "B, Como o protótipo" deste arquivo.

  group('W11 e a11y (com a Roboto)', () {
    setUpAll(loadRoboto);
    for (final size in const [Size(390, 812), Size(360, 740)]) {
      {
        for (final state in ['nao-decidiu', 'confirme']) {
          testWidgets('W11 ${size.width.toInt()}×'
              '${size.height.toInt()} $state: a nota do portão inteira sem '
              'rolar', (t) async {
            fixarTela(t, size);
            await _pump(t, state: state);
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

    {
      for (final state in ['nao-decidiu', 'concedido']) {
        testWidgets('A11Y $state: alvos de 48 px e rótulos', (t) async {
          fixarTela(t, const Size(390, 812));
          final handle = t.ensureSemantics();
          await _pump(t, state: state);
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
      await _pump(t);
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
          await _pump(t);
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
      await _pump(t, state: 'concedido');
      final button = t.widget<MobileDangerOutlineButton>(
        find.byKey(const Key('consent-revoke')),
      );
      expect(button.label, 'Retirar o aceite');
      expect(find.byKey(const Key('consent-decline')), findsNothing);
    });

    // "CV-2c. C: Retirar o aceite no vermelho de contorno do kit": a vista C
    // saiu (B-APP-TEMAS). Substituído por este arquivo:"CV-2".

    testWidgets('CV-3. B: a lista usa o ✓ simples, neutro', (t) async {
      await _pump(t);
      for (final id in ['uso', 'quando', 'fechado', 'mudar']) {
        final icon = t.widget<Icon>(find.byKey(Key('consent-row-check-$id')));
        expect(icon.icon, Icons.check);
        expect(icon.color, PsCores.claro.texto);
      }
    });

    testWidgets('CV-4. B concedido: a faixa "Registrado…" no verde-claro de '
        'sucesso', (t) async {
      await _pump(t, state: 'concedido');
      final box = t
          .widgetList<Container>(
            find.descendant(
              of: find.byKey(const Key('consent-b-organization-banner')),
              matching: find.byType(Container),
            ),
          )
          .first;
      final deco = box.decoration! as BoxDecoration;
      expect(deco.color, PsCores.claro.sucessoFundo);
      expect((deco.border! as Border).top.color, PsCores.claro.sucesso);
    });

    // "CV-5A/CV-5C. Com o app fechado, nada com o ícone ⊘": eram da A e da C,
    // que saíram (B-APP-TEMAS). Substituído por este arquivo:"CV-3" (a linha
    // "fechado" da vista única usa o ✓ neutro).

    testWidgets('CV-6 (medida). Aberta pelo Perfil, a tela tem a seta de '
        'voltar', (t) async {
      final w = AparWorld();
      await t.pumpWidget(aparApp(w, initial: '/profile'));
      await t.pumpAndSettle();
      final link = find.byKey(const Key('profile-location-row'));
      await t.ensureVisible(link);
      await t.pumpAndSettle();
      await t.tap(link);
      await t.pumpAndSettle();
      expect(find.byType(LocationConsentScreen), findsOneWidget);
      expect(find.byType(BackButton), findsOneWidget);
    });
  });
}

/// Um registro que nunca responde (o estado "carregando" da decisão).
class _NeverStore extends FixedConsentStore {
  _NeverStore() : super(consentState('nao-decidiu'));

  @override
  Future<LocationConsentStatus> status() =>
      Completer<LocationConsentStatus>().future;
}

/// O mundo de verdade com o aviso aceito e registrado na organização.
Future<AparWorld> _liveAccepted() async {
  final w = AparWorld.live();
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
