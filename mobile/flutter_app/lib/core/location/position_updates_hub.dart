import 'dart:async';

import 'package:geolocator/geolocator.dart' as geo;

/// O Android mantém UM fluxo de posição por aparelho e ignora a cadência de
/// quem chega depois. Com a captura do expediente (60 s) já aberta, a navegação
/// receberia um ponto por minuto. Aqui o fluxo é um só, na cadência do pedido
/// mais rápido, e todos recebem; a captura não para enquanto se navega.
class PositionUpdatesHub {
  PositionUpdatesHub({required this.open, required this.inForeground});

  final Stream<geo.Position> Function(geo.LocationSettings settings) open;

  /// Com o app minimizado, o Android não deixa reabrir o serviço de
  /// localização: o fluxo só desacelera com o app na tela.
  final bool Function() inForeground;

  final _requests = <StreamController<geo.Position>, geo.LocationSettings>{};
  StreamSubscription<geo.Position>? _source;
  geo.LocationSettings? _current;

  Stream<geo.Position> watch(geo.LocationSettings settings) {
    late final StreamController<geo.Position> consumer;
    consumer = StreamController<geo.Position>(
      onListen: () {
        _requests[consumer] = settings;
        _refresh();
      },
      onCancel: () {
        _requests.remove(consumer);
        _refresh();
      },
    );
    return consumer.stream;
  }

  void _refresh() {
    if (_requests.isEmpty) {
      _close();
      return;
    }
    final wanted = _requests.values.reduce(
      (a, b) => _interval(b) < _interval(a) ? b : a,
    );
    final current = _current;
    if (_source != null && current != null) {
      if (_interval(wanted) == _interval(current)) return;
      if (_interval(wanted) > _interval(current) && !inForeground()) return;
    }
    _close();
    _current = wanted;
    try {
      _source = open(wanted).listen(
        (position) {
          for (final consumer in [..._requests.keys]) {
            consumer.add(position);
          }
        },
        onError: (Object error, StackTrace stack) {
          for (final consumer in [..._requests.keys]) {
            consumer.addError(error, stack);
          }
        },
        onDone: _finish,
      );
    } catch (error, stack) {
      for (final consumer in [..._requests.keys]) {
        consumer.addError(error, stack);
      }
      _finish();
    }
  }

  void _close() {
    final source = _source;
    _source = null;
    _current = null;
    if (source != null) unawaited(source.cancel());
  }

  void _finish() {
    _source = null;
    _current = null;
    final consumers = [..._requests.keys];
    _requests.clear();
    for (final consumer in consumers) {
      unawaited(consumer.close());
    }
  }

  static Duration _interval(geo.LocationSettings settings) =>
      settings is geo.AndroidSettings
      ? settings.intervalDuration ?? Duration.zero
      : Duration.zero;
}
