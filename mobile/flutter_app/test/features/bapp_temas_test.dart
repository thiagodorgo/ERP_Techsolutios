// B-APP-TEMAS — o tema pessoal do app de campo (decisão do dono de 14/12):
// um layout só, com Claro (dia), Escuro (noite) e Alto contraste.
//
// T-01 a paleta aprovada é exata nos três temas (CA-01).
// T-02 o Perfil oferece só os três; o padrão é o Claro (CA-02).
// T-04 o tema muda o app de verdade, fica guardado e a falha é dita (CA-04).
// T-05 contraste renderizado, borda, foco externo e sem animação (CA-05).
// T-08 os estados obrigatórios sobrevivem nos três temas (CA-08); a parte da
//      Vistoria sem OS e do Detalhe/Check-in fica nos arquivos daquelas telas,
//      nos casos "T-08 · …".
// T-09 o seletor a 360 e 390, alvos de 48 dp, rótulos e texto a 200% (CA-09).
// T-03 (a guarda) está em test/core/theme/bapp_temas_store_test.dart; T-06 e
// T-07 (a guarda do código) em test/features/bapp_temas_source_guard_test.dart.
import 'dart:async';
import 'dart:math' as math;

import 'package:erp_techsolutions_mobile/core/location/location_consent_store.dart';
import 'package:erp_techsolutions_mobile/features/location/ui/location_consent_view.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/core/theme/theme_mode_notifier.dart';
import 'package:erp_techsolutions_mobile/core/theme/theme_mode_store.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:erp_techsolutions_mobile/shared/theme/ps_acabamento.dart';
import 'package:erp_techsolutions_mobile/shared/theme/ps_cores.dart';
import 'package:erp_techsolutions_mobile/shared/ui/erp_components.dart';
import 'package:erp_techsolutions_mobile/shared/ui/mobile_kit.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../capturas/captura_helper.dart';
import '../support/location_gate_test_support.dart';

/// O contraste WCAG 2.1 entre duas cores opacas.
double _contraste(Color a, Color b) {
  double canal(double x) =>
      x <= 0.03928 ? x / 12.92 : math.pow((x + 0.055) / 1.055, 2.4).toDouble();
  double lum(Color c) =>
      0.2126 * canal(c.r) + 0.7152 * canal(c.g) + 0.0722 * canal(c.b);
  final la = lum(a);
  final lb = lum(b);
  final hi = math.max(la, lb);
  final lo = math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

PsCores _cores(ThemeData theme) => theme.extension<PsCores>()!;

/// A tabela aprovada (`docs/design/padrao-app-campo-e-entidade.md` §3.1 e
/// §3.2), escrita aqui à parte do código: o oráculo do T-01.
const _tabela = <AppThemeMode, Map<String, int>>{
  AppThemeMode.light: {
    'fundo': 0xFFF6F4EE,
    'superficie': 0xFFFFFFFF,
    'superficie2': 0xFFECE8DE,
    'borda': 0xFFD9D3C5,
    'texto': 0xFF24211B,
    'textoMudo': 0xFF5D574B,
    'cabecalho': 0xFFFFFFFF,
    'sobreCabecalho': 0xFF24211B,
    'acao': 0xFFFDC300,
    'sobreAcao': 0xFF1A1A1A,
    'link': 0xFF24211B,
    'fileteInicio': 0xFFFBB343,
    'fileteFim': 0xFFB8401E,
    'sucesso': 0xFF14602F,
    'sucessoFundo': 0xFFD9F2E0,
    'atencao': 0xFF8A3B00,
    'atencaoFundo': 0xFFFFE6D0,
    'erro': 0xFFA3180F,
    'erroFundo': 0xFFFBDDDA,
    'informacao': 0xFF0B4F8A,
    'informacaoFundo': 0xFFDCECFA,
    'pendente': 0xFF5B2A9D,
    'pendenteFundo': 0xFFECE2FB,
    'contador': 0xFFBF0000,
    'sobreContador': 0xFFFFFFFF,
  },
  AppThemeMode.dark: {
    'fundo': 0xFF171512,
    'superficie': 0xFF24211C,
    'superficie2': 0xFF312D26,
    'borda': 0xFF4A443A,
    'texto': 0xFFE9E3D6,
    'textoMudo': 0xFFB5AC9B,
    'cabecalho': 0xFF171512,
    'sobreCabecalho': 0xFFE9E3D6,
    'acao': 0xFFFDC300,
    'sobreAcao': 0xFF1A1A1A,
    'link': 0xFFE9E3D6,
    'fileteInicio': 0xFFFBB343,
    'fileteFim': 0xFFB8401E,
    'sucesso': 0xFF8FE5A8,
    'atencao': 0xFFFFC08A,
    'erro': 0xFFFFB3A9,
    'informacao': 0xFFA3CFFF,
    'pendente': 0xFFD0BAFF,
    'contador': 0xFFBF0000,
    'sobreContador': 0xFFFFFFFF,
  },
  AppThemeMode.highContrast: {
    'fundo': 0xFF000000,
    'superficie': 0xFF000000,
    'superficie2': 0xFF1A1A1A,
    'borda': 0xFFFFFFFF,
    'texto': 0xFFFFFFFF,
    'textoMudo': 0xFFFFFFFF,
    'cabecalho': 0xFF000000,
    'sobreCabecalho': 0xFFFFFFFF,
    'acao': 0xFFFFD500,
    'sobreAcao': 0xFF000000,
    'link': 0xFFFFFFFF,
    'sucesso': 0xFF5CFF6E,
    'atencao': 0xFFFFB000,
    'erro': 0xFFFF8A7C,
    'informacao': 0xFF7FC4FF,
    'pendente': 0xFFD9B8FF,
    'contador': 0xFFBF0000,
    'sobreContador': 0xFFFFFFFF,
  },
};

Map<String, Color> _tokens(PsCores c) => {
  'fundo': c.fundo,
  'superficie': c.superficie,
  'superficie2': c.superficie2,
  'borda': c.borda,
  'texto': c.texto,
  'textoMudo': c.textoMudo,
  'cabecalho': c.cabecalho,
  'sobreCabecalho': c.sobreCabecalho,
  'acao': c.acao,
  'sobreAcao': c.sobreAcao,
  'link': c.link,
  'fileteInicio': c.fileteInicio,
  'fileteFim': c.fileteFim,
  'sucesso': c.sucesso,
  'sucessoFundo': c.sucessoFundo,
  'atencao': c.atencao,
  'atencaoFundo': c.atencaoFundo,
  'erro': c.erro,
  'erroFundo': c.erroFundo,
  'informacao': c.informacao,
  'informacaoFundo': c.informacaoFundo,
  'pendente': c.pendente,
  'pendenteFundo': c.pendenteFundo,
  'contador': c.contador,
  'sobreContador': c.sobreContador,
};

String _hex(Color c) =>
    '#${c.toARGB32().toRadixString(16).padLeft(8, '0').substring(2).toUpperCase()}';

/// O Perfil (a tela-modelo do seletor), no tema [mode].
Future<AparWorld> _perfil(
  WidgetTester t, {
  AppThemeMode mode = AppThemeMode.light,
  ThemeModeStore? store,
  Size size = const Size(390, 812),
}) async {
  fixarTela(t, size);
  final w = AparWorld(themeStore: store);
  await t.pumpWidget(aparApp(w, initial: '/profile', theme: temaDe(mode)));
  await t.pumpAndSettle();
  final selector = find.byKey(const Key('theme-option-light'));
  await t.ensureVisible(selector);
  await t.pumpAndSettle();
  return w;
}

Finder _opcao(AppThemeMode mode) =>
    find.byKey(Key('theme-option-${mode.name}'));

/// O tema que o `MaterialApp` do app de verdade está aplicando.
ThemeData _temaDoApp(WidgetTester t) =>
    t.widget<MaterialApp>(find.byType(MaterialApp)).theme!;

/// O sub do usuário logado, trocável no teste.
class _Sub extends Notifier<String?> {
  @override
  String? build() => 'u-1';

  void set(String? sub) => state = sub;
}

final _subProvider = NotifierProvider<_Sub, String?>(_Sub.new);

/// Um registro de consentimento que nunca responde ("carregando").
class _NeverConsent extends FixedConsentStore {
  _NeverConsent() : super(consentState('nao-decidiu'));

  @override
  Future<LocationConsentStatus> status() =>
      Completer<LocationConsentStatus>().future;
}

void main() {
  // ---------------------------------------------------------------------------
  group('T-01 · a paleta aprovada nos três temas', () {
    for (final mode in AppThemeMode.values) {
      test('${mode.label}: cada token bate com a tabela', () {
        final theme = temaDe(mode);
        final c = _cores(theme);
        final esperado = _tabela[mode]!;
        final observado = _tokens(c);
        final diferentes = [
          for (final e in esperado.entries)
            if (observado[e.key]!.toARGB32() != e.value)
              '${e.key}: observado ${_hex(observado[e.key]!)}, '
                  'esperado ${_hex(Color(e.value))}',
        ];
        expect(diferentes, isEmpty, reason: diferentes.join(' | '));
        expect(identical(c, mode.cores), isTrue);
        expect(
          theme.brightness,
          mode == AppThemeMode.light ? Brightness.light : Brightness.dark,
        );
      });
    }

    test('alto contraste: borda de 2 dp, sem degradê, sem sombra', () {
      final hc = _cores(temaDe(AppThemeMode.highContrast));
      expect(hc.altoContraste, isTrue);
      expect(hc.larguraBorda, 2);
      expect(hc.filete, isNull);
      expect(hc.sombra, isEmpty);
      expect(hc.semPintura.a, 1, reason: 'nada transparente');
      final claro = _cores(temaDe(AppThemeMode.light));
      expect(claro.larguraBorda, 1);
      expect(claro.sombra, isEmpty);
      expect(claro.filete, isNotNull);
    });
  });

  // ---------------------------------------------------------------------------
  group('T-02 · Claro, Escuro e Alto contraste; o padrão é o Claro', () {
    test('o tema tem exatamente três valores, e o resto abre no Claro', () {
      expect(AppThemeMode.values.map((m) => m.label), [
        'Claro',
        'Escuro',
        'Alto contraste',
      ]);
      for (final raw in [null, '', 'system', 'sepia']) {
        expect(AppThemeModeLabel.fromKey(raw), AppThemeMode.light);
      }
    });

    testWidgets('o Perfil mostra um cartão por tema e o Claro em uso', (
      t,
    ) async {
      final semantics = t.ensureSemantics();
      try {
        await _perfil(t);
        final cartoes = find.byWidgetPredicate(
          (w) =>
              w.key is ValueKey<String> &&
              (w.key! as ValueKey<String>).value.startsWith('theme-option-'),
        );
        expect(cartoes, findsNWidgets(3));
        for (final mode in AppThemeMode.values) {
          expect(_opcao(mode), findsOneWidget, reason: mode.name);
        }
        expect(find.text('Claro'), findsOneWidget);
        expect(find.text('Escuro'), findsOneWidget);
        expect(find.text('Alto contraste'), findsOneWidget);
        expect(find.text('Sistema'), findsNothing);
        expect(find.text('Em uso'), findsNothing);
        expect(find.bySemanticsLabel(RegExp('Claro.*em uso')), findsOneWidget);
        expect(find.byKey(const Key('theme-note')), findsNothing);
      } finally {
        semantics.dispose();
      }
    });
  });

  // ---------------------------------------------------------------------------
  group('T-04 · o tema muda o app, fica guardado e a falha é dita', () {
    for (final mode in [AppThemeMode.dark, AppThemeMode.highContrast]) {
      testWidgets('o app de verdade abre no ${mode.label} guardado', (t) async {
        final store = InMemoryThemeModeStore({
          themeStorageKey(gateUser): mode.storageKey,
        });
        final world = GateWorld(accepted: true, themeStore: store)..signIn();
        await pumpGateApp(t, world);
        await t.pump(const Duration(milliseconds: 300));
        final theme = _temaDoApp(t);
        expect(
          _hex(_cores(theme).fundo),
          _hex(mode.cores.fundo),
          reason: 'observado ${_hex(_cores(theme).fundo)}',
        );
        expect(_cores(theme).altoContraste, mode == AppThemeMode.highContrast);
        expect(theme.brightness, Brightness.dark);
        final app = t.widget<MaterialApp>(find.byType(MaterialApp));
        expect(app.themeMode, ThemeMode.light, reason: 'não segue o sistema');
        expect(app.themeAnimationDuration, Duration.zero);
      });
    }

    testWidgets('trocar no app muda o MaterialApp e guarda; recusado vale só '
        'nesta sessão', (t) async {
      final store = InMemoryThemeModeStore();
      final world = GateWorld(accepted: true, themeStore: store)..signIn();
      final container = await pumpGateApp(t, world);
      await t.pump(const Duration(milliseconds: 300));
      expect(_cores(_temaDoApp(t)).fundo, PsCores.claro.fundo);

      await container
          .read(themeModeProvider.notifier)
          .setMode(AppThemeMode.highContrast);
      await t.pump();
      expect(_cores(_temaDoApp(t)).altoContraste, isTrue);
      expect(store.values[themeStorageKey(gateUser)], 'highContrast');
      expect(
        container.read(themeModeProvider).value!.persistenceStatus,
        ThemePersistenceStatus.saved,
      );

      store.failWrites = true;
      await container
          .read(themeModeProvider.notifier)
          .setMode(AppThemeMode.dark);
      await t.pump();
      expect(_cores(_temaDoApp(t)).fundo, PsCores.escuro.fundo);
      expect(store.values[themeStorageKey(gateUser)], 'highContrast');
      expect(
        container.read(themeModeProvider).value!.persistenceStatus,
        ThemePersistenceStatus.sessionOnly,
      );
    });

    test('trocar de usuário descarta o tema do anterior', () async {
      final store = InMemoryThemeModeStore({
        themeStorageKey('u-1'): 'dark',
        themeStorageKey('u-2'): 'highContrast',
      });
      final container = ProviderContainer(
        overrides: [
          themeModeStoreProvider.overrideWithValue(store),
          currentSyncUserIdProvider.overrideWith(
            (ref) => ref.watch(_subProvider),
          ),
        ],
      );
      addTearDown(container.dispose);
      final sub = container.listen(themeModeProvider, (_, _) {});
      expect(
        (await container.read(themeModeProvider.future)).mode,
        AppThemeMode.dark,
      );
      container.read(_subProvider.notifier).set('u-2');
      expect(
        themeModeOf(container.read(themeModeProvider)),
        isNot(AppThemeMode.dark),
        reason: 'o tema de u-1 não fica para u-2 enquanto lê',
      );
      expect(
        (await container.read(themeModeProvider.future)).mode,
        AppThemeMode.highContrast,
      );
      container.read(_subProvider.notifier).set(null);
      expect(
        (await container.read(themeModeProvider.future)).mode,
        AppThemeMode.light,
      );
      sub.close();
    });

    testWidgets('no Perfil: escolher guarda e diz; recusado diz que vale até '
        'fechar o app', (t) async {
      final semantics = t.ensureSemantics();
      try {
        final store = InMemoryThemeModeStore();
        await _perfil(t, store: store);
        await t.tap(_opcao(AppThemeMode.dark));
        await t.pumpAndSettle();
        expect(store.values[themeStorageKey(aparUser)], 'dark');
        expect(find.byKey(const Key('theme-status-saved')), findsOneWidget);
        expect(find.text('Guardado neste aparelho.'), findsNothing);
        expect(find.bySemanticsLabel(RegExp('Escuro.*em uso')), findsOneWidget);

        store.failWrites = true;
        await t.tap(_opcao(AppThemeMode.highContrast));
        await t.pumpAndSettle();
        expect(store.values[themeStorageKey(aparUser)], 'dark');
        expect(
          find.byKey(const Key('theme-status-session-only')),
          findsOneWidget,
        );
        expect(
          find.text(
            'Não foi possível guardar a escolha neste aparelho. Ela vale até '
            'fechar o app.',
          ),
          findsOneWidget,
        );
      } finally {
        semantics.dispose();
      }
    });

    testWidgets('no Perfil: a leitura que falhou é dita', (t) async {
      final store = InMemoryThemeModeStore()..failReads = true;
      await _perfil(t, store: store);
      expect(find.byKey(const Key('theme-status-read-failed')), findsOneWidget);
      expect(
        find.text(
          'Não foi possível ler a escolha guardada. O app abriu no Claro.',
        ),
        findsOneWidget,
      );
    });
  });

  // ---------------------------------------------------------------------------
  group('T-05 · contraste, borda, foco e movimento', () {
    for (final mode in AppThemeMode.values) {
      final minimo = mode == AppThemeMode.highContrast ? 7.0 : 4.5;

      test('${mode.label}: os pares do tema passam de $minimo:1', () {
        final c = _cores(temaDe(mode));
        final pares = <String, (Color, Color)>{
          'texto/fundo': (c.texto, c.fundo),
          'texto/superfície': (c.texto, c.superficie),
          'texto mudo/superfície': (c.textoMudo, c.superficie),
          'sobre a ação/ação': (c.sobreAcao, c.acao),
          'sobre o cabeçalho/cabeçalho': (c.sobreCabecalho, c.cabecalho),
          'link/superfície': (c.link, c.superficie),
          'sucesso': (c.textoSobreEstado(c.sucesso), c.sucessoFundo),
          'atenção': (c.textoSobreEstado(c.atencao), c.atencaoFundo),
          'erro': (c.textoSobreEstado(c.erro), c.erroFundo),
          'informação': (c.textoSobreEstado(c.informacao), c.informacaoFundo),
          'pendente': (c.textoSobreEstado(c.pendente), c.pendenteFundo),
        };
        final baixos = [
          for (final e in pares.entries)
            if (_contraste(e.value.$1, e.value.$2) < minimo)
              '${e.key} ${_contraste(e.value.$1, e.value.$2).toStringAsFixed(2)}:1',
        ];
        expect(baixos, isEmpty, reason: baixos.join(' | '));
        // O contador é o mesmo vermelho nos três temas (a tabela mede 6,53:1):
        // passa do AA em todos.
        expect(_contraste(c.sobreContador, c.contador), greaterThan(4.5));
      });

      testWidgets('${mode.label}: o botão principal renderizado passa de '
          '$minimo:1', (t) async {
        await t.pumpWidget(
          MaterialApp(
            theme: temaDe(mode),
            home: Scaffold(
              body: Center(
                child: FilledButton(onPressed: () {}, child: const Text('Ir')),
              ),
            ),
          ),
        );
        // k01-acabamento: fora do alto contraste quem pinta o botão é a face
        // (degradê); mede-se o tom mais fundo dela, o pior caso.
        final face = find.descendant(
          of: find.byType(FilledButton),
          matching: find.byType(PsFaceAcao),
        );
        final fundo = face.evaluate().isNotEmpty
            ? temaDe(mode).extension<PsCores>()!.acaoFunda
            : t
                  .widget<Material>(
                    find.descendant(
                      of: find.byType(FilledButton),
                      matching: find.byType(Material),
                    ),
                  )
                  .color!;
        final texto = t
            .renderObject<RenderParagraph>(find.text('Ir'))
            .text
            .style!
            .color!;
        final razao = _contraste(texto, fundo);
        expect(
          razao,
          greaterThanOrEqualTo(minimo),
          reason:
              'observado ${_hex(texto)} sobre ${_hex(fundo)} = '
              '${razao.toStringAsFixed(2)}:1',
        );
      });

      testWidgets('${mode.label}: a borda do cartão renderizado', (t) async {
        await t.pumpWidget(
          MaterialApp(
            theme: temaDe(mode),
            home: const Scaffold(
              body: Card(child: SizedBox(width: 80, height: 40)),
            ),
          ),
        );
        final shape =
            t
                    .widget<Material>(
                      find.descendant(
                        of: find.byType(Card),
                        matching: find.byType(Material),
                      ),
                    )
                    .shape!
                as OutlinedBorder;
        final c = _cores(temaDe(mode));
        expect(shape.side.color, c.borda);
        expect(
          shape.side.width,
          mode == AppThemeMode.highContrast ? 2 : 1,
          reason: 'observado ${shape.side.width}',
        );
      });

      testWidgets('${mode.label}: o foco do teclado desenha o anel por fora', (
        t,
      ) async {
        await _perfil(t, mode: mode);
        Finder anel() => find.byWidgetPredicate(
          (w) => w is CustomPaint && w.foregroundPainter is PsFocusRingPainter,
        );
        for (var i = 0; i < 60 && anel().evaluate().isEmpty; i++) {
          await t.sendKeyEvent(LogicalKeyboardKey.tab);
          await t.pump();
        }
        expect(anel(), findsOneWidget, reason: 'o anel não apareceu no Tab');
        final pintor =
            t.widget<CustomPaint>(anel()).foregroundPainter!
                as PsFocusRingPainter;
        final c = _cores(temaDe(mode));
        expect(pintor.color, c.texto);
        expect(pintor.width, mode == AppThemeMode.highContrast ? 3 : 2);
        expect(PsFocusRingPainter.folga, 2);
      });
    }
  });

  // ---------------------------------------------------------------------------
  group('T-08 · os estados nos três temas', () {
    for (final mode in AppThemeMode.values) {
      testWidgets('${mode.label} · Localização: acesso não permitido', (
        t,
      ) async {
        final w = AparWorld(
          consent: FixedConsentStore(consentState('nao-decidiu')),
        );
        await t.pumpWidget(aparApp(w, send: false, theme: temaDe(mode)));
        await t.pumpAndSettle();
        expect(find.byType(LocationConsentBlockedView), findsOneWidget);
        expect(find.byType(PermissionBlockedState), findsOneWidget);
        expect(find.text('Acesso não permitido'), findsOneWidget);
        expect(find.byKey(const Key('consent-revoke')), findsNothing);
      });

      testWidgets('${mode.label} · Localização: carregando', (t) async {
        final w = AparWorld(consent: _NeverConsent());
        await t.pumpWidget(aparApp(w, theme: temaDe(mode)));
        await t.pump(const Duration(milliseconds: 100));
        expect(find.byType(CircularProgressIndicator), findsOneWidget);
        expect(find.text('Privacidade · Localização'), findsOneWidget);
      });

      testWidgets('${mode.label} · Localização: sem decisão, GPS fora, '
          'desatualizado e aceito', (t) async {
        Future<void> estado(String s, {bool gps = true}) async {
          await t.pumpWidget(const SizedBox.shrink());
          final w = AparWorld(consent: FixedConsentStore(consentState(s)));
          await t.pumpWidget(aparApp(w, gps: gps, theme: temaDe(mode)));
          await t.pumpAndSettle();
        }

        await estado('nao-decidiu');
        expect(find.byKey(const Key('consent-gate-note')), findsOneWidget);
        await estado('gps-off', gps: false);
        expect(
          t
              .widget<MobileStatusBlock>(
                find.byKey(const Key('consent-b-block-gps')),
              )
              .value,
          'Indisponível',
        );
        await estado('desatualizado');
        expect(find.textContaining('em 10/11'), findsWidgets);
        await estado('concedido');
        expect(find.byKey(const Key('consent-revoke')), findsNothing);
        expect(find.text('Aviso aceito'), findsOneWidget);
      });

      testWidgets('${mode.label} · Execução do guincho: carregando, erro, '
          'acesso, sem sinal e desatualizado', (t) async {
        Future<void> estado(String s, {bool settle = true}) async {
          fixarTela(t, const Size(800, 3000));
          await t.pumpWidget(const SizedBox.shrink());
          await t.pumpWidget(
            await guinchoApp(GuinchoCenario.of(s), theme: temaDe(mode)),
          );
          if (settle) {
            await t.pumpAndSettle();
          } else {
            await t.pump();
          }
        }

        await estado('carregando', settle: false);
        expect(find.byType(CircularProgressIndicator), findsWidgets);
        await estado('erro');
        expect(find.text('Ordem de serviço não encontrada.'), findsOneWidget);
        await estado('acesso');
        expect(find.byType(PermissionBlockedState), findsOneWidget);
        expect(find.text('Ação não permitida'), findsOneWidget);
        await estado('entrega-off');
        expect(
          find.text(
            'Sem conexão. O que você fizer fica salvo no aparelho e é enviado '
            'quando o sinal voltar.',
          ),
          findsOneWidget,
        );
        await estado('desat');
        expect(
          find.text(
            'Não foi possível atualizar as vistorias agora. Os dados podem '
            'estar desatualizados.',
          ),
          findsOneWidget,
        );
      });
    }
  });

  // ---------------------------------------------------------------------------
  group('T-09 · o seletor no aparelho', () {
    for (final size in const [Size(360, 740), Size(390, 812)]) {
      testWidgets('${size.width.toInt()}: alvo declarado e medido de 48 dp, '
          'rótulos e o leitor de tela', (t) async {
        final handle = t.ensureSemantics();
        await _perfil(t, size: size);
        for (final mode in AppThemeMode.values) {
          final caixa = t.widget<ConstrainedBox>(
            find
                .descendant(
                  of: _opcao(mode),
                  matching: find.byType(ConstrainedBox),
                )
                .first,
          );
          expect(
            [caixa.constraints.minWidth, caixa.constraints.minHeight],
            everyElement(greaterThanOrEqualTo(48)),
            reason:
                '${mode.name}: declarado ${caixa.constraints.minWidth} × '
                '${caixa.constraints.minHeight}',
          );
          final medido = t.getSize(_opcao(mode));
          expect(medido.width, greaterThanOrEqualTo(48), reason: mode.name);
          expect(medido.height, greaterThanOrEqualTo(48), reason: mode.name);
        }
        expect(
          find.bySemanticsLabel(RegExp(r'^Claro, dia, em uso')),
          findsOneWidget,
        );
        expect(
          find.bySemanticsLabel(RegExp(r'^Escuro, noite')),
          findsOneWidget,
        );
        expect(
          find.bySemanticsLabel(RegExp(r'^Alto contraste')),
          findsOneWidget,
        );
        await expectLater(t, meetsGuideline(androidTapTargetGuideline));
        await expectLater(t, meetsGuideline(labeledTapTargetGuideline));
        handle.dispose();
      });

      testWidgets('${size.width.toInt()}: texto a 200% sem estourar', (
        t,
      ) async {
        t.platformDispatcher.textScaleFactorTestValue = 2;
        addTearDown(t.platformDispatcher.clearTextScaleFactorTestValue);
        for (final mode in AppThemeMode.values) {
          await t.pumpWidget(const SizedBox.shrink());
          await _perfil(t, mode: mode, size: size);
          expect(t.takeException(), isNull, reason: mode.name);
          for (final m in AppThemeMode.values) {
            expect(_opcao(m), findsOneWidget);
          }
        }
      });
    }
  });
}
