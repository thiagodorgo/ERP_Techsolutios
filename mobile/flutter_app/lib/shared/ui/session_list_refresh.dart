import 'dart:async';
import 'package:flutter/widgets.dart';

const workOrderListAutoRefresh = Duration(minutes: 15);

/// Shared list clock. Refresh only list data; editors keep their own state.
class SessionListRefresh with WidgetsBindingObserver {
  SessionListRefresh(this.refresh) {
    WidgetsBinding.instance.addObserver(this);
    final state = WidgetsBinding.instance.lifecycleState;
    _visible = state == null || state == AppLifecycleState.resumed;
    _schedule();
  }
  final Future<void> Function() refresh;
  Timer? _timer;
  bool _visible = true;
  bool _online = true;
  bool _running = false;
  bool _disposed = false;

  void _schedule() {
    _timer?.cancel();
    if (!_disposed && _visible && _online) {
      _timer = Timer.periodic(workOrderListAutoRefresh, (_) => _refresh());
    }
  }

  Future<void> _refresh() async {
    if (_disposed || !_visible || !_online || _running) return;
    _running = true;
    try {
      await refresh();
    } finally {
      _running = false;
    }
  }

  void setOnline(bool online) {
    if (_online == online) return;
    _online = online;
    _schedule();
    if (online) unawaited(_refresh());
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    final visible = state == AppLifecycleState.resumed;
    if (_visible == visible) return;
    _visible = visible;
    _schedule();
    if (visible) unawaited(_refresh());
  }

  void dispose() {
    _disposed = true;
    _timer?.cancel();
    WidgetsBinding.instance.removeObserver(this);
  }
}
