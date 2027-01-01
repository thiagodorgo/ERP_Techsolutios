import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../features/authority/domain/authority_session.dart';
import '../features/authority/state/authority_auth_notifier.dart';

/// Adapta a sessão web existente sem transformar o token opaco em sessão ERP.
final fieldWebAuthorityProvider = Provider<FieldWebAuthority>((ref) {
  final bridge = FieldWebAuthority(
    read: () => ref.read(authorityAuthStateProvider).asData?.value.session,
    enter: (username, password) => ref
        .read(authorityAuthStateProvider.notifier)
        .login(username: username, password: password),
    leave: () => ref.read(authorityAuthStateProvider.notifier).logout(),
  );
  ref.listen(authorityAuthStateProvider, (_, _) => bridge.changed());
  ref.onDispose(bridge.dispose);
  return bridge;
});

class FieldWebAuthority extends ChangeNotifier {
  FieldWebAuthority({
    required this.read,
    required this.enter,
    required this.leave,
  });
  final AuthoritySession? Function() read;
  final Future<void> Function(String, String) enter;
  final Future<void> Function() leave;
  bool _accepted = false;
  bool _disposed = false;
  int _epoch = 0;
  Future<void> _tail = Future.value();

  AuthoritySession? get session => _accepted ? read() : null;
  bool get authenticated => session != null;
  Set<String> get capabilities => session?.capabilities ?? const {};

  Future<void> _enqueue(Future<void> Function() action) {
    final result = _tail.then((_) => action());
    _tail = result.onError((_, _) {});
    return result;
  }

  void changed() {
    if (!_disposed) notifyListeners();
  }

  Future<void> login(String username, String password) {
    final epoch = ++_epoch;
    _accepted = false;
    changed();
    return _enqueue(() async {
      if (epoch != _epoch || _disposed) return;
      await leave();
      await enter(username, password);
      if (epoch != _epoch || _disposed) {
        await leave();
        return;
      }
      _accepted = true;
      changed();
    });
  }

  Future<void> logout() {
    ++_epoch;
    _accepted = false;
    changed();
    return _enqueue(leave);
  }

  @override
  void dispose() {
    _disposed = true;
    ++_epoch;
    _accepted = false;
    super.dispose();
  }
}
