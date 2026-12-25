import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'router.dart';
import '../core/auth/auth_notifier.dart';
import '../core/bootstrap/app_entry_provider.dart';
import '../core/bootstrap/bootstrap_repository.dart';
import '../core/network/connectivity_bridge.dart';
import '../core/location/location_gate.dart';
import '../core/sync/auto_sync_coordinator.dart';
import '../core/telemetry/telemetry_capture_service.dart';
import '../core/telemetry/telemetry_providers.dart';
import '../core/theme/theme_mode_notifier.dart';
import '../shared/brand/patiosul_brand.dart';
import '../shared/theme/erp_mobile_theme.dart';

class ErpMobileApp extends ConsumerStatefulWidget {
  const ErpMobileApp({super.key});

  @override
  ConsumerState<ErpMobileApp> createState() => _ErpMobileAppState();
}

class _ErpMobileAppState extends ConsumerState<ErpMobileApp>
    with WidgetsBindingObserver {
  @override
  void initState() {
    super.initState();
    // Ω4C PR-13 (D-Ω4C-TELE-FLUTTER-FOREGROUND) — observa o ciclo de vida para
    // ligar/desligar a captura de telemetria SÓ em primeiro plano. SEM
    // WorkManager, background service ou isolate.
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    // Garante que nenhum timer de captura sobrevive ao encerramento do app.
    try {
      ref.read(telemetryCaptureServiceProvider).stop();
    } catch (_) {
      // Provider ja descartado — no-op.
    }
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    super.didChangeAppLifecycleState(state);
    switch (state) {
      case AppLifecycleState.resumed:
        _onResumed();
      case AppLifecycleState.paused:
      case AppLifecycleState.detached:
        _onBackgrounded(emitDisconnect: true);
      case AppLifecycleState.inactive:
      case AppLifecycleState.hidden:
        // Transições transitórias: apenas pausa o timer (sem evento de acesso).
        _onBackgrounded(emitDisconnect: false);
    }
  }

  void _onResumed() {
    unawaited(_resumeAfterGateCheck());
  }

  Future<void> _resumeAfterGateCheck() async {
    // B-APP-SO-CAMPO: quem usa o sistema pela web não tem localização capturada.
    if (ref.read(appWebOnlyProvider)) return;
    await ref.read(locationGateProvider.notifier).recheck();
    final tenantId = _activeTenantId();
    if (!_isAuthenticated() ||
        tenantId == null ||
        !ref.read(locationGateProvider).isOpen) {
      return;
    }
    final capture = ref.read(telemetryCaptureServiceProvider);
    capture.start(_activeTenantId);
    // APP_CONNECT (foreground) — de-dup por estado no serviço.
    unawaited(
      capture.recordAppConnect(tenantId: tenantId).catchError((_) => null),
    );
  }

  void _onBackgrounded({required bool emitDisconnect}) {
    final TelemetryCaptureService capture;
    try {
      capture = ref.read(telemetryCaptureServiceProvider);
    } catch (_) {
      return;
    }
    if (emitDisconnect) {
      final tenantId = _activeTenantId();
      if (tenantId != null) {
        capture.recordAppDisconnect(tenantId: tenantId).catchError((_) => null);
      }
    }
    capture.stop();
  }

  String? _activeTenantId() {
    return ref
        .read(bootstrapSessionProvider)
        .asData
        ?.value
        .activeTenant
        .tenantId;
  }

  bool _isAuthenticated() {
    return ref.read(authStateProvider).asData?.value.isAuthenticated ?? false;
  }

  @override
  Widget build(BuildContext context) {
    ref.watch(connectivityBridgeProvider);
    // Arma o auto-sync no root: registra o listener offline->online globalmente
    // (antes so era montado ao abrir Sync/Perfil). `.notifier` evita rebuild do
    // app a cada mudanca de estado do sync. O coordinator ja ignora sessao nula.
    ref.watch(autoSyncCoordinatorProvider.notifier);
    ref.listen<bool>(appWebOnlyProvider, (_, webOnly) {
      if (webOnly) ref.read(telemetryCaptureServiceProvider).stop();
    });
    final router = ref.watch(appRouterProvider);
    // B-APP-TEMAS: o tema pessoal de quem está logado (Claro enquanto lê,
    // nunca o de outra pessoa). Não consulta o tema do sistema.
    final themeState =
        ref.watch(themeModeProvider).asData?.value ??
        const ThemePreferenceState(
          AppThemeMode.light,
          ThemePersistenceStatus.idle,
        );
    final theme = switch (themeState.mode) {
      AppThemeMode.light => ErpMobileTheme.light(),
      AppThemeMode.dark => ErpMobileTheme.dark(),
      AppThemeMode.highContrast => ErpMobileTheme.highContrast(),
    };

    return MaterialApp.router(
      title: patiosulNome,
      theme: theme,
      themeMode: ThemeMode.light,
      // A troca não anima: nenhuma cor intermediária fora da tabela, e o alto
      // contraste não tem animação decorativa.
      themeAnimationDuration: Duration.zero,
      routerConfig: router,
      builder: (context, child) => AnnotatedRegion<SystemUiOverlayStyle>(
        value: theme.appBarTheme.systemOverlayStyle!,
        child: child!,
      ),
    );
  }
}
