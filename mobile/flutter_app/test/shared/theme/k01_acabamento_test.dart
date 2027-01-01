// k01-acabamento — as provas do acabamento do app de campo: os tokens (cantos
// e sombra em dois níveis), o botão principal (degradê, realce, sombra curta,
// encolhe ao toque, contraste do texto), as transições, o alto contraste sem
// nada disso e o "reduzir movimento" do aparelho.
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:erp_techsolutions_mobile/shared/theme/ps_acabamento.dart';
import 'package:erp_techsolutions_mobile/shared/theme/ps_cores.dart';
import 'package:erp_techsolutions_mobile/shared/theme/ps_medidas.dart';
import 'package:erp_techsolutions_mobile/shared/ui/campo_kit.dart';
import 'package:erp_techsolutions_mobile/shared/ui/ps_componentes.dart';
import 'package:flutter/gestures.dart' show kPressTimeout;
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import '../../support/contraste_test_support.dart';

final _temas = <String, ThemeData Function()>{
  'claro': ErpMobileTheme.light,
  'escuro': ErpMobileTheme.dark,
  'alto contraste': ErpMobileTheme.highContrast,
};

PsCores _cores(ThemeData t) => t.extension<PsCores>()!;

Widget _app(ThemeData tema, Widget child, {bool menosMovimento = false}) =>
    MaterialApp(
      theme: tema,
      builder: (context, filho) => MediaQuery(
        data: MediaQuery.of(
          context,
        ).copyWith(disableAnimations: menosMovimento),
        child: filho!,
      ),
      home: Scaffold(body: Center(child: child)),
    );

double _raio(OutlinedBorder? forma) =>
    ((forma! as RoundedRectangleBorder).borderRadius as BorderRadius).topLeft.x;

void main() {
  group('tokens', () {
    test('os cantos crescem do selo ao painel', () {
      const ordem = [
        PsMedidas.cantoSelo,
        PsMedidas.cantoBotao,
        PsMedidas.cantoCartao,
        PsMedidas.cantoDialogo,
        PsMedidas.cantoPainel,
      ];
      for (var i = 1; i < ordem.length; i++) {
        expect(ordem[i], greaterThan(ordem[i - 1]));
      }
      expect(PsMedidas.cantoCampo, PsMedidas.cantoBotao);
    });

    for (final MapEntry(key: nome, value: tema) in _temas.entries) {
      test('o tema usa os cantos do padrão — $nome', () {
        final t = tema();
        expect(
          _raio(t.filledButtonTheme.style!.shape!.resolve({})),
          PsMedidas.cantoBotao,
        );
        expect(
          _raio(t.outlinedButtonTheme.style!.shape!.resolve({})),
          PsMedidas.cantoBotao,
        );
        expect(
          (t.inputDecorationTheme.border! as OutlineInputBorder).borderRadius,
          BorderRadius.circular(PsMedidas.cantoCampo),
        );
        expect(
          _raio(t.cardTheme.shape as OutlinedBorder?),
          PsMedidas.cantoCartao,
        );
        expect(
          _raio(t.dialogTheme.shape as OutlinedBorder?),
          PsMedidas.cantoDialogo,
        );
        expect(
          (t.bottomSheetTheme.shape! as RoundedRectangleBorder).borderRadius,
          const BorderRadius.vertical(
            top: Radius.circular(PsMedidas.cantoPainel),
          ),
        );
      });
    }

    test('sombra leve em dois níveis no claro e no escuro', () {
      for (final c in [PsCores.claro, PsCores.escuro]) {
        expect(c.sombraNivel1, hasLength(1));
        expect(c.sombraNivel2, hasLength(1));
        expect(
          c.sombraNivel2.single.blurRadius,
          greaterThan(c.sombraNivel1.single.blurRadius),
        );
      }
      expect(PsCores.claro.sombraNivel1.single.color.a, lessThan(0.1));
    });

    test('as durações ficam entre 200 e 280 ms', () {
      for (final d in [
        PsMedidas.movimentoTroca,
        PsMedidas.movimentoPagina,
        PsMedidas.movimentoPainel,
      ]) {
        expect(d.inMilliseconds, inInclusiveRange(200, 280));
      }
    });
  });

  group('contraste do texto do botão principal', () {
    for (final c in [PsCores.claro, PsCores.escuro]) {
      test(
        '>= 4,5 em todo o degradê — ${c == PsCores.claro ? 'claro' : 'escuro'}',
        () {
          final tons = [
            ...(c.degradeAcao! as LinearGradient).colors,
            ...(c.degradeAcaoTocado! as LinearGradient).colors,
            c.acaoFunda,
          ];
          for (final tom in tons) {
            expect(
              contraste(c.sobreAcao, tom),
              greaterThanOrEqualTo(4.5),
              reason: 'texto sobre $tom',
            );
          }
        },
      );
    }

    test(
      'o brilho é discreto: o clareado do escuro é menor que o do claro',
      () {
        Color alto(PsCores c) =>
            (c.degradeAcao! as LinearGradient).colors.first;
        expect(
          contraste(alto(PsCores.escuro), PsCores.escuro.acao),
          lessThan(contraste(alto(PsCores.claro), PsCores.claro.acao)),
        );
        expect(
          PsCores.escuro.brilhoAcao!.a,
          lessThan(PsCores.claro.brilhoAcao!.a),
        );
      },
    );
  });

  group('botão principal', () {
    for (final nome in ['claro', 'escuro']) {
      testWidgets('habilitado tem a face; desabilitado e colorido pela tela '
          'seguem lisos — $nome', (t) async {
        final tema = _temas[nome]!();
        final c = _cores(tema);
        await t.pumpWidget(
          _app(
            tema,
            Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                FilledButton(
                  key: const Key('ativo'),
                  onPressed: () {},
                  child: const Text('Iniciar'),
                ),
                const FilledButton(
                  key: Key('desligado'),
                  onPressed: null,
                  child: Text('Enviando'),
                ),
                FilledButton(
                  key: const Key('perigo'),
                  style: FilledButton.styleFrom(backgroundColor: c.erro),
                  onPressed: () {},
                  child: const Text('Recusar'),
                ),
              ],
            ),
          ),
        );
        Finder face(String k) => find.descendant(
          of: find.byKey(Key(k)),
          matching: find.byType(PsFaceAcao),
        );
        Material fundo(String k) => t.widget<Material>(
          find
              .descendant(
                of: find.byKey(Key(k)),
                matching: find.byType(Material),
              )
              .first,
        );
        expect(face('ativo'), findsOneWidget);
        expect(face('desligado'), findsNothing);
        expect(face('perigo'), findsNothing);
        expect(fundo('desligado').color, c.superficie2);
        expect(fundo('perigo').color, c.erro);
        expect(t.hasRunningAnimations, isFalse, reason: 'nada contínuo');
      });

      testWidgets('ao tocar encolhe de leve, sem realce nem sombra — $nome', (
        t,
      ) async {
        final tema = _temas[nome]!();
        await t.pumpWidget(
          _app(
            tema,
            FilledButton(onPressed: () {}, child: const Text('Iniciar')),
          ),
        );
        AnimatedScale escala() => t.widget(find.byType(AnimatedScale));
        BoxDecoration face() =>
            t
                    .widget<AnimatedContainer>(find.byType(AnimatedContainer))
                    .decoration!
                as BoxDecoration;
        expect(escala().scale, 1);
        expect(face().boxShadow, isNotEmpty);
        expect(
          ilegiveis(t, find.byType(FilledButton)),
          isEmpty,
          reason: 'o rótulo se lê sobre a face',
        );
        expect(face().gradient, _cores(tema).degradeAcao);

        final g = await t.startGesture(t.getCenter(find.byType(FilledButton)));
        await t.pump(kPressTimeout);
        await t.pump();
        expect(escala().scale, PsMedidas.encolheToque);
        expect(escala().duration, PsMedidas.movimentoToque);
        expect(face().boxShadow, isEmpty);
        expect(
          t
              .widget<CustomPaint>(
                find.descendant(
                  of: find.byType(PsFaceAcao),
                  matching: find.byType(CustomPaint),
                ),
              )
              .foregroundPainter,
          isNull,
        );
        await g.up();
        await t.pumpAndSettle();
        expect(escala().scale, 1);
      });
    }

    for (final MapEntry(key: nome, value: tema) in _temas.entries) {
      testWidgets('toque >= 48 e o principal com 52 — $nome', (t) async {
        var toques = 0;
        await t.pumpWidget(
          _app(
            tema(),
            Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                FilledButton(onPressed: () => toques++, child: const Text('A')),
                PsPrimaryButton(label: 'B', onPressed: () => toques++),
                PsPrimaryButton.material(label: 'C', onPressed: () => toques++),
              ],
            ),
          ),
        );
        expect(
          t.getSize(find.byType(FilledButton).first).height,
          greaterThanOrEqualTo(PsMedidas.toqueMinimo),
        );
        expect(
          t.getSize(find.widgetWithText(PsPrimaryButton, 'B')).height,
          PsMedidas.botaoPrincipal,
        );
        expect(
          t.getSize(find.widgetWithText(FilledButton, 'C')).height,
          PsMedidas.botaoPrincipal,
        );
        // A folga da sombra fica dentro da caixa: o toque na borda de baixo vale.
        final caixa = t.getRect(find.byType(FilledButton).first);
        await t.tapAt(caixa.bottomCenter - const Offset(0, 1));
        await t.tap(find.text('B'));
        await t.tap(find.text('C'));
        expect(toques, 3);
      });
    }
  });

  group('alto contraste: sem degradê, brilho nem sombra', () {
    final c = PsCores.altoContrasteCores;

    test('tokens vazios', () {
      expect(c.degradeAcao, isNull);
      expect(c.degradeAcaoTocado, isNull);
      expect(c.brilhoAcao, isNull);
      expect(c.sombraAcao, isEmpty);
      expect(c.sombraNivel1, isEmpty);
      expect(c.sombraNivel2, isEmpty);
      expect(c.acaoFunda, c.acao);
    });

    testWidgets('o botão é a cor de ação lisa e não se move', (t) async {
      final tema = ErpMobileTheme.highContrast();
      await t.pumpWidget(
        _app(
          tema,
          Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              FilledButton(onPressed: () {}, child: const Text('A')),
              PsPrimaryButton(label: 'B', onPressed: () {}),
              const PsCard(destacado: true, child: Text('cartão')),
            ],
          ),
        ),
      );
      expect(tema.filledButtonTheme.style!.backgroundBuilder, isNull);
      expect(find.byType(PsFaceAcao), findsNothing);
      final fundo = t.widget<Material>(
        find
            .descendant(
              of: find.byType(FilledButton),
              matching: find.byType(Material),
            )
            .first,
      );
      expect(fundo.color, c.acao);
      expect(fundo.color!.a, 1);
      for (final caixa in t.widgetList<Container>(find.byType(Container))) {
        final d = caixa.decoration;
        if (d is! BoxDecoration) continue;
        expect(d.gradient, isNull);
        expect(d.boxShadow ?? const <BoxShadow>[], isEmpty);
      }
      final g = await t.startGesture(t.getCenter(find.text('B')));
      await t.pump(kPressTimeout);
      await t.pump();
      expect(t.hasRunningAnimations, isFalse);
      await g.up();
    });

    test('a página troca sem movimento', () {
      final tema = ErpMobileTheme.highContrast();
      for (final p in TargetPlatform.values) {
        final b = tema.pageTransitionsTheme.builders[p]!;
        expect(b, isA<PsTransicaoPagina>());
        expect(b.transitionDuration, Duration.zero);
      }
    });
  });

  group('transições', () {
    test('a página entra em 240 ms no claro e no escuro', () {
      for (final tema in [ErpMobileTheme.light(), ErpMobileTheme.dark()]) {
        final b = tema.pageTransitionsTheme.builders[TargetPlatform.android]!;
        expect(b, isA<PsTransicaoPagina>());
        expect(b.transitionDuration, PsMedidas.movimentoPagina);
        expect(b.reverseTransitionDuration, PsMedidas.movimentoPagina);
      }
    });

    testWidgets('a página desliza e aparece, e assenta no lugar', (t) async {
      await t.pumpWidget(
        _app(
          ErpMobileTheme.light(),
          Builder(
            builder: (context) => FilledButton(
              onPressed: () => Navigator.of(context).push(
                MaterialPageRoute<void>(
                  builder: (_) => const Scaffold(body: Text('segunda')),
                ),
              ),
              child: const Text('abrir'),
            ),
          ),
        ),
      );
      await t.tap(find.text('abrir'));
      await t.pump();
      await t.pump(const Duration(milliseconds: 60));
      final opacidade = t
          .widgetList<FadeTransition>(
            find.ancestor(
              of: find.text('segunda'),
              matching: find.byType(FadeTransition),
            ),
          )
          .map((f) => f.opacity.value);
      expect(opacidade.any((v) => v > 0 && v < 1), isTrue);
      expect(t.getTopLeft(find.text('segunda')).dx, greaterThan(0));
      await t.pumpAndSettle();
      expect(t.getTopLeft(find.text('segunda')).dx, 0);
    });

    testWidgets('"reduzir movimento" desliga a troca de página', (t) async {
      late Widget devolvido;
      const filho = Text('página');
      await t.pumpWidget(
        _app(
          ErpMobileTheme.light(),
          Builder(
            builder: (context) {
              devolvido = const PsTransicaoPagina().buildTransitions<void>(
                MaterialPageRoute<void>(builder: (_) => filho),
                context,
                kAlwaysCompleteAnimation,
                kAlwaysDismissedAnimation,
                filho,
              );
              return devolvido;
            },
          ),
          menosMovimento: true,
        ),
      );
      expect(identical(devolvido, filho), isTrue);
    });

    testWidgets('"reduzir movimento" desliga o encolher do botão', (t) async {
      await t.pumpWidget(
        _app(
          ErpMobileTheme.light(),
          FilledButton(onPressed: () {}, child: const Text('Iniciar')),
          menosMovimento: true,
        ),
      );
      final g = await t.startGesture(t.getCenter(find.byType(FilledButton)));
      await t.pump(kPressTimeout);
      await t.pump();
      final escala = t.widget<AnimatedScale>(find.byType(AnimatedScale));
      expect(escala.scale, 1);
      expect(escala.duration, Duration.zero);
      await g.up();
    });

    for (final (nome, tema, menos, anima) in [
      ('claro', ErpMobileTheme.light, false, true),
      ('escuro', ErpMobileTheme.dark, false, true),
      ('alto contraste', ErpMobileTheme.highContrast, false, false),
      ('claro com reduzir movimento', ErpMobileTheme.light, true, false),
    ]) {
      testWidgets('o conteúdo que chega e a etapa que avança — $nome', (
        t,
      ) async {
        // Um tema só: tema novo a cada montagem anima a troca de tema.
        final oTema = tema();
        Widget tela(bool carregando, int etapa) => _app(
          oTema,
          Column(
            children: [
              CampoPassos(nomes: CampoPassos.prestador, atual: etapa),
              Expanded(
                child: PsEntrada(
                  gatilho: carregando,
                  child: Text(carregando ? 'carregando' : 'conteúdo'),
                ),
              ),
            ],
          ),
          menosMovimento: menos,
        );
        await t.pumpWidget(tela(true, 0));
        // A primeira montagem já nasce no lugar.
        expect(t.hasRunningAnimations, isFalse);
        final bolinha = t.widget<AnimatedContainer>(
          find.byType(AnimatedContainer).first,
        );
        expect(
          bolinha.duration,
          anima ? PsMedidas.movimentoTroca : Duration.zero,
        );

        await t.pumpWidget(tela(false, 1));
        expect(find.text('conteúdo'), findsOneWidget);
        expect(t.hasRunningAnimations, anima);
        await t.pumpAndSettle();
        expect(t.hasRunningAnimations, isFalse, reason: 'nada contínuo');
      });
    }
  });
}
