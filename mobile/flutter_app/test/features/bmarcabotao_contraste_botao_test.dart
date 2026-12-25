// devmarcabotao-2412 (#1172) — o contraste do botão "Entrar" nos 3 temas.
//
// O defeito reprovado na tela: o rótulo do botão "Entrar" saía cinza (escuro e
// alto contraste) sobre o amarelo, porque a duração padrão do Material 3 anima
// a cor do rótulo entre o desabilitado (`textoMudo`) e o habilitado
// (`sobreAcao`), e a captura congelava o começo da animação. O app real está
// correto — `sobreAcao` (escuro) sobre `acao` (amarelo) — o defeito era o botão
// animar a cor (consertado em erp_mobile_theme.dart com
// `animationDuration: Duration.zero`).
//
// Este teste mede o contraste REAL renderizado (sem o ajuste de fonte da
// captura, sem `_comFonte`), um frame depois de o estado resolver — o mesmo
// instante que a captura registra. Vermelho antes do conserto (cinza sobre
// amarelo: claro 4,19 · escuro 1,24 · alto contraste 1,42, todos < 4,5) e verde
// depois (escuro sobre amarelo: 10,76 · 10,76 · 14,77). Mede também o estado
// desabilitado e o carregando.
import 'dart:async';
import 'dart:math' as math;

import 'package:erp_techsolutions_mobile/core/auth/auth_notifier.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/features/auth/auth_models.dart';
import 'package:erp_techsolutions_mobile/features/auth/login_screen.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

/// Sem sessão (o estado final do Entrar): o botão fica habilitado.
class _SemSessao extends AuthNotifier {
  @override
  Future<AuthState> build() async =>
      const AuthState(status: AuthStatus.unauthenticated);
}

/// A restauração de sessão nunca responde: o botão fica em "carregando".
class _Carregando extends AuthNotifier {
  final _never = Completer<AuthState>();

  @override
  Future<AuthState> build() => _never.future;
}

class _Online extends NetworkStatusNotifier {
  @override
  NetworkStatus build() => NetworkStatus.online;
}

class _Offline extends NetworkStatusNotifier {
  @override
  NetworkStatus build() => NetworkStatus.offline;
}

Widget _app(ThemeData theme, {bool offline = false, bool loading = false}) {
  return ProviderScope(
    overrides: [
      authStateProvider.overrideWith(
        loading ? _Carregando.new : _SemSessao.new,
      ),
      networkStatusProvider.overrideWith(offline ? _Offline.new : _Online.new),
    ],
    child: MaterialApp(
      debugShowCheckedModeBanner: false,
      theme: theme,
      themeAnimationDuration: Duration.zero,
      home: const LoginScreen(),
    ),
  );
}

// ── Medição renderizada ─────────────────────────────────────────────────────

const _btnKey = Key('login-entrar');

Color? _textoDoBotao(WidgetTester t) {
  final f = find.descendant(
    of: find.byKey(_btnKey),
    matching: find.byType(Text),
  );
  for (final e in f.evaluate()) {
    final rp = e.renderObject;
    if (rp is RenderParagraph) return rp.text.style?.color;
  }
  return null;
}

Color? _fundoDoBotao(WidgetTester t) {
  final m = find
      .descendant(of: find.byKey(_btnKey), matching: find.byType(Material))
      .first;
  return t.widget<Material>(m).color;
}

/// A cor do indicador de "carregando": o `CircularProgressIndicator.adaptive`
/// não crava cor e lê o tema (`ProgressIndicatorTheme`).
Color? _corDoCarregando(WidgetTester t) {
  final ctx = t.element(find.byKey(_btnKey));
  return ProgressIndicatorTheme.of(ctx).color ??
      Theme.of(ctx).colorScheme.primary;
}

// ── Contraste WCAG ──────────────────────────────────────────────────────────

double _luminancia(Color c) {
  double canal(double v) =>
      v <= 0.04045 ? v / 12.92 : math.pow((v + 0.055) / 1.055, 2.4).toDouble();
  final r = canal(c.r);
  final g = canal(c.g);
  final b = canal(c.b);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

double _contraste(Color a, Color b) {
  final la = _luminancia(a);
  final lb = _luminancia(b);
  final hi = math.max(la, lb);
  final lo = math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

void main() {
  for (final modo in AppThemeMode.values) {
    group('botao Entrar — ${modo.name}', () {
      testWidgets('habilitado tem contraste >= 4,5', (t) async {
        await t.pumpWidget(_app(_tema(modo)));
        await t.pump(); // o mesmo instante que a captura registra
        final texto = _textoDoBotao(t);
        final fundo = _fundoDoBotao(t);
        expect(texto, isNotNull, reason: 'rótulo do botão sem cor');
        expect(fundo, isNotNull, reason: 'fundo do botão sem cor');
        expect(
          _contraste(texto!, fundo!),
          greaterThanOrEqualTo(4.5),
          reason: 'texto $texto sobre $fundo',
        );
      });

      testWidgets('desabilitado tem contraste >= 4,5', (t) async {
        await t.pumpWidget(_app(_tema(modo), offline: true));
        await t.pump();
        final texto = _textoDoBotao(t);
        final fundo = _fundoDoBotao(t);
        expect(texto, isNotNull);
        expect(fundo, isNotNull);
        expect(_contraste(texto!, fundo!), greaterThanOrEqualTo(4.5));
      });

      testWidgets('carregando tem contraste >= 4,5', (t) async {
        await t.pumpWidget(_app(_tema(modo), loading: true));
        await t.pump();
        expect(
          find.byType(CircularProgressIndicator),
          findsOneWidget,
          reason: 'carregando deve mostrar o indicador',
        );
        final indicador = _corDoCarregando(t);
        final fundo = _fundoDoBotao(t);
        expect(indicador, isNotNull);
        expect(fundo, isNotNull);
        expect(_contraste(indicador!, fundo!), greaterThanOrEqualTo(4.5));
      });
    });
  }
}

ThemeData _tema(AppThemeMode mode) => switch (mode) {
  AppThemeMode.light => ErpMobileTheme.light(),
  AppThemeMode.dark => ErpMobileTheme.dark(),
  AppThemeMode.highContrast => ErpMobileTheme.highContrast(),
};
