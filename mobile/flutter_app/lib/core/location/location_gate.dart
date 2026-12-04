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

/// Regra pura do portão. Valores ainda não lidos são `null`; eles só podem
/// aparecer depois de uma condição anterior já ter fechado o acesso.
LocationGateStatus evaluateLocationGate({
  required LocationConsentStatus consent,
  required geo.LocationPermission permission,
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
  if (accuracy == geo.LocationAccuracyStatus.reduced) {
    return LocationGateStatus.localizacaoExataPendente;
  }
  if (accuracy != geo.LocationAccuracyStatus.precise) {
    return LocationGateStatus.erro;
  }
  if (serviceEnabled == false) {
    return LocationGateStatus.localizacaoDesligada;
  }
  if (serviceEnabled != true) return LocationGateStatus.erro;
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
}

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

  @override
  LocationGateState build() {
    _registerDispose();
    final auth = ref.watch(authStateProvider);

    // Forma neutra: antes de conhecer a sessão, não toca em armazenamento,
    // localização, bootstrap nem fila.
    if (auth.isLoading || auth.hasError || !auth.hasValue) {
      return const LocationGateState.conferindo();
    }

    final authState = auth.requireValue;
    if (!authState.isAuthenticated) {
      return const LocationGateState(
        status: LocationGateStatus.aberto,
        applies: false,
      );
    }

    final bootstrap = ref.watch(bootstrapSessionProvider);
    if (bootstrap.isLoading || !bootstrap.hasValue) {
      return LocationGateState(
        status: bootstrap.hasError
            ? LocationGateStatus.erro
            : LocationGateStatus.conferindo,
        applies: true,
      );
    }

    if (!bootstrap.requireValue.permissions.contains('field_location:send')) {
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
    return const LocationGateState.conferindo();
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
    state = const LocationGateState(
      status: LocationGateStatus.erro,
      applies: true,
    );
  }

  Future<void> recheck() async {
    final generation = ++_generation;
    final auth = ref.read(authStateProvider);
    if (auth.isLoading || auth.hasError || !auth.hasValue) {
      state = const LocationGateState.conferindo();
      return;
    }

    if (!auth.requireValue.isAuthenticated) {
      state = const LocationGateState(
        status: LocationGateStatus.aberto,
        applies: false,
      );
      return;
    }

    final bootstrap = ref.read(bootstrapSessionProvider);
    if (bootstrap.isLoading || !bootstrap.hasValue) {
      state = LocationGateState(
        status: bootstrap.hasError
            ? LocationGateStatus.erro
            : LocationGateStatus.conferindo,
        applies: true,
      );
      return;
    }
    if (!bootstrap.requireValue.permissions.contains('field_location:send')) {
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
      if (owner != null &&
          ref.read(locationConsentSyncProvider).grantForbiddenFor(owner)) {
        _publish(
          generation,
          const LocationGateState(
            status: LocationGateStatus.acessoNaoPermitido,
            applies: true,
          ),
        );
        return;
      }

      final consent = await store.status();
      if (!consent.granted ||
          consent.textVersion != locationConsentTextVersion ||
          consent.needsReconfirm) {
        _publish(
          generation,
          LocationGateState(
            status: LocationGateStatus.avisoPendente,
            applies: true,
            consentStatus: consent,
          ),
        );
        return;
      }

      final permission = await port.checkPermission();
      if (permission == geo.LocationPermission.denied) {
        _publish(
          generation,
          LocationGateState(
            status: LocationGateStatus.permissaoPendente,
            applies: true,
            consentStatus: consent,
          ),
        );
        return;
      }
      if (permission == geo.LocationPermission.deniedForever) {
        _publish(
          generation,
          LocationGateState(
            status: LocationGateStatus.permissaoNegadaParaSempre,
            applies: true,
            consentStatus: consent,
          ),
        );
        return;
      }
      if (permission != geo.LocationPermission.whileInUse &&
          permission != geo.LocationPermission.always) {
        _publishError(generation, consent);
        return;
      }

      final accuracy = port is LocationGateGeolocatorPort
          ? await (port as LocationGateGeolocatorPort).locationAccuracy()
          : geo.LocationAccuracyStatus.precise;
      if (accuracy == geo.LocationAccuracyStatus.reduced) {
        _publish(
          generation,
          LocationGateState(
            status: LocationGateStatus.localizacaoExataPendente,
            applies: true,
            consentStatus: consent,
          ),
        );
        return;
      }
      if (accuracy != geo.LocationAccuracyStatus.precise) {
        _publishError(generation, consent);
        return;
      }

      if (!await port.isLocationServiceEnabled()) {
        _publish(
          generation,
          LocationGateState(
            status: LocationGateStatus.localizacaoDesligada,
            applies: true,
            consentStatus: consent,
          ),
        );
        return;
      }

      _publish(
        generation,
        LocationGateState(
          status: LocationGateStatus.aberto,
          applies: true,
          consentStatus: consent,
        ),
      );
    } catch (_) {
      _publishError(generation, null);
    }
  }

  void _publish(int generation, LocationGateState next) {
    if (generation == _generation) state = next;
  }

  void _publishError(int generation, LocationConsentStatus? consent) {
    _publish(
      generation,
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
