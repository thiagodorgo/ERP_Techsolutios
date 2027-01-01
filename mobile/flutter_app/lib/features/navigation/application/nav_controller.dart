import 'dart:async';

import 'package:flutter/foundation.dart';

import '../data/nav_fix_source.dart';
import '../data/nav_route_source.dart';
import '../data/nav_screen_awake.dart';
import '../data/nav_voice.dart';
import '../domain/nav_contract.dart';

enum NavPhase { locating, loading, navigating, arrived, error, closed }

/// Uma viagem em memória. Pausar o app não cancela a assinatura de localização.
class NavController extends ChangeNotifier {
  NavController({
    required this.workOrderId,
    required this.leg,
    required this.engine,
    required this.routes,
    required this.fixes,
    required this.voice,
    required this.awake,
    required bool online,
    DateTime Function()? now,
  }) : _online = online,
       _now = now ?? DateTime.now;

  final String workOrderId;
  final NavLeg leg;
  final NavEngine engine;
  final NavRouteSource routes;
  final NavFixSource fixes;
  final NavVoice voice;
  final NavScreenAwake awake;
  final DateTime Function() _now;
  static const maxRecalculations = 3;
  static const recalculateInterval = Duration(seconds: 30);
  NavPhase phase = NavPhase.locating;
  NavRoute? route;
  NavState? progress;
  String? message;
  int recalculations = 0;
  int _starts = 0;
  bool _online;
  bool _busy = false;
  bool _closed = false;
  int _locationEpoch = 0;
  bool _foreground = true;
  bool _limited = false;
  NavFix? _fix;
  DateTime? _lastRecalculation;
  StreamSubscription<NavFix>? _subscription;
  Timer? _locatingTimeout;
  Future<void> _effects = Future.value();

  bool get online => _online;
  double get heading =>
      (_fix?.headingDegrees ?? -1) < 0 ? 0 : _fix!.headingDegrees % 360;
  bool get muted => voice.muted;
  bool get canRetry =>
      !_closed && !_limited && !_busy && _starts < 3 && _online;

  void reportDeviceWarning(String warning) {
    if (_closed) return;
    message = warning;
    notifyListeners();
  }

  void setForeground(bool value) {
    if (_closed || value == _foreground) return;
    _foreground = value;
    _effect(() async {
      if (!_closed && _foreground && phase == NavPhase.navigating) {
        await awake.enable();
      } else {
        await awake.disable();
      }
    });
  }

  void _stopVoice() {
    unawaited(
      voice.stop().catchError((Object _) {
        reportDeviceWarning('Não foi possível encerrar a voz.');
      }),
    );
  }

  void start() {
    if (_closed || _subscription != null) return;
    _locationEpoch++;
    _locatingTimeout?.cancel();
    _locatingTimeout = Timer(const Duration(seconds: 20), () {
      if (!_closed && _fix == null) {
        phase = NavPhase.error;
        message =
            'Não foi possível obter sua posição. Confira a localização e o consentimento.';
        notifyListeners();
      }
    });
    try {
      _subscription = fixes.watch().listen(
        _onFix,
        onError: (Object _) {
          if (_closed) return;
          message =
              'Localização indisponível. Confira a permissão e o consentimento.';
          if (route == null) phase = NavPhase.error;
          notifyListeners();
        },
        onDone: () {
          if (_closed || phase == NavPhase.arrived) return;
          _locationEpoch++;
          _subscription = null;
          _fix = null;
          _locatingTimeout?.cancel();
          message =
              'Localização interrompida. Confira a permissão e o consentimento.';
          phase = NavPhase.error;
          _stopVoice();
          _effect(awake.disable);
          notifyListeners();
        },
      );
    } catch (_) {
      phase = NavPhase.error;
      message =
          'Localização indisponível. Confira a permissão e o consentimento.';
      notifyListeners();
    }
  }

  void setOnline(bool value) {
    if (_closed || _online == value) return;
    _online = value;
    notifyListeners();
  }

  bool _validFix(NavFix fix) =>
      fix.point.latitude.isFinite &&
      fix.point.longitude.isFinite &&
      fix.point.latitude.abs() <= 90 &&
      fix.point.longitude.abs() <= 180 &&
      fix.accuracyMeters.isFinite &&
      fix.accuracyMeters >= 0 &&
      fix.headingDegrees.isFinite &&
      fix.speedMps.isFinite;

  void _onFix(NavFix fix) {
    if (_closed || phase == NavPhase.arrived || !_validFix(fix)) return;
    _fix = fix;
    _locatingTimeout?.cancel();
    if (route == null) {
      if (!_busy && _starts == 0) unawaited(_fetch(NavRouteReason.start));
      return;
    }
    if (phase != NavPhase.navigating) {
      phase = NavPhase.navigating;
      _effect(() async {
        if (!_closed && _foreground && phase == NavPhase.navigating) {
          await awake.enable();
        }
      });
    }
    progress = engine.update(fix);
    final current = progress!;
    if (current.status == NavStatus.arrived) {
      _locationEpoch++;
      phase = NavPhase.arrived;
      message = null;
      unawaited(_subscription?.cancel());
      _stopVoice();
      _effect(() async {
        await awake.disable();
      });
    } else {
      final say = current.say;
      if (say != null && !muted) {
        unawaited(
          voice.say(say).catchError((Object _) {
            reportDeviceWarning('Falha na voz. Siga as instruções na tela.');
          }),
        );
      }
      if (current.status == NavStatus.offRoute) {
        unawaited(_fetch(NavRouteReason.offRoute));
      }
    }
    notifyListeners();
  }

  Future<void> retry() async {
    if (!canRetry) return;
    if (_fix == null || _subscription == null) {
      await _subscription?.cancel();
      _subscription = null;
      phase = NavPhase.locating;
      message = null;
      notifyListeners();
      start();
      return;
    }
    await _fetch(
      route == null ? NavRouteReason.start : NavRouteReason.offRoute,
    );
  }

  Future<void> _fetch(NavRouteReason reason) async {
    final fix = _fix;
    final locationEpoch = _locationEpoch;
    if (_closed ||
        _busy ||
        fix == null ||
        phase == NavPhase.arrived ||
        _limited) {
      return;
    }
    if (!_online) {
      if (route == null) {
        phase = NavPhase.error;
        message = 'Conecte-se para carregar a rota.';
        notifyListeners();
      }
      return;
    }
    if (reason == NavRouteReason.offRoute) {
      final now = _now();
      if (recalculations >= maxRecalculations) {
        message =
            'Limite de recálculos atingido. Use Abrir no GPS se precisar.';
        notifyListeners();
        return;
      }
      if (_lastRecalculation != null &&
          now.difference(_lastRecalculation!) < recalculateInterval) {
        return;
      }
      _lastRecalculation = now;
      recalculations++;
      message = 'Recalculando rota…';
    } else {
      if (_starts >= 3) return;
      _starts++;
      phase = NavPhase.loading;
      message = null;
    }
    _busy = true;
    notifyListeners();
    try {
      final loaded = await routes
          .fetch(workOrderId: workOrderId, leg: leg, from: fix, reason: reason)
          .timeout(const Duration(seconds: 20));
      if (_closed || locationEpoch != _locationEpoch) return;
      engine.load(loaded);
      route = loaded;
      phase = NavPhase.navigating;
      message = null;
      _effect(() async {
        if (!_closed && _foreground && phase == NavPhase.navigating) {
          await awake.enable();
        }
      });
      _onFix(_fix ?? fix);
    } catch (e) {
      if (_closed || locationEpoch != _locationEpoch) return;
      final kind = e is NavRouteFailure ? e.kind : NavFailure.unavailable;
      _limited =
          kind == NavFailure.limit ||
          kind == NavFailure.disabled ||
          kind == NavFailure.forbidden;
      message = switch (kind) {
        NavFailure.forbidden => 'Sem acesso a esta navegação.',
        NavFailure.disabled => 'Navegação desativada. Use Abrir no GPS.',
        NavFailure.limit => 'Limite de navegação atingido. Use Abrir no GPS.',
        _ =>
          route == null
              ? 'Não foi possível carregar a rota. Use Abrir no GPS ou tente novamente.'
              : 'Não foi possível recalcular. A rota anterior continua disponível.',
      };
      if (kind == NavFailure.forbidden || kind == NavFailure.disabled) {
        route = null;
        progress = null;
        phase = NavPhase.error;
        unawaited(_subscription?.cancel());
        _stopVoice();
        _effect(() async {
          await awake.disable();
        });
      } else if (route == null) {
        phase = NavPhase.error;
      }
    } finally {
      _busy = false;
      if (!_closed) notifyListeners();
    }
  }

  void toggleMuted() {
    if (_closed) return;
    voice.muted = !voice.muted;
    if (voice.muted) _stopVoice();
    notifyListeners();
  }

  void _effect(Future<void> Function() action) {
    _effects = _effects.then((_) => action()).catchError((Object _) {
      if (_closed) return;
      message = 'Confira o áudio e a tela acesa do aparelho.';
      notifyListeners();
    });
  }

  Future<void> close() async {
    if (_closed) return;
    _closed = true;
    phase = NavPhase.closed;
    _locatingTimeout?.cancel();
    final locationStopped = _subscription?.cancel().catchError((Object _) {});
    route = null;
    progress = null;
    // Um plugin indisponível não segura a liberação dos outros recursos.
    Future<void> release(Future<void> Function() action) async {
      try {
        await Future<void>.sync(action).timeout(const Duration(seconds: 3));
      } catch (_) {
        // A viagem já foi fechada; os outros recursos ainda são liberados.
      }
    }

    await Future.wait([
      release(voice.stop),
      release(awake.disable),
      release(() async {
        await _effects;
        await awake.disable();
      }),
    ]);
    await locationStopped;
  }

  @override
  void dispose() {
    unawaited(close());
    super.dispose();
  }
}
