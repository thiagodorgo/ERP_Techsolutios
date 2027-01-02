import 'dart:async';
import 'dart:math' as math;

import 'package:uuid/uuid.dart';

import '../config/app_config.dart';
import '../location/device_location_provider.dart';
import '../location/location_consent_store.dart';
import '../sync/arrival_cadence.dart';
import '../sync/sync_models.dart';
import 'open_access_mark.dart';
import 'telemetry_event.dart';
import 'telemetry_local_store.dart';
import 'telemetry_signal_source.dart';

typedef TelemetryIdFactory = String Function();
typedef TelemetryClock = DateTime Function();
typedef TenantIdResolver = String? Function();

enum TelemetryCaptureOutcome {
  queued,
  skippedNoConsent,
  skippedUnavailable,
  skippedDistanceFilter,

  /// A captura estava em voo (esperando GPS, consentimento ou sinal) quando o
  /// app foi para background (`stop`). O ponto é descartado: nada se grava
  /// depois do stop (RN-TELE-MOBILE-05).
  skippedStopped,
}

class TelemetryCaptureResult {
  const TelemetryCaptureResult._(this.outcome, {this.event, this.safeMessage});

  factory TelemetryCaptureResult.queued(TelemetryEvent event) =>
      TelemetryCaptureResult._(TelemetryCaptureOutcome.queued, event: event);

  factory TelemetryCaptureResult.skipped(
    TelemetryCaptureOutcome outcome, [
    String? safeMessage,
  ]) => TelemetryCaptureResult._(outcome, safeMessage: safeMessage);

  final TelemetryCaptureOutcome outcome;
  final TelemetryEvent? event;
  final String? safeMessage;

  bool get isQueued => outcome == TelemetryCaptureOutcome.queued;
}

/// Serviço de captura de telemetria. Coleta heartbeat (GPS consent-gated) numa
/// cadência + `distanceFilter`, e emite os eventos de ciclo (connect/disconnect)
/// e recusa. Uma só [ArrivalCadence], enquanto `start()` estiver ativo — também
/// com o app minimizado (D-DONO-2512-APP-TRES-RESPOSTAS): a posição que chega
/// do [ContinuousLocationTracker] mantém a cadência se o relógio do app dormir.
///  NÃO usa WorkManager nem isolate:
/// app encerrado, nada é capturado.
class TelemetryCaptureService {
  TelemetryCaptureService({
    required TelemetryLocalStore store,
    required DeviceLocationProvider deviceLocationProvider,
    required LocationConsentStore consentStore,
    required TelemetrySignalSource signalSource,
    required bool Function() hasLocationSendPermission,
    required String? Function() currentUserId,
    TelemetryIdFactory? idFactory,
    TelemetryClock? clock,
    this.appVersion = kAppVersion,
    this.heartbeatInterval = const Duration(seconds: 60),
    this.distanceFilterMeters = 25,
    this.onHeartbeatQueued,
    this.claimBuffer,
    this.openAccessMark,
    this.onCadence,
  }) : _store = store,
       _deviceLocationProvider = deviceLocationProvider,
       _consentStore = consentStore,
       _signalSource = signalSource,
       _hasLocationSendPermission = hasLocationSendPermission,
       _currentUserId = currentUserId,
       _idFactory = idFactory ?? const Uuid().v4,
       _clock = clock ?? DateTime.now;

  final TelemetryLocalStore _store;
  final DeviceLocationProvider _deviceLocationProvider;
  final LocationConsentStore _consentStore;
  final TelemetrySignalSource _signalSource;
  final bool Function() _hasLocationSendPermission;
  final String? Function() _currentUserId;
  final TelemetryIdFactory _idFactory;
  final TelemetryClock _clock;
  final String appVersion;
  final Duration heartbeatInterval;
  final double distanceFilterMeters;

  /// Chamado depois de guardar uma posição, para ela sair logo.
  final void Function()? onHeartbeatQueued;

  /// Confere a sessão e identifica a fila manual antes de capturar.
  final Future<bool> Function(String tenantId)? claimBuffer;

  /// A marca do acesso aberto, para a saída não se perder com o app fechado.
  final OpenAccessMark? openAccessMark;

  /// Chamado ao fim de cada vez da cadência, com ou sem ponto novo: o que está
  /// guardado sai mesmo com a pessoa parada.
  final void Function()? onCadence;

  ArrivalCadence? _cadence;
  TenantIdResolver? _tenantIdResolver;
  bool _active = false;

  /// Muda a cada `stop`. A captura que começou num ciclo de primeiro plano só
  /// grava se ainda for o mesmo ciclo quando chegar a hora de gravar.
  int _foregroundCycle = 0;
  ({String tenantId, String userId})? _connectedOwner;
  String? _lastPositionUserId;
  double? _lastLat;
  double? _lastLng;
  final Set<String> _refusalKeys = <String>{};

  bool get isCapturing => _active;

  /// Liga o timer de captura em primeiro plano. Idempotente: chamadas repetidas
  /// enquanto ativo não empilham timers.
  void start(TenantIdResolver tenantIdResolver) {
    _active = true;
    _tenantIdResolver = tenantIdResolver;
    final cadence = _cadence ??= ArrivalCadence(
      interval: heartbeatInterval,
      clock: _clock,
      run: () => _onTick(),
    );
    cadence.start();
    final provider = _deviceLocationProvider;
    if (provider is ContinuousLocationTracker) {
      final tracker = provider as ContinuousLocationTracker;
      // Sem a permissão de enviar, o aparelho não é mantido ligado.
      _hasLocationSendPermission()
          ? tracker.startTracking(onPosition: cadence.arrived)
          : tracker.stopTracking();
    }
  }

  /// Para o timer e o fluxo contínuo ("Sair", sessão encerrada, troca de
  /// organização, portão fechado, app encerrado). Nenhum ponto é capturado
  /// após o stop (RN-TELE-MOBILE-05).
  void stop() {
    _active = false;
    _foregroundCycle++;
    _cadence?.stop();
    final provider = _deviceLocationProvider;
    if (provider is ContinuousLocationTracker) {
      (provider as ContinuousLocationTracker).stopTracking();
    }
    _lastPositionUserId = null;
    _lastLat = null;
    _lastLng = null;
  }

  Future<void> _onTick() async {
    if (!_active) return;
    final cycle = _foregroundCycle;
    final tenantId = _tenantIdResolver?.call();
    if (tenantId == null || tenantId.trim().isEmpty) return;
    try {
      await captureHeartbeat(
        tenantId: tenantId,
        stillInForeground: () => _active && cycle == _foregroundCycle,
      );
    } catch (_) {
      // Captura nunca derruba o app; falhas ficam no buffer/no-op honesto.
    }
    if (!_active || cycle != _foregroundCycle) return;
    try {
      await _markAccess();
    } catch (_) {
      // A marca do acesso também não derruba o app.
    }
    if (_active && cycle == _foregroundCycle) onCadence?.call();
  }

  /// Captura um heartbeat GPS. **Gate de consentimento do cliente**
  /// (D-Ω4C-TELE-FLUTTER-CONSENT): sem `field_location:send` OU sem consentimento
  /// de dispositivo → NADA de localização é tocada (retorna `skippedNoConsent`,
  /// zero coordenada no buffer).
  ///
  /// `stillInForeground` é a prova do ciclo de primeiro plano: quando vem do
  /// timer, ela é conferida depois da última espera e antes de gravar, porque o
  /// `stop` pode acontecer enquanto o GPS ainda responde.
  Future<TelemetryCaptureResult> captureHeartbeat({
    required String tenantId,
    bool Function()? stillInForeground,
  }) async {
    if (!_hasLocationSendPermission()) {
      return TelemetryCaptureResult.skipped(
        TelemetryCaptureOutcome.skippedNoConsent,
      );
    }
    final userId = _currentUserId();
    if (userId == null || userId.isEmpty) {
      return TelemetryCaptureResult.skipped(
        TelemetryCaptureOutcome.skippedUnavailable,
      );
    }
    if (!await _consentStore.hasAcceptedManualCapture()) {
      return TelemetryCaptureResult.skipped(
        TelemetryCaptureOutcome.skippedNoConsent,
      );
    }

    final claim = claimBuffer;
    if (claim != null && !await claim(tenantId)) {
      return TelemetryCaptureResult.skipped(
        TelemetryCaptureOutcome.skippedUnavailable,
      );
    }

    if (_currentUserId() != userId) {
      return TelemetryCaptureResult.skipped(
        TelemetryCaptureOutcome.skippedStopped,
      );
    }
    final reading = await _deviceLocationProvider.currentLocation();
    if (!reading.isAvailable || reading.fix == null) {
      return TelemetryCaptureResult.skipped(
        TelemetryCaptureOutcome.skippedUnavailable,
        reading.safeMessage,
      );
    }

    final fix = reading.fix!;
    if (distanceFilterMeters > 0 &&
        _lastPositionUserId == userId &&
        _lastLat != null &&
        _lastLng != null) {
      final moved = _distanceMeters(
        _lastLat!,
        _lastLng!,
        fix.latitude,
        fix.longitude,
      );
      if (moved < distanceFilterMeters) {
        return TelemetryCaptureResult.skipped(
          TelemetryCaptureOutcome.skippedDistanceFilter,
        );
      }
    }

    final id = _idFactory();
    final event = TelemetryEvent(
      localId: id,
      tenantId: tenantId,
      userId: userId,
      clientActionId: id,
      eventType: TelemetryEventType.heartbeat,
      capturedAt: fix.recordedAt,
      latitude: fix.latitude,
      longitude: fix.longitude,
      accuracyMeters: fix.accuracyMeters,
      speedKmh: fix.speedMetersPerSecond == null
          ? null
          : fix.speedMetersPerSecond! * 3.6,
      signalType: await _signalSource.currentSignal(),
      appVersion: appVersion,
      syncStatus: SyncStatus.pending,
      retryCount: 0,
      createdAt: _clock().toUtc(),
    );
    // RN-TELE-MOBILE-05: depois da última espera, nada se grava se o app já foi
    // para background. A conferência e a chamada de gravação são síncronas, então
    // um `stop` não cabe entre elas.
    if (_currentUserId() != userId || stillInForeground?.call() == false) {
      return TelemetryCaptureResult.skipped(
        TelemetryCaptureOutcome.skippedStopped,
      );
    }
    await _store.enqueue(event);
    if (_currentUserId() != userId || stillInForeground?.call() == false) {
      return TelemetryCaptureResult.queued(event);
    }
    _lastPositionUserId = userId;
    _lastLat = fix.latitude;
    _lastLng = fix.longitude;
    onHeartbeatQueued?.call();
    return TelemetryCaptureResult.queued(event);
  }

  /// APP_CONNECT (login / foreground). De-dup por estado — não emite connect
  /// repetido enquanto já conectado (D-Ω4C-TELE-FLUTTER-EVENTS).
  Future<TelemetryEvent?> recordAppConnect({required String tenantId}) async {
    final userId = _currentUserId();
    if (userId == null || userId.isEmpty) return null;
    final owner = (tenantId: tenantId, userId: userId);
    if (_connectedOwner == owner) return null;
    _connectedOwner = owner;
    final event = await _enqueueNonGpsEvent(
      tenantId: tenantId,
      userId: userId,
      eventType: TelemetryEventType.appConnect,
    );
    await _markAccess();
    return event;
  }

  /// Guarda o acesso aberto com a hora de agora (ou apaga a marca, sem acesso
  /// aberto) e registra a saída que a execução anterior não conseguiu gravar.
  Future<void> _markAccess() async {
    final mark = openAccessMark;
    if (mark == null) return;
    final left = await mark.takeLeftover();
    if (left != null) {
      await _enqueueNonGpsEvent(
        tenantId: left.tenantId,
        userId: left.userId,
        eventType: TelemetryEventType.appDisconnect,
        capturedAt: left.lastSeenAt,
      );
    }
    await mark.write(_openAccess);
  }

  OpenAccess? _openAccess() {
    final owner = _connectedOwner;
    if (owner == null) return null;
    return (
      tenantId: owner.tenantId,
      userId: owner.userId,
      lastSeenAt: _clock().toUtc(),
    );
  }

  /// APP_DISCONNECT (saída, app fechado, localização interrompida). De-dup por
  /// estado.
  Future<TelemetryEvent?> recordAppDisconnect({
    required String tenantId,
  }) async {
    final owner = _connectedOwner;
    if (owner == null || owner.tenantId != tenantId) return null;
    _connectedOwner = null;
    // A troca de organização registra a saída depois de trocar a sessão.
    final event = await _enqueueNonGpsEvent(
      tenantId: tenantId,
      userId: owner.userId,
      eventType: TelemetryEventType.appDisconnect,
    );
    await _markAccess();
    return event;
  }

  /// SERVICE_REFUSAL — emitido no ponto de recusa do fluxo de OS
  /// (`reportUnableToStart`). `workOrderId` só entra se for UUID REAL de servidor
  /// (nunca id local `wo-local-*`). De-dup por (OS, motivo).
  Future<TelemetryEvent?> recordServiceRefusal({
    required String tenantId,
    required String? workOrderServerId,
    required String reason,
  }) async {
    final userId = _currentUserId();
    if (userId == null || userId.isEmpty) return null;
    final serverId = _validUuidOrNull(workOrderServerId);
    final key = '$userId|${serverId ?? '-'}|$reason';
    if (_refusalKeys.contains(key)) return null;
    _refusalKeys.add(key);
    return _enqueueNonGpsEvent(
      tenantId: tenantId,
      userId: userId,
      eventType: TelemetryEventType.serviceRefusal,
      workOrderId: serverId,
      refusalReason: reason,
    );
  }

  Future<TelemetryEvent> _enqueueNonGpsEvent({
    required String tenantId,
    required String userId,
    required TelemetryEventType eventType,
    String? workOrderId,
    String? refusalReason,
    DateTime? capturedAt,
  }) async {
    final now = _clock().toUtc();
    final id = _idFactory();
    final event = TelemetryEvent(
      localId: id,
      tenantId: tenantId,
      userId: userId,
      clientActionId: id,
      eventType: eventType,
      capturedAt: capturedAt ?? now,
      signalType: await _signalSource.currentSignal(),
      appVersion: appVersion,
      workOrderId: workOrderId,
      refusalReason: refusalReason,
      syncStatus: SyncStatus.pending,
      retryCount: 0,
      createdAt: now,
    );
    await _store.enqueue(event);
    return event;
  }
}

final _uuidPattern = RegExp(
  r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
  caseSensitive: false,
);

String? _validUuidOrNull(String? value) {
  if (value == null) return null;
  final normalized = value.trim();
  if (normalized.isEmpty || !_uuidPattern.hasMatch(normalized)) return null;
  return normalized;
}

double _distanceMeters(double lat1, double lng1, double lat2, double lng2) {
  const earthRadius = 6371000.0; // metros
  final dLat = _toRadians(lat2 - lat1);
  final dLng = _toRadians(lng2 - lng1);
  final a =
      math.sin(dLat / 2) * math.sin(dLat / 2) +
      math.cos(_toRadians(lat1)) *
          math.cos(_toRadians(lat2)) *
          math.sin(dLng / 2) *
          math.sin(dLng / 2);
  final c = 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a));
  return earthRadius * c;
}

double _toRadians(double degrees) => degrees * math.pi / 180.0;
