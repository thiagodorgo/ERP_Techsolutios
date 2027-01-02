import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'dart:async';

import '../auth/auth_notifier.dart';
import '../bootstrap/bootstrap_repository.dart';
import '../local_db/database_provider.dart';
import '../location/location_consent_store.dart';
import '../location/location_consent_providers.dart';
import '../sync/auto_sync_coordinator.dart';
import '../sync/sync_providers.dart';
import 'open_access_mark.dart';
import 'telemetry_api.dart';
import 'telemetry_capture_service.dart';
import 'telemetry_local_store.dart';
import 'telemetry_retry_gate.dart';
import 'telemetry_signal_source.dart';
import 'telemetry_sync_service.dart';
import '../auth/session_http_client.dart';

/// Buffer Drift dedicado (D-Ω4C-TELE-FLUTTER-BUFFER). Fallback in-memory quando o
/// banco não está montado (espelha o field-location).
final _telemetryFallbackStore = InMemoryTelemetryLocalStore();

final telemetryLocalStoreProvider = Provider<TelemetryLocalStore>((ref) {
  try {
    return DriftTelemetryLocalStore(ref.watch(appDatabaseProvider));
  } catch (_) {
    return _telemetryFallbackStore;
  }
});

final telemetrySignalSourceProvider = Provider<TelemetrySignalSource>(
  (ref) => ConnectivityPlusSignalSource(),
);

/// Gate de consentimento de dispositivo (LGPD cliente) — o MESMO
/// `LocationConsentStore` do B-121 (cujo texto já afirma "Sem background
/// tracking."). O `tracking_consent` do PERFIL é autoridade do servidor (PR-12).
final telemetryConsentStoreProvider = Provider<LocationConsentStore>(
  (ref) => ref.watch(locationConsentStoreProvider),
);

final telemetryApiProvider = Provider<TelemetryApi>((ref) {
  final config = ref.watch(authenticatedApiConfigProvider);
  if (config.accessToken == null) {
    return const PendingTelemetryApi();
  }
  return DioTelemetryApi(sessionHttpClient(ref, config));
});

/// Uma por execução do app, mesmo que o serviço de captura seja refeito.
final openAccessMarkProvider = Provider<OpenAccessMark>(
  (_) => OpenAccessMark(),
);

/// Hora do aparelho usada pela captura (trocada nos testes).
final telemetryClockProvider = Provider<TelemetryClock>((_) => DateTime.now);

/// Serviço de captura — long-lived (mantém o timer de foreground). O gate de
/// permissão `field_location:send` é lido do bootstrap no momento da captura.
final telemetryCaptureServiceProvider = Provider<TelemetryCaptureService>((
  ref,
) {
  return TelemetryCaptureService(
    store: ref.watch(telemetryLocalStoreProvider),
    deviceLocationProvider: ref.watch(deviceLocationProvider),
    consentStore: ref.watch(telemetryConsentStoreProvider),
    signalSource: ref.watch(telemetrySignalSourceProvider),
    currentUserId: () => ref.read(currentSyncUserIdProvider),
    hasLocationSendPermission: () =>
        ref
            .read(bootstrapSessionProvider)
            .asData
            ?.value
            .permissions
            .contains('field_location:send') ??
        false,
    claimBuffer: (tenantId) =>
        ref.read(locationConsentSyncProvider).claimBuffer(tenantId),
    clock: ref.watch(telemetryClockProvider),
    openAccessMark: ref.watch(openAccessMarkProvider),
    onCadence: () => ref.read(pendingPassCadenceProvider).arrived(),
    onHeartbeatQueued: () => unawaited(
      ref.read(autoSyncCoordinatorProvider.notifier).sendPositions(),
    ),
  );
});

final telemetryRetryGateProvider = Provider<TelemetryRetryGate>(
  (_) => TelemetryRetryGate(),
);

final telemetrySyncServiceProvider = Provider<TelemetrySyncService>((ref) {
  final session = ref.watch(
    authStateProvider.select((state) {
      final auth = state.asData?.value;
      return auth?.isAuthenticated == true ? auth?.session : null;
    }),
  );
  final epoch = ref.read(authStateProvider.notifier).epoch;
  return TelemetrySyncService(
    store: ref.watch(telemetryLocalStoreProvider),
    api: ref.watch(telemetryApiProvider),
    retryGate: ref.watch(telemetryRetryGateProvider),
    userId: ref.watch(currentSyncUserIdProvider),
    sessionTenantId: session?.user.tenantId,
    sessionStillLive: () =>
        ref.mounted && ref.read(authStateProvider.notifier).epoch == epoch,
  );
});
