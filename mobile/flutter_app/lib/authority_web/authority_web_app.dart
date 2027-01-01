import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/network/connectivity_bridge.dart';
import '../core/theme/theme_mode_notifier.dart';
import '../shared/brand/patiosul_brand.dart';
import '../shared/theme/erp_mobile_theme.dart';
import 'authority_web_router.dart';

/// O app da autoridade no navegador: um layout e os três temas pessoais, que
/// valem até fechar a aba.
class AuthorityWebApp extends ConsumerWidget {
  const AuthorityWebApp({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    ref.watch(connectivityBridgeProvider);
    final theme = switch (themeModeOf(ref.watch(themeModeProvider))) {
      AppThemeMode.light => ErpMobileTheme.light(),
      AppThemeMode.dark => ErpMobileTheme.dark(),
      AppThemeMode.highContrast => ErpMobileTheme.highContrast(),
    };
    return MaterialApp.router(
      // Calendário, menus de texto e avisos do sistema em português.
      locale: const Locale('pt', 'BR'),
      supportedLocales: const [Locale('pt', 'BR')],
      localizationsDelegates: GlobalMaterialLocalizations.delegates,
      // O título da aba fica no histórico do navegador: só a marca, nunca dado.
      title: patiosulNome,
      theme: theme,
      themeMode: ThemeMode.light,
      themeAnimationDuration: Duration.zero,
      routerConfig: ref.watch(authorityWebRouterProvider),
      builder: (context, child) => AnnotatedRegion<SystemUiOverlayStyle>(
        value: theme.appBarTheme.systemOverlayStyle!,
        child: child!,
      ),
    );
  }
}
