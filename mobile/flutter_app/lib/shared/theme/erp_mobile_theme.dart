import 'package:flutter/cupertino.dart' show CupertinoPageTransitionsBuilder;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'ps_acabamento.dart';
import 'ps_cores.dart';
import 'ps_letra.dart';
import 'ps_medidas.dart';

/// B-APP-TEMAS — a fábrica do `ThemeData` dos três temas do app de campo.
///
/// Toda cor vem de [PsCores] (a tabela aprovada); esta classe só a liga aos
/// componentes do Material 3. Não há mais cor solta aqui: quem precisa de cor
/// usa `context.psCores` ou o `ColorScheme`.
class ErpMobileTheme {
  const ErpMobileTheme._();

  /// Claro (dia) — o padrão de fábrica.
  static ThemeData light() => _build(PsCores.claro, Brightness.light);

  /// Escuro (noite).
  static ThemeData dark() => _build(PsCores.escuro, Brightness.dark);

  /// Alto contraste: borda branca de 2 dp, foco amarelo de 3 dp, peso mínimo
  /// 500, sem sombra, degradê, transparência nem animação decorativa.
  static ThemeData highContrast() =>
      _build(PsCores.altoContrasteCores, Brightness.dark);

  /// O texto forte do Claro, para os testes de fidelidade que já comparavam
  /// com a cor de texto do tema (as telas leem `context.psCores.texto`).
  static Color get ink => PsCores.claro.texto;

  /// O texto de apoio do Claro, nas mesmas condições de [ink].
  static Color get inkFaint => PsCores.claro.textoMudo;

  static ThemeData _build(PsCores c, Brightness brightness) {
    final hc = c.altoContraste;
    final scheme = ColorScheme(
      brightness: brightness,
      primary: c.texto,
      onPrimary: c.superficie,
      primaryContainer: c.superficie2,
      onPrimaryContainer: c.texto,
      secondary: c.link,
      onSecondary: c.superficie,
      secondaryContainer: c.superficie2,
      onSecondaryContainer: c.texto,
      tertiary: c.informacao,
      onTertiary: c.superficie,
      error: c.erro,
      onError: c.sobreCheio,
      errorContainer: c.erroFundo,
      onErrorContainer: c.textoSobreEstado(c.erro),
      surface: c.superficie,
      onSurface: c.texto,
      onSurfaceVariant: c.textoMudo,
      surfaceTint: c.superficie,
      surfaceContainerLowest: c.superficie,
      surfaceContainerLow: c.superficie,
      surfaceContainer: c.superficie,
      surfaceContainerHigh: c.superficie2,
      surfaceContainerHighest: c.superficie2,
      outline: c.textoMudo,
      outlineVariant: c.textoMudo,
      inverseSurface: c.cabecalho,
      onInverseSurface: c.sobreCabecalho,
      inversePrimary: c.link,
    );

    final cantoBotao = BorderRadius.circular(PsMedidas.cantoBotao);
    final cantoCampo = BorderRadius.circular(PsMedidas.cantoCampo);
    final transicao = PsTransicaoPagina(parada: hc);
    final focusSide = BorderSide(color: c.texto, width: hc ? 3 : 2);
    TextStyle w(FontWeight weight) => TextStyle(fontWeight: c.peso(weight));

    WidgetStateProperty<BorderSide?> outlinedSide(Color color) =>
        WidgetStateProperty.resolveWith((states) {
          if (states.contains(WidgetState.focused)) return focusSide;
          if (states.contains(WidgetState.disabled)) return c.lado;
          return BorderSide(color: color, width: hc ? 2 : 1);
        });

    final body = c.peso(FontWeight.w400);

    return ThemeData(
      colorScheme: scheme,
      useMaterial3: true,
      brightness: brightness,
      extensions: <ThemeExtension<dynamic>>[c],
      scaffoldBackgroundColor: c.fundo,
      canvasColor: c.fundo,
      dividerColor: c.borda,
      focusColor: c.superficie2,
      splashFactory: hc ? NoSplash.splashFactory : null,
      // k01: a página entra com deslize e esmaecer curtos; o alto contraste
      // troca sem movimento. No iPhone fica o gesto de voltar do sistema.
      pageTransitionsTheme: PageTransitionsTheme(
        builders: {
          for (final p in TargetPlatform.values)
            p: p == TargetPlatform.iOS || p == TargetPlatform.macOS
                ? (hc ? transicao : const CupertinoPageTransitionsBuilder())
                : transicao,
        },
      ),
      appBarTheme: AppBarTheme(
        centerTitle: false,
        systemOverlayStyle: SystemUiOverlayStyle(
          statusBarColor: c.cabecalho,
          statusBarIconBrightness: brightness == Brightness.light
              ? Brightness.dark
              : Brightness.light,
          statusBarBrightness: brightness,
        ),
        backgroundColor: c.cabecalho,
        foregroundColor: c.sobreCabecalho,
        surfaceTintColor: c.cabecalho,
        elevation: 0,
        scrolledUnderElevation: 0,
        shape: Border(
          bottom: BorderSide(color: c.cabecalhoBorda, width: c.larguraBorda),
        ),
      ),
      cardTheme: CardThemeData(
        elevation: 0,
        color: c.superficie,
        surfaceTintColor: c.superficie,
        margin: const EdgeInsets.symmetric(vertical: 6),
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(PsMedidas.cantoCartao),
          side: hc
              ? BorderSide(color: c.borda, width: 2)
              : BorderSide(color: c.borda),
        ),
      ),
      dividerTheme: DividerThemeData(color: c.borda, thickness: c.larguraBorda),
      iconTheme: IconThemeData(color: c.texto),
      filledButtonTheme: FilledButtonThemeData(
        style: ButtonStyle(
          backgroundColor: WidgetStateProperty.resolveWith(
            (s) => s.contains(WidgetState.disabled)
                ? c.superficie2
                : (hc ? c.acao : c.semPintura),
          ),
          // k01: fora do alto contraste quem pinta o botão habilitado é a
          // face (degradê, realce e sombra curta), que encolhe ao toque.
          backgroundBuilder: hc ? null : psFaceDoBotao,
          foregroundColor: WidgetStateProperty.resolveWith(
            (s) => s.contains(WidgetState.disabled) ? c.textoMudo : c.sobreAcao,
          ),
          // B-MARCA-CONTRASTE (#1172): sem animação de duração do Material 3, a
          // cor do rótulo anima (200 ms) entre o desabilitado (`textoMudo`) e o
          // habilitado (`sobreAcao`), e a captura da tela congela o rótulo
          // cinza sobre amarelo. Zero deixa a cor final imediata (mesma filosofia
          // do `themeAnimationDuration: Duration.zero` do app).
          animationDuration: Duration.zero,
          minimumSize: const WidgetStatePropertyAll(Size(48, 48)),
          shape: WidgetStatePropertyAll(
            RoundedRectangleBorder(borderRadius: cantoBotao),
          ),
          side: WidgetStateProperty.resolveWith(
            (s) => s.contains(WidgetState.focused)
                ? BorderSide(color: c.texto, width: hc ? 3 : 2)
                : null,
          ),
          textStyle: WidgetStatePropertyAll(w(FontWeight.w700)),
        ),
      ),
      elevatedButtonTheme: ElevatedButtonThemeData(
        style: ElevatedButton.styleFrom(
          backgroundColor: c.acao,
          foregroundColor: c.sobreAcao,
          elevation: 0,
          minimumSize: const Size(48, 48),
          shape: RoundedRectangleBorder(borderRadius: cantoBotao),
          textStyle: w(FontWeight.w700),
        ),
      ),
      outlinedButtonTheme: OutlinedButtonThemeData(
        style: ButtonStyle(
          foregroundColor: WidgetStatePropertyAll(c.texto),
          minimumSize: const WidgetStatePropertyAll(Size(48, 48)),
          shape: WidgetStatePropertyAll(
            RoundedRectangleBorder(borderRadius: cantoBotao),
          ),
          side: outlinedSide(c.texto),
          textStyle: WidgetStatePropertyAll(w(FontWeight.w600)),
        ),
      ),
      textButtonTheme: TextButtonThemeData(
        style: ButtonStyle(
          foregroundColor: WidgetStatePropertyAll(c.link),
          minimumSize: const WidgetStatePropertyAll(Size(48, 48)),
          side: WidgetStateProperty.resolveWith(
            (s) => s.contains(WidgetState.focused) ? focusSide : null,
          ),
          textStyle: WidgetStatePropertyAll(
            TextStyle(
              fontWeight: c.peso(FontWeight.w600),
              decoration: hc ? TextDecoration.underline : null,
            ),
          ),
        ),
      ),
      iconButtonTheme: IconButtonThemeData(
        style: ButtonStyle(
          minimumSize: const WidgetStatePropertyAll(Size(48, 48)),
          side: WidgetStateProperty.resolveWith(
            (s) => s.contains(WidgetState.focused) ? focusSide : null,
          ),
        ),
      ),
      inputDecorationTheme: InputDecorationTheme(
        filled: true,
        fillColor: c.superficie,
        labelStyle: TextStyle(color: c.textoMudo),
        floatingLabelStyle: TextStyle(color: c.texto),
        hintStyle: TextStyle(color: c.textoMudo),
        helperStyle: TextStyle(color: c.textoMudo),
        errorStyle: TextStyle(color: c.erro),
        prefixIconColor: c.textoMudo,
        suffixIconColor: c.textoMudo,
        border: OutlineInputBorder(
          borderRadius: cantoCampo,
          borderSide: BorderSide(color: c.textoMudo, width: c.larguraBorda),
        ),
        enabledBorder: OutlineInputBorder(
          borderRadius: cantoCampo,
          borderSide: BorderSide(color: c.textoMudo, width: c.larguraBorda),
        ),
        focusedBorder: OutlineInputBorder(
          borderRadius: cantoCampo,
          borderSide: BorderSide(color: c.texto, width: 2),
        ),
        errorBorder: OutlineInputBorder(
          borderRadius: cantoCampo,
          borderSide: BorderSide(color: c.erro, width: c.larguraBorda),
        ),
        focusedErrorBorder: OutlineInputBorder(
          borderRadius: cantoCampo,
          borderSide: BorderSide(color: c.erro, width: 2),
        ),
      ),
      navigationBarTheme: NavigationBarThemeData(
        backgroundColor: c.cabecalho,
        surfaceTintColor: c.cabecalho,
        indicatorColor: c.altoContraste ? c.texto : c.superficie2,
        elevation: 0,
        iconTheme: WidgetStateProperty.resolveWith(
          (s) => IconThemeData(
            size: 24,
            color: s.contains(WidgetState.selected)
                ? (c.altoContraste ? c.sobreAcao : c.texto)
                : c.sobreCabecalho,
          ),
        ),
        labelTextStyle: WidgetStateProperty.resolveWith(
          (s) => TextStyle(
            fontSize: PsLetra.legenda,
            color: c.sobreCabecalho,
            fontWeight: s.contains(WidgetState.selected)
                ? FontWeight.w700
                : c.peso(FontWeight.w600),
          ),
        ),
      ),
      bottomNavigationBarTheme: BottomNavigationBarThemeData(
        backgroundColor: c.cabecalho,
        selectedItemColor: c.sobreCabecalho,
        unselectedItemColor: c.sobreCabecalho,
        elevation: 0,
      ),
      chipTheme: ChipThemeData(
        backgroundColor: c.superficie2,
        selectedColor: c.superficie2,
        labelStyle: TextStyle(
          color: c.texto,
          fontWeight: c.peso(FontWeight.w600),
        ),
        secondaryLabelStyle: TextStyle(color: c.texto),
        side: c.lado,
        checkmarkColor: c.texto,
      ),
      progressIndicatorTheme: ProgressIndicatorThemeData(
        color: c.link,
        linearTrackColor: c.superficie2,
        circularTrackColor: c.superficie2,
      ),
      checkboxTheme: CheckboxThemeData(
        fillColor: WidgetStateProperty.resolveWith(
          (s) => s.contains(WidgetState.selected) ? c.texto : c.superficie,
        ),
        checkColor: WidgetStatePropertyAll(c.superficie),
        side: BorderSide(color: c.texto, width: hc ? 2 : 1.5),
      ),
      radioTheme: RadioThemeData(
        fillColor: WidgetStateProperty.resolveWith(
          (s) => s.contains(WidgetState.selected) ? c.link : c.textoMudo,
        ),
      ),
      switchTheme: SwitchThemeData(
        thumbColor: WidgetStateProperty.resolveWith(
          (s) => s.contains(WidgetState.selected) ? c.superficie : c.textoMudo,
        ),
        trackColor: WidgetStateProperty.resolveWith(
          (s) => s.contains(WidgetState.selected) ? c.texto : c.superficie2,
        ),
        trackOutlineColor: WidgetStatePropertyAll(c.textoMudo),
      ),
      snackBarTheme: SnackBarThemeData(
        backgroundColor: c.cabecalho,
        contentTextStyle: TextStyle(color: c.sobreCabecalho),
        actionTextColor: c.sobreCabecalho,
        shape: hc
            ? RoundedRectangleBorder(
                side: c.lado,
                borderRadius: BorderRadius.circular(PsMedidas.cantoSelo),
              )
            : null,
      ),
      dialogTheme: DialogThemeData(
        backgroundColor: c.superficie,
        surfaceTintColor: c.superficie,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(PsMedidas.cantoDialogo),
          side: hc ? c.lado : BorderSide.none,
        ),
      ),
      bottomSheetTheme: BottomSheetThemeData(
        backgroundColor: c.superficie,
        surfaceTintColor: c.superficie,
        modalBackgroundColor: c.superficie,
        clipBehavior: Clip.antiAlias,
        shape: RoundedRectangleBorder(
          borderRadius: const BorderRadius.vertical(
            top: Radius.circular(PsMedidas.cantoPainel),
          ),
          side: hc ? c.lado : BorderSide.none,
        ),
      ),
      listTileTheme: ListTileThemeData(
        iconColor: c.texto,
        textColor: c.texto,
        minTileHeight: 56,
      ),
      tooltipTheme: TooltipThemeData(
        decoration: BoxDecoration(
          color: c.cabecalho,
          borderRadius: BorderRadius.circular(PsMedidas.cantoSelo),
          border: hc ? Border.all(color: c.borda, width: 2) : null,
        ),
        textStyle: TextStyle(color: c.sobreCabecalho),
      ),
      textSelectionTheme: TextSelectionThemeData(
        cursorColor: c.texto,
        selectionHandleColor: c.link,
        selectionColor: c.superficie2,
      ),
      textTheme: TextTheme(
        bodyLarge: TextStyle(
          fontSize: PsLetra.corpo,
          color: c.texto,
          fontWeight: body,
        ),
        bodyMedium: TextStyle(
          fontSize: PsLetra.rotulo,
          color: c.texto,
          fontWeight: body,
        ),
        bodySmall: TextStyle(
          fontSize: PsLetra.legenda,
          color: c.textoMudo,
          fontWeight: body,
        ),
        labelLarge: TextStyle(
          fontSize: PsLetra.rotulo,
          color: c.texto,
          fontWeight: c.peso(FontWeight.w600),
        ),
        labelMedium: TextStyle(
          fontSize: PsLetra.legenda,
          color: c.texto,
          fontWeight: FontWeight.w700,
        ),
        labelSmall: TextStyle(
          fontSize: PsLetra.legenda,
          color: c.textoMudo,
          fontWeight: c.peso(FontWeight.w500),
        ),
        titleLarge: TextStyle(
          fontSize: PsLetra.tituloTela,
          color: c.texto,
          fontWeight: FontWeight.w800,
        ),
        titleMedium: TextStyle(
          fontSize: PsLetra.tituloCartao,
          color: c.texto,
          fontWeight: FontWeight.w700,
        ),
        titleSmall: TextStyle(
          fontSize: PsLetra.corpo,
          color: c.texto,
          fontWeight: FontWeight.w700,
        ),
        headlineSmall: TextStyle(
          fontSize: PsLetra.tituloTela,
          color: c.texto,
          fontWeight: FontWeight.w800,
        ),
        headlineMedium: TextStyle(
          fontSize: PsLetra.tituloTela,
          color: c.texto,
          fontWeight: FontWeight.w800,
        ),
      ),
    );
  }
}

/// O tema pessoal do app de campo: exatamente três, sem "Sistema" e sem troca
/// automática pelo horário (decisão do dono de 14/12).
enum AppThemeMode { light, dark, highContrast }

extension AppThemeModeLabel on AppThemeMode {
  String get label => switch (this) {
    AppThemeMode.light => 'Claro',
    AppThemeMode.dark => 'Escuro',
    AppThemeMode.highContrast => 'Alto contraste',
  };

  /// A legenda curta do cartão (o momento do dia; o alto contraste não tem).
  String? get caption => switch (this) {
    AppThemeMode.light => 'dia',
    AppThemeMode.dark => 'noite',
    AppThemeMode.highContrast => null,
  };

  /// Os tokens do tema.
  PsCores get cores => switch (this) {
    AppThemeMode.light => PsCores.claro,
    AppThemeMode.dark => PsCores.escuro,
    AppThemeMode.highContrast => PsCores.altoContrasteCores,
  };

  String get storageKey => switch (this) {
    AppThemeMode.light => 'light',
    AppThemeMode.dark => 'dark',
    AppThemeMode.highContrast => 'highContrast',
  };

  /// O valor guardado → o tema. Ausente, vazio, `system` (o legado), corrompido
  /// ou desconhecido abrem no Claro.
  static AppThemeMode fromKey(String? key) => switch (key) {
    'light' => AppThemeMode.light,
    'dark' => AppThemeMode.dark,
    'highContrast' => AppThemeMode.highContrast,
    _ => AppThemeMode.light,
  };

  /// O valor guardado é um dos três temas (o resto não migra).
  static bool isKnownKey(String? key) =>
      key == 'light' || key == 'dark' || key == 'highContrast';
}
