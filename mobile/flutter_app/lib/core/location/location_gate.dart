import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:geolocator/geolocator.dart' as geo;

import '../auth/auth_notifier.dart';
import '../bootstrap/bootstrap_repository.dart';
import '../sync/sync_providers.dart';
import 'geolocator_device_location_provider.dart';
import 'location_consent_providers.dart';
import 'location_consent_store.dart';

enum LocationGateStatus {
  conferindo,
  aberto,
  avisoPendente,
  permissaoPendente,
  permissaoNegadaParaSempre,
  localizacaoExataPendente,
  localizacaoDesligada,
  acessoNaoPermitido,
  erro,
}

/// Regra pura do portão, a única: o [LocationGateNotifier] lê cada entrada em
/// ordem e chama esta função a cada passo. Entrada ainda não lida é `null`;
/// quando a regra precisa dela para decidir, a resposta é
/// [LocationGateStatus.conferindo] (o notifier então lê a próxima). Nada abre
/// sem as quatro leituras: permissão, precisão e serviço desconhecidos falham
/// fechados ([LocationGateStatus.erro]).
LocationGateStatus evaluateLocationGate({
  required LocationConsentStatus consent,
  required geo.LocationPermission? permission,
  required geo.LocationAccuracyStatus? accuracy,
  required bool? serviceEnabled,
  bool accessForbidden = false,
}) {
  if (accessForbidden) return LocationGateStatus.acessoNaoPermitido;
  if (!consent.granted ||
      consent.textVersion != locationConsentTextVersion ||
      consent.needsReconfirm) {
    return LocationGateStatus.avisoPendente;
  }
  if (permission == null) return LocationGateStatus.conferindo;
  if (permission == geo.LocationPermission.denied) {
    return LocationGateStatus.permissaoPendente;
  }
  if (permission == geo.LocationPermission.deniedForever) {
    return LocationGateStatus.permissaoNegadaParaSempre;
  }
  if (permission != geo.LocationPermission.whileInUse &&
      permission != geo.LocationPermission.always) {
    return LocationGateStatus.erro;
  }
  if (accuracy == null) return LocationGateStatus.conferindo;
  if (accuracy == geo.LocationAccuracyStatus.reduced) {
    return LocationGateStatus.localizacaoExataPendente;
  }
  if (accuracy != geo.LocationAccuracyStatus.precise) {
    return LocationGateStatus.erro;
  }
  if (serviceEnabled == null) return LocationGateStatus.conferindo;
  if (!serviceEnabled) return LocationGateStatus.localizacaoDesligada;
  return LocationGateStatus.aberto;
}

@immutable
class LocationGateState {
  const LocationGateState({
    required this.status,
    required this.applies,
    this.consentStatus,
  });

  const LocationGateState.conferindo()
    : status = LocationGateStatus.conferindo,
      applies = true,
      consentStatus = null;

  final LocationGateStatus status;
  final bool applies;
  final LocationConsentStatus? consentStatus;

  bool get isOpen => status == LocationGateStatus.aberto;
  bool get isNeutral => status == LocationGateStatus.conferindo;

  /// Igualdade por valor: o Riverpod só avisa o roteador quando o portão
  /// MUDA. Sem isto, cada releitura publicava um objeto novo, o roteador
  /// refazia o `redirect`, que relia o portão — um laço sem fim.
  @override
  bool operator ==(Object other) =>
      other is LocationGateState &&
      other.status == status &&
      other.applies == applies &&
      _sameConsent(other.consentStatus, consentStatus);

  @override
  int get hashCode => Object.hash(status, applies, _consentHash(consentStatus));
}

bool _sameConsent(LocationConsentStatus? a, LocationConsentStatus? b) {
  if (identical(a, b)) return true;
  if (a == null || b == null) return false;
  return a.hasOwner == b.hasOwner &&
      a.granted == b.granted &&
      a.needsReconfirm == b.needsReconfirm &&
      a.serverState == b.serverState &&
      a.kind == b.kind &&
      a.decidedAt == b.decidedAt &&
      a.registeredAt == b.registeredAt &&
      a.textVersion == b.textVersion;
}

int _consentHash(LocationConsentStatus? c) => c == null
    ? 0
    : Object.hash(
        c.hasOwner,
        c.granted,
        c.needsReconfirm,
        c.serverState,
        c.kind,
        c.decidedAt,
        c.registeredAt,
        c.textVersion,
      );

final locationGateProvider =
    NotifierProvider<LocationGateNotifier, LocationGateState>(
      LocationGateNotifier.new,
    );

class LocationGateNotifier extends Notifier<LocationGateState> {
  LocationConsentChangeSource? _listenedStore;
  GeolocatorLocationPort? _listenedPort;
  StreamSubscription<geo.ServiceStatus>? _serviceSubscription;
  bool _disposeRegistered = false;
  int _generation = 0;

  /// O último "aberto" conferido e a sessão dele. Renovar a sessão mantém a
  /// chave: a tela não sai do lugar enquanto o portão confere de novo.
  LocationGateState? _open;
  String? _openKey;

  LocationGateState _whileChecking() {
    final open = _open;
    return open != null && ref.read(sessionKeyProvider) == _openKey
        ? open
        : const LocationGateState.conferindo();
  }

  void _forgetOpen() {
    _open = null;
    _openKey = null;
  }

  @override
  LocationGateState build() {
    _registerDispose();
    // Uma conferência começada antes desta leitura não vale mais.
    _generation++;
    final auth = ref.watch(authStateProvider);

    // Forma neutra: antes de conhecer a sessão, não toca em armazenamento,
    // localização, bootstrap nem fila.
    if (auth.isLoading || auth.hasError || !auth.hasValue) {
      return const LocationGateState.conferindo();
    }

    final authState = auth.requireValue;
    if (!authState.isAuthenticated) {
      _forgetOpen();
      return const LocationGateState(
        status: LocationGateStatus.aberto,
        applies: false,
      );
    }

    final bootstrap = ref.watch(bootstrapSessionProvider);
    if (bootstrap.isLoading || !bootstrap.hasValue) {
      return bootstrap.hasError
          ? const LocationGateState(
              status: LocationGateStatus.erro,
              applies: true,
            )
          : _whileChecking();
    }

    if (!bootstrap.requireValue.permissions.contains('field_location:send')) {
      _forgetOpen();
      return const LocationGateState(
        status: LocationGateStatus.aberto,
        applies: false,
      );
    }

    _listenForLocalChanges(
      ref.watch(locationConsentStoreProvider),
      ref.watch(geolocatorLocationPortProvider),
    );
    Future<void>.microtask(recheck);
    return _whileChecking();
  }

  void _registerDispose() {
    if (_disposeRegistered) return;
    _disposeRegistered = true;
    ref.onDispose(() {
      _listenedStore?.changes.removeListener(_onConsentChanged);
      unawaited(_serviceSubscription?.cancel());
    });
  }

  void _listenForLocalChanges(
    LocationConsentStore store,
    GeolocatorLocationPort port,
  ) {
    final changeSource = store is LocationConsentChangeSource
        ? store as LocationConsentChangeSource
        : null;
    if (!identical(_listenedStore, changeSource)) {
      _listenedStore?.changes.removeListener(_onConsentChanged);
      _listenedStore = changeSource;
      changeSource?.changes.addListener(_onConsentChanged);
    }
    if (!identical(_listenedPort, port)) {
      _listenedPort = port;
      unawaited(_serviceSubscription?.cancel());
      final statuses = port is LocationGateGeolocatorPort
          ? (port as LocationGateGeolocatorPort).serviceStatusStream()
          : const Stream<geo.ServiceStatus>.empty();
      _serviceSubscription = statuses.listen(
        (_) => unawaited(recheck()),
        onError: (_) => _setError(),
      );
    }
  }

  void _onConsentChanged() => unawaited(recheck());

  void _setError() {
    _forgetOpen();
    state = const LocationGateState(
      status: LocationGateStatus.erro,
      applies: true,
    );
  }

  Future<void> recheck() async {
    final generation = ++_generation;
    final key = ref.read(sessionKeyProvider);
    final auth = ref.read(authStateProvider);
    if (auth.isLoading || auth.hasError || !auth.hasValue) {
      state = const LocationGateState.conferindo();
      return;
    }

    if (!auth.requireValue.isAuthenticated) {
      _forgetOpen();
      state = const LocationGateState(
        status: LocationGateStatus.aberto,
        applies: false,
      );
      return;
    }

    final bootstrap = ref.read(bootstrapSessionProvider);
    if (bootstrap.isLoading || !bootstrap.hasValue) {
      state = bootstrap.hasError
          ? const LocationGateState(
              status: LocationGateStatus.erro,
              applies: true,
            )
          : _whileChecking();
      return;
    }
    if (!bootstrap.requireValue.permissions.contains('field_location:send')) {
      _forgetOpen();
      state = const LocationGateState(
        status: LocationGateStatus.aberto,
        applies: false,
      );
      return;
    }

    final store = ref.read(locationConsentStoreProvider);
    final port = ref.read(geolocatorLocationPortProvider);
    _listenForLocalChanges(store, port);

    try {
      final owner = locationConsentOwnerOf(ref);
      final forbidden =
          owner != null &&
          ref.read(locationConsentSyncProvider).grantForbiddenFor(owner);
      LocationConsentStatus? consent;
      geo.LocationPermission? permission;
      geo.LocationAccuracyStatus? accuracy;
      bool? serviceEnabled;

      // Cada passo lê UMA entrada e pergunta à regra pura; a primeira
      // resposta que não seja "conferindo" é a do portão. Nada é lido além
      // do que a regra precisa (permissão negada não consulta a precisão).
      LocationGateStatus decide() => evaluateLocationGate(
        consent: consent ?? const LocationConsentStatus.withoutOwner(),
        permission: permission,
        accuracy: accuracy,
        serviceEnabled: serviceEnabled,
        accessForbidden: forbidden,
      );
      void publish(LocationGateStatus status) => _publish(
        generation,
        key,
        LocationGateState(
          status: status,
          applies: true,
          consentStatus: consent,
        ),
      );

      if (forbidden) {
        publish(decide());
        return;
      }
      consent = await store.status();
      var status = decide();
      if (status != LocationGateStatus.conferindo) {
        publish(status);
        return;
      }

      permission = await port.checkPermission();
      status = decide();
      if (status != LocationGateStatus.conferindo) {
        publish(status);
        return;
      }

      // Porta sem leitura de precisão não prova "exata": falha fechado.
      accuracy = port is LocationGateGeolocatorPort
          ? await (port as LocationGateGeolocatorPort).locationAccuracy()
          : geo.LocationAccuracyStatus.unknown;
      status = decide();
      if (status != LocationGateStatus.conferindo) {
        publish(status);
        return;
      }

      serviceEnabled = await port.isLocationServiceEnabled();
      status = decide();
      // Com as quatro leituras a regra nunca responde "conferindo"; se
      // responder, é defeito, e o portão fica fechado.
      publish(
        status == LocationGateStatus.conferindo
            ? LocationGateStatus.erro
            : status,
      );
    } catch (_) {
      _publishError(generation, key, null);
    }
  }

  void _publish(int generation, String? key, LocationGateState next) {
    if (generation != _generation) return;
    if (next.isOpen && key != null) {
      _open = next;
      _openKey = key;
    } else {
      _forgetOpen();
    }
    state = next;
  }

  void _publishError(
    int generation,
    String? key,
    LocationConsentStatus? consent,
  ) {
    _publish(
      generation,
      key,
      LocationGateState(
        status: LocationGateStatus.erro,
        applies: true,
        consentStatus: consent,
      ),
    );
  }

  Future<void> acceptNotice() async {
    final tenantId = ref
        .read(bootstrapSessionProvider)
        .asData
        ?.value
        .activeTenant
        .tenantId;
    if (tenantId == null) return;
    await ref.read(locationConsentSyncProvider).accept(tenantId);
    await recheck();
  }

  Future<void> requestPermission() async {
    final port = ref.read(geolocatorLocationPortProvider);
    if (await port.checkPermission() == geo.LocationPermission.denied) {
      await port.requestPermission();
    }
    await recheck();
  }

  Future<void> openAppSettings() async {
    await ref.read(geolocatorLocationPortProvider).openAppSettings();
  }

  Future<void> openLocationSettings() async {
    final port = ref.read(geolocatorLocationPortProvider);
    if (port is LocationGateGeolocatorPort) {
      await (port as LocationGateGeolocatorPort).openLocationSettings();
    } else {
      await port.openAppSettings();
    }
  }
}
