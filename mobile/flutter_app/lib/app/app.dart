import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'router.dart';
import '../core/auth/auth_notifier.dart';
import '../core/bootstrap/app_entry_provider.dart';
import '../core/bootstrap/bootstrap_repository.dart';
import '../core/config/app_config.dart';
import '../core/network/connectivity_bridge.dart';
import '../core/location/location_consent_providers.dart';
import '../core/location/location_gate.dart';
import '../core/sync/auto_sync_coordinator.dart';
import '../core/telemetry/telemetry_capture_service.dart';
import '../core/telemetry/telemetry_providers.dart';
import '../core/theme/theme_mode_notifier.dart';
import '../shared/brand/patiosul_brand.dart';
import '../shared/theme/erp_mobile_theme.dart';
import '../shared/ui/camera_blocked_notice.dart';

class ErpMobileApp extends ConsumerStatefulWidget {
  // O ponto de entrada usa const, então a falta do define falha na compilação.
  const ErpMobileApp({super.key})
    : assert(
        !kReleaseMode || kIsDevMode || kErpWebOrigin != '',
        'Defina ERP_WEB_ORIGIN com a origem do console ERP '
        '(--dart-define=ERP_WEB_ORIGIN=https://app.exemplo.com.br).',
      );

  @override
  ConsumerState<ErpMobileApp> createState() => _ErpMobileAppState();
}

class _ErpMobileAppState extends ConsumerState<ErpMobileApp>
    with WidgetsBindingObserver {
  bool _foreground = true;
  int _lifecycleGeneration = 0;
  String? _captureOwner;
  TelemetryCaptureService? _activeCapture;
  String? _captureTenant;
  Timer? _pendingTimer;
  bool _sendsPositions = false;

  @override
  void initState() {
    super.initState();
    // Ω4C PR-13 (D-Ω4C-TELE-FLUTTER-FOREGROUND) — observa o ciclo de vida para
    // ligar a captura de telemetria (sempre com o app aberto) e registrar os
    // acessos. Minimizado, a captura segue (D-DONO-2512-APP-TRES-RESPOSTAS);
    // encerrado, para. SEM WorkManager ou isolate.
    WidgetsBinding.instance.addObserver(this);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _reconcileCapture();
    });
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _stopCapture();
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    super.didChangeAppLifecycleState(state);
    switch (state) {
      case AppLifecycleState.resumed:
        _onResumed();
      case AppLifecycleState.paused:
        // Tela apagada ou app minimizado: com a localização seguindo, a pessoa
        // continua conectada.
        _onBackgrounded(emitDisconnect: !_sendsPositions);
      case AppLifecycleState.detached:
        _onBackgrounded(emitDisconnect: true);
        _stopCapture();
      case AppLifecycleState.inactive:
      case AppLifecycleState.hidden:
        // Transições transitórias: sem evento de acesso.
        _onBackgrounded(emitDisconnect: false);
    }
  }

  void _onResumed() {
    final generation = ++_lifecycleGeneration;
    unawaited(_resumeAfterGateCheck(generation));
  }

  Future<void> _resumeAfterGateCheck(int generation) async {
    // B-APP-SO-CAMPO: quem usa o sistema pela web não passa pelo portão de
    // localização; o reconcile abaixo mantém a captura desligada.
    if (!ref.read(appWebOnlyProvider)) {
      await ref.read(locationGateProvider.notifier).recheck();
    }
    if (!mounted || generation != _lifecycleGeneration) return;
    _foreground = true;
    _reconcileCapture();
    _recordConnect();
    _syncNow();
  }

  /// Passada completa (o coordinator ignora sessão nula e passada em curso).
  /// Quem não envia localização só dispara a passada se a fila tiver algo.
  void _syncNow() {
    if (_activeCapture == null) return;
    final coordinator = ref.read(autoSyncCoordinatorProvider.notifier);
    unawaited(
      _sendsPositions
          ? coordinator.syncAutomatic()
          : coordinator.syncIfPending(positions: false, tired: true),
    );
  }

  /// APP_CONNECT (de-dup por estado no serviço).
  void _recordConnect() {
    final tenantId = _captureTenant;
    if (tenantId == null) return;
    unawaited(
      _activeCapture
          ?.recordAppConnect(tenantId: tenantId)
          .catchError((_) => null),
    );
  }

  void _stopCapture() {
    _pendingTimer?.cancel();
    _pendingTimer = null;
    _activeCapture?.stop();
    _activeCapture = null;
    _captureOwner = null;
    _captureTenant = null;
  }

  void _reconcileCapture() {
    if (!mounted) return;
    final auth = ref.read(authStateProvider).asData?.value;
    final session = auth?.session;
    // `value`: uma releitura do bootstrap não desliga a captura minimizada.
    final bootstrap = ref.read(bootstrapSessionProvider).value;
    final gate = ref.read(locationGateProvider);
    if (auth == null ||
        !auth.isAuthenticated ||
        session == null ||
        bootstrap == null ||
        ref.read(appWebOnlyProvider) ||
        bootstrap.user.userId != session.user.sub ||
        bootstrap.activeTenant.tenantId != session.user.tenantId) {
      _stopCapture();
      return;
    }
    if (!gate.isOpen) {
      // Sem a permissão ou com a localização desligada, o rastreamento acabou:
      // é saída. Enquanto o portão só confere, ainda não se sabe.
      if (!gate.isNeutral) _recordDisconnect(sendNow: true);
      _stopCapture();
      return;
    }
    final sessionKey = sessionKeyOfState(auth);
    if (sessionKey == null) {
      _stopCapture();
      return;
    }
    final sends = bootstrap.permissions.contains('field_location:send');
    final owner = '$sessionKey|$sends';
    final capture = ref.read(telemetryCaptureServiceProvider);
    if (_captureOwner == owner && identical(_activeCapture, capture)) return;
    _stopCapture();
    // A captura só NASCE com o app aberto; minimizado, a que existe segue.
    if (!_foreground) return;
    // Enquanto a resposta chega, a autorização explícita desta sessão pode
    // antecipar só a captura de quem tem permissão para enviar localização.
    if (!ref.read(appEntryKnownProvider) &&
        !(sends &&
            bootstrap.mobileAppAllowed == true &&
            bootstrapBelongsTo(bootstrap, session))) {
      return;
    }
    // A leitura acima pode avisar um ouvinte que reentra aqui e já ligou a
    // captura: sem isto ficava um segundo relógio de envio, sem dono.
    if (_captureOwner == owner && identical(_activeCapture, capture)) return;
    _captureOwner = owner;
    _sendsPositions = sends;
    _captureTenant = session.user.tenantId;
    _activeCapture = capture;
    // As posições guardadas de outra pessoa não saem nesta sessão.
    unawaited(
      ref.read(locationConsentSyncProvider).claimBuffer(session.user.tenantId),
    );
    capture.start(_activeTenantId);
    _recordConnect();
    _pendingTimer = Timer.periodic(
      const Duration(minutes: 1),
      (timer) => unawaited(
        ref
            .read(autoSyncCoordinatorProvider.notifier)
            .syncIfPending(tired: timer.tick % 5 == 0),
      ),
    );
    // Depois do login: a fila que já existia sai sem toque.
    scheduleMicrotask(() {
      if (mounted) _syncNow();
    });
  }

  void _onBackgrounded({required bool emitDisconnect}) {
    _foreground = false;
    _lifecycleGeneration++;
    if (emitDisconnect) _recordDisconnect();
  }

  /// APP_DISCONNECT (de-dup por estado no serviço). [sendNow]: a captura vai
  /// parar, e com ela a passada de um minuto que levaria a saída.
  void _recordDisconnect({bool sendNow = false}) {
    final tenantId = _captureTenant;
    final capture = _activeCapture;
    if (tenantId == null || capture == null) return;
    unawaited(
      capture
          .recordAppDisconnect(tenantId: tenantId)
          .then((event) async {
            if (!sendNow || event == null || !mounted) return;
            await ref
                .read(autoSyncCoordinatorProvider.notifier)
                .sendPositions();
          })
          .catchError((_) {}),
    );
  }

  String? _activeTenantId() {
    return ref
        .read(bootstrapSessionProvider)
        .asData
        ?.value
        .activeTenant
        .tenantId;
  }

  @override
  Widget build(BuildContext context) {
    ref.listen(authStateProvider, (_, _) => _reconcileCapture());
    ref.listen(bootstrapSessionProvider, (_, _) => _reconcileCapture());
    ref.listen(locationGateProvider, (_, _) => _reconcileCapture());
    ref.listen(telemetryCaptureServiceProvider, (_, _) => _reconcileCapture());
    ref.watch(connectivityBridgeProvider);
    // Arma o auto-sync no root: registra o listener offline->online globalmente
    // (antes so era montado ao abrir Sync/Perfil). `.notifier` evita rebuild do
    // app a cada mudanca de estado do sync. O coordinator ja ignora sessao nula.
    ref.watch(autoSyncCoordinatorProvider.notifier);
    ref.listen(appWebOnlyProvider, (_, _) => _reconcileCapture());
    ref.listen(appEntryKnownProvider, (_, _) => _reconcileCapture());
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
      // Calendário, menus de texto e avisos do sistema em português.
      locale: const Locale('pt', 'BR'),
      supportedLocales: const [Locale('pt', 'BR')],
      localizationsDelegates: GlobalMaterialLocalizations.delegates,
      title: patiosulNome,
      theme: theme,
      themeMode: ThemeMode.light,
      // A troca não anima: nenhuma cor intermediária fora da tabela, e o alto
      // contraste não tem animação decorativa.
      themeAnimationDuration: Duration.zero,
      routerConfig: router,
      builder: (context, child) => AnnotatedRegion<SystemUiOverlayStyle>(
        value: theme.appBarTheme.systemOverlayStyle!,
        child: CameraBlockedNotice(
          navigatorKey: router.routerDelegate.navigatorKey,
          child: child!,
        ),
      ),
    );
  }
}
