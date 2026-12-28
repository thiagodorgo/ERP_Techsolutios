import '../../core/network/connectivity_bridge.dart';
import '../../core/network/connectivity_repository.dart';

sealed class SubmissionResult<T> {
  const SubmissionResult();
}

final class SubmissionUnavailable<T> extends SubmissionResult<T> {
  const SubmissionUnavailable();
}

final class SubmissionSent<T> extends SubmissionResult<T> {
  const SubmissionSent(this.value);

  final T value;
}

/// One explicit browser submission. No request is retained for replay.
class AuthorityWebOnlineSubmission<Request, Response> {
  AuthorityWebOnlineSubmission(this._connectivity, this._send);

  final ConnectivitySource _connectivity;
  final Future<Response> Function(Request request) _send;

  Future<SubmissionResult<Response>> submit(Request request) async {
    if (await _connectivity.fetchCurrent() != NetworkStatus.online) {
      return const SubmissionUnavailable();
    }
    return SubmissionSent(await _send(request));
  }
}
