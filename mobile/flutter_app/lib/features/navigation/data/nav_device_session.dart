import 'dart:async';

import 'package:flutter/widgets.dart';

import '../domain/nav_contract.dart';
import 'nav_fix_source.dart';
import 'nav_screen_awake.dart';
import 'nav_voice.dart';

/// A tela chama start ao navegar e stop em dispose, chegada ou erro de rota.
/// Ao minimizar, o GPS continua com o serviço existente; a tela é liberada.
class NavDeviceSession with WidgetsBindingObserver {
  NavDeviceSession({
    required this.voice,
    required this.screen,
    required this.fixes,
    required this.onFix,
    required this.onWarning,
  });

  final NavVoice voice;
  final NavScreenAwake screen;
  final NavFixSource fixes;
  final FutureOr<void> Function(NavFix) onFix;
  final void Function(String) onWarning;
  StreamSubscription<NavFix>? _subscription;
  bool _active = false;
  int _generation = 0;
  Future<void> _screenWork = Future.value();

  Future<void> _setAwake(bool enabled) {
    _screenWork = _screenWork.catchError((Object _) {}).then((_) async {
      if (enabled && _active) {
        await screen.enable();
      } else {
        await screen.disable();
      }
    });
    return _screenWork;
  }

  Future<void> start() async {
    if (_active) return;
    _active = true;
    final generation = ++_generation;
    WidgetsBinding.instance.addObserver(this);
    try {
      await _setAwake(true);
      if (!_active || generation != _generation) return;
      _subscription = fixes.watch().listen(
        (fix) async {
          if (!_active || generation != _generation) return;
          try {
            await onFix(fix);
          } catch (_) {
            if (!_active || generation != _generation) return;
            onWarning('Navegação interrompida. Use Abrir no GPS.');
            await stop();
          }
        },
        onError: (Object _) {
          if (_active) onWarning(const NavSignalUnavailable().message);
        },
        onDone: () => unawaited(stop()),
      );
    } catch (_) {
      await stop();
      rethrow;
    }
  }

  /// Chamado também na chegada; pode ser usado diretamente pelo dispose.
  Future<void> stop() async {
    _active = false;
    _generation++;
    WidgetsBinding.instance.removeObserver(this);
    final subscription = _subscription;
    _subscription = null;
    // Uma porta lenta não impede as outras de receberem a liberação.
    await Future.wait<void>([
      _setAwake(false),
      Future<void>.sync(() => subscription?.cancel()),
      Future<void>.sync(voice.stop),
    ]);
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (!_active) return;
    if (state == AppLifecycleState.detached) {
      unawaited(stop());
    } else {
      unawaited(
        _setAwake(state == AppLifecycleState.resumed).catchError((Object _) {
          onWarning('Não foi possível manter a tela acesa.');
          return stop();
        }),
      );
    }
  }
}
