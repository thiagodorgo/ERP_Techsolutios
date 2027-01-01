import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../theme/ps_cores.dart';
import 'pending_work_browser_stub.dart'
    if (dart.library.js_interop) 'pending_work_browser.dart';

final pendingWorkProvider = Provider<PendingWork>((ref) {
  final work = PendingWork();
  final detach = watchBeforeUnload(() => work.hasPending);
  ref.onDispose(detach);
  return work;
});

/// Only live predicates are retained; no form data leaves widget memory.
class PendingWork {
  final _owners = <Object, bool Function()>{};
  Future<bool>? _confirmation;
  bool get hasPending => _owners.values.any((dirty) => dirty());
  void register(Object owner, bool Function() dirty) => _owners[owner] = dirty;
  void unregister(Object owner) => _owners.remove(owner);

  Future<bool> confirm(BuildContext context, {Object? owner}) {
    final dirty = owner == null
        ? hasPending
        : (_owners[owner]?.call() ?? false);
    if (!dirty) return Future.value(true);
    return _confirmation ??= showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Descartar trabalho não enviado?'),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context, true),
            style: TextButton.styleFrom(foregroundColor: context.psCores.erro),
            child: const Text('Descartar'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(context, false),
            child: const Text('Ficar aqui'),
          ),
        ],
      ),
    ).then((value) => value == true).whenComplete(() => _confirmation = null);
  }
}

/// Registers with the shell and also protects a child Navigator's back button.
mixin PendingWorkState<T extends StatefulWidget> on State<T> {
  PendingWork? _pendingWork;
  bool _leaving = false;
  bool get hasPendingWork;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final container = context
        .findAncestorWidgetOfExactType<UncontrolledProviderScope>()
        ?.container;
    final work =
        container?.read(pendingWorkProvider) ?? _pendingWork ?? PendingWork();
    if (identical(work, _pendingWork)) return;
    _pendingWork?.unregister(this);
    _pendingWork = work
      ..register(this, () => mounted && !_leaving && hasPendingWork);
  }

  Future<bool> confirmPendingWork() =>
      _pendingWork!.confirm(context, owner: this);

  Widget protectPendingWork(Widget child, {bool checkOnPop = false}) =>
      PopScope(
        // Dialog controllers can change without rebuilding this scope.
        canPop: _leaving || (!checkOnPop && !hasPendingWork),
        onPopInvokedWithResult: (didPop, _) async {
          if (didPop || !await confirmPendingWork() || !mounted) return;
          setState(() => _leaving = true);
          WidgetsBinding.instance.addPostFrameCallback((_) {
            if (mounted) Navigator.of(context).pop();
          });
        },
        child: child,
      );

  @override
  void dispose() {
    _pendingWork?.unregister(this);
    super.dispose();
  }
}
