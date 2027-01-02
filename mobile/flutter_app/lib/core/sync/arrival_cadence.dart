import 'dart:async';

/// Uma tarefa por [interval], disparada pelo relógio do app OU pela chegada de
/// uma posição. Com a tela apagada o processador pode dormir, e o relógio com
/// ele; a posição que chega acorda o app e mantém a cadência pela hora do
/// aparelho. As duas origens dividem a mesma vez: juntas, nunca passam de uma
/// por intervalo.
class ArrivalCadence {
  ArrivalCadence({
    required this.interval,
    required void Function() run,
    required DateTime Function() clock,
  }) : _run = run,
       _clock = clock;

  final Duration interval;
  final void Function() _run;
  final DateTime Function() _clock;

  /// O aparelho entrega um pouco antes ou depois do pedido. A folga não
  /// acumula: a vez seguinte conta da hora certa, não da adiantada.
  static const _tolerance = Duration(seconds: 5);

  Timer? _timer;
  DateTime? _due;

  /// Idempotente. A vez já usada vale também depois de parar e recomeçar.
  void start() => _timer ??= Timer(interval, _onTimer);

  void stop() {
    _timer?.cancel();
    _timer = null;
  }

  void arrived() {
    if (_timer == null) return;
    final now = _clock();
    final due = _due;
    var next = now.add(interval);
    if (due != null) {
      final wait = due.difference(now);
      // Espera maior que o intervalo: a hora do aparelho foi atrasada.
      if (wait > _tolerance && wait <= interval + _tolerance) return;
      if (wait > Duration.zero && wait <= _tolerance) next = due.add(interval);
    }
    _due = next;
    _timer?.cancel();
    _timer = Timer(next.difference(now), _onTimer);
    _run();
  }

  void _onTimer() {
    _due = _clock().add(interval);
    _timer = Timer(interval, _onTimer);
    _run();
  }
}
