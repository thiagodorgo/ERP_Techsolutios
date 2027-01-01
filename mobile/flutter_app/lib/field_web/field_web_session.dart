import 'dart:async';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/auth/auth_repository.dart';
import '../core/auth/auth_token_storage.dart';
import '../core/auth/session_renewal.dart';
import '../core/config/server_config.dart';
import '../core/network/api_error.dart';
import '../core/network/auth_interceptor.dart' show SessionChangedLocalError;
import '../core/network/connectivity_repository.dart';
import '../core/network/http_client.dart';
import '../features/auth/auth_models.dart';
import 'field_web_access.dart';
import 'field_web_authority.dart';

final fieldWebSessionProvider = Provider<FieldWebSession>((ref) {
  final session = FieldWebSession(
    config: const ApiConfig(),
    authority: ref.watch(fieldWebAuthorityProvider),
    configurationError: ref.watch(serverConfigurationErrorProvider),
    isOnline: () => ref.read(networkStatusProvider) == NetworkStatus.online,
  );
  ref.onDispose(session.dispose);
  return session;
});

const fieldWebOffline =
    'Sem conexão. Conecte-se à internet para continuar. '
    'As ações precisam de confirmação do servidor.';
const fieldWebExpired = 'O seu acesso terminou. Entre de novo para continuar.';

/// Reutiliza o protocolo de login/renovação do app, sem inicializar o app
/// Android, banco local, telemetria, escutas ou armazenamento do navegador.
class FieldWebSession extends ChangeNotifier {
  FieldWebSession({
    required this.config,
    required this.isOnline,
    this.configurationError,
    this.authority,
    HttpClientAdapter? adapter,
  }) {
    _authClient = createExpenseHttpClient(config);
    if (adapter != null) _authClient.httpClientAdapter = adapter;
    _repository = DioAuthRepository(client: _authClient, storage: _storage);
    _adapter = adapter;
    authority?.addListener(_publish);
  }

  final ApiConfig config;
  final bool Function() isOnline;
  final String? configurationError;
  final _storage = InMemoryAuthTokenStorage();
  late final Dio _authClient;
  late final DioAuthRepository _repository;
  HttpClientAdapter? _adapter;
  final _clients = <Dio>[];
  AuthSession? _session;
  final FieldWebAuthority? authority;
  FieldWebAccess? _access;
  FieldWebAccess? get access {
    final caps = authority?.capabilities;
    if (caps == null || !(authority?.authenticated ?? false)) return _access;
    return (_access ?? const FieldWebAccess()).withAuthority(caps);
  }

  set access(FieldWebAccess? value) => _access = value;
  bool _awaitingTenant = false;
  SecondFactorChallenge? challenge;
  String? notice;
  bool busy = false;
  bool _disposed = false;
  int _epoch = 0;
  Future<void> _tail = Future.value();
  Future<SessionRenewalOutcome>? _renewing;
  int? _renewEpoch;

  AuthSession? get session => _session;
  bool get authenticated =>
      !_awaitingTenant &&
      challenge == null &&
      (_session != null || (authority?.authenticated ?? false));

  void _publish() {
    if (!_disposed) notifyListeners();
  }

  void _closeClients() {
    for (final client in _clients) {
      client.close(force: true);
    }
    _clients.clear();
  }

  Future<T> _serialize<T>(Future<T> Function() action) {
    final result = _tail.then((_) => action());
    _tail = result.then<void>((_) {}, onError: (Object _, StackTrace _) {});
    return result;
  }

  void _online() {
    if (!isOnline()) throw const ApiNetworkError(fieldWebOffline);
    if (configurationError != null) {
      throw const ApiIntegrationUnavailableError(kServerAddressError);
    }
  }

  Future<void> login({
    required String email,
    required String password,
    String? tenantId,
  }) {
    final epoch = ++_epoch;
    _awaitingTenant = false;
    _closeClients();
    busy = true;
    access = null;
    _session = null;
    notice = null;
    challenge = null;
    _publish();
    return _login(email, password, tenantId, epoch);
  }

  Future<void> _login(
    String email,
    String password,
    String? tenantId,
    int epoch,
  ) async {
    try {
      _online();
      if (authority != null) {
        try {
          await authority!.login(email, password);
        } catch (_) {
          // Só o bootstrap da autoridade concede o destino dela.
        }
      }
      if (epoch != _epoch || _disposed) return;
      final next = await _serialize(() async {
        _online();
        final next = await _repository.login(
          email: email,
          password: password,
          tenantId: tenantId,
        );
        if (epoch != _epoch || _disposed) {
          await _discard(next);
          return null;
        }
        return next;
      });
      if (next != null && epoch == _epoch && !_disposed) {
        await _accept(next, epoch);
      }
    } on TenantSelectionRequiredError {
      if (epoch == _epoch && !_disposed) _awaitingTenant = true;
      rethrow;
    } on SecondFactorRequiredError catch (error) {
      if (epoch == _epoch && !_disposed) challenge = error.challenge;
      rethrow;
    } catch (_) {
      if (!(authority?.authenticated ?? false)) rethrow;
    } finally {
      if (epoch == _epoch) {
        busy = false;
        _publish();
      }
    }
  }

  Future<void> verifySecondFactor(String code) async {
    final pending = challenge;
    if (busy ||
        pending == null ||
        pending.purpose != SecondFactorPurpose.verify) {
      return;
    }
    final epoch = _epoch;
    busy = true;
    _publish();
    try {
      final next = await _serialize(() async {
        _online();
        final next = await _repository.verifySecondFactor(
          challengeToken: pending.token,
          code: code,
        );
        if (epoch != _epoch || _disposed) return null;
        await _repository.commitRefreshed(next);
        return next;
      });
      if (next != null && epoch == _epoch && !_disposed) {
        challenge = null;
        await _accept(next, epoch);
      }
    } finally {
      if (epoch == _epoch) {
        busy = false;
        _publish();
      }
    }
  }

  Future<void> _accept(AuthSession next, int epoch) async {
    // Sessões restritas nunca abrem uma operação de campo.
    if (next.mustChangePassword || next.personalData?.blocked == true) {
      _session = null;
      access = null;
      await _discard(next);
      throw const ApiForbiddenError();
    }
    _session = next;
    try {
      await reloadAccess();
    } catch (_) {
      access = null;
      if (epoch == _epoch) _publish();
      rethrow;
    }
  }

  Future<void> _discard(AuthSession next) async {
    await _repository.logout();
    final token = next.tokens.refreshToken;
    if (token != null) await _repository.revokeRefreshToken(token);
  }

  /// Um cliente pertence a uma única época; não sobrevive a Sair ou trocar.
  Dio createClient() {
    final epoch = _epoch;
    final current = _session;
    if (current == null) throw const ApiSessionExpiredError();
    final client = createAuthenticatedHttpClient(
      config,
      renew: _renew,
      expire: expire,
      currentAccessToken: () => _session?.tokens.accessToken,
      currentEpoch: () => _epoch,
      boundSessionKey: sessionKeyOf(current),
      boundOwner: sessionOwnerOf(current),
      currentSessionKey: () =>
          _session == null ? null : sessionKeyOf(_session!),
    );
    // Na web não existe fila offline nem repetição depois de outra sessão.
    client.interceptors.insert(
      0,
      InterceptorsWrapper(
        onRequest: (o, h) {
          if (o.uri.userInfo.isNotEmpty ||
              o.uri.origin != Uri.parse(config.baseUrl).origin) {
            h.reject(
              DioException(
                requestOptions: o,
                type: DioExceptionType.cancel,
                error: const ApiForbiddenError(),
              ),
            );
            return;
          }
          if (_disposed || epoch != _epoch || _session == null || !isOnline()) {
            h.reject(
              DioException(
                requestOptions: o,
                type: DioExceptionType.cancel,
                error: epoch != _epoch
                    ? const SessionChangedLocalError()
                    : const ApiNetworkError(fieldWebOffline),
              ),
            );
          } else {
            h.next(o);
          }
        },
        onError: (error, handler) {
          if (error.response?.statusCode == 403 && epoch == _epoch) {
            access = null;
            notice =
                'Sua conta não tem acesso a esta operação. Confira com o administrador.';
            _publish();
          }
          handler.next(error);
        },
      ),
    );
    if (_adapter != null) client.httpClientAdapter = _adapter!;
    _clients.add(client);
    return client;
  }

  Future<void> reloadAccess() async {
    _online();
    final epoch = _epoch;
    final current = _session;
    if (current == null) return;
    access = null;
    _publish();
    try {
      final response = await createClient().get('/api/v1/mobile/bootstrap');
      if (epoch != _epoch || _session == null || _disposed) return;
      access = FieldWebAccess.fromBootstrap(response.data, _session!);
      notice = null;
      _publish();
    } on DioException catch (error) {
      throw mapDioError(error);
    }
  }

  Future<SessionRenewalOutcome> _renew(String? token, int epoch) {
    if (epoch != _epoch || _session == null) {
      return Future.value(const SessionSuperseded());
    }
    if (_session!.tokens.accessToken != token) {
      return Future.value(
        SessionRenewed(
          _session!.tokens.accessToken,
          owner: sessionOwnerOf(_session!),
        ),
      );
    }
    if (_renewEpoch == epoch && _renewing != null) return _renewing!;
    _renewEpoch = epoch;
    return _renewing = _serialize(() async {
      try {
        _online();
        final next = await _repository.refresh();
        if (epoch != _epoch || _disposed) return const SessionSuperseded();
        if (next.personalData?.blocked == true) {
          await expire(epoch);
          return const SessionDead();
        }
        await _repository.commitRefreshed(next);
        _session = next;
        _publish();
        return SessionRenewed(
          next.tokens.accessToken,
          owner: sessionOwnerOf(next),
        );
      } on ApiSessionExpiredError {
        await expire(epoch);
        return const SessionDead();
      } on ApiNetworkError {
        return const SessionUnreachable();
      } on ApiTimeoutError {
        return const SessionUnreachable();
      } catch (_) {
        return const SessionRenewalFailed();
      } finally {
        if (_renewEpoch == epoch) _renewing = null;
      }
    });
  }

  Future<void> switchOrganization(String id) async {
    final current = _session;
    if (busy || current == null || id == current.user.tenantId) return;
    if (!(access?.organizations.containsKey(id) ?? false)) {
      throw const TenantSwitchRefusedError();
    }
    _online();
    busy = true;
    final epoch = _epoch;
    final oldAccess = _access;
    access = null;
    _publish();
    try {
      // Não segura a fila de escrita enquanto o cliente pode renovar.
      final next = await _repository.switchTenant(
        current: current,
        tenantId: id,
        client: createClient(),
      );
      if (epoch != _epoch || _disposed) return;
      if (next.user.tenantId != id) throw const TenantSwitchMismatchError();
      final switchedEpoch = ++_epoch;
      _closeClients();
      final previousRefresh = await _serialize(() async {
        final previous = _session?.tokens.refreshToken;
        await _repository.commitSwitched(next);
        return previous;
      });
      if (previousRefresh != null &&
          previousRefresh != next.tokens.refreshToken) {
        await _repository.revokeRefreshToken(previousRefresh);
      }
      if (switchedEpoch != _epoch || _disposed) return;
      await _accept(next, switchedEpoch);
    } on TenantSwitchRefusedError {
      if (epoch == _epoch) access = oldAccess;
      rethrow;
    } on TenantSwitchMismatchError {
      if (epoch == _epoch) access = oldAccess;
      rethrow;
    } finally {
      busy = false;
      _publish();
    }
  }

  Future<void> expire(int epoch) async {
    if (epoch != _epoch) return;
    ++_epoch;
    _closeClients();
    _session = null;
    access = null;
    challenge = null;
    notice = fieldWebExpired;
    _publish();
    await _repository.logout();
  }

  Future<void> logout() {
    final token = _session?.tokens.refreshToken;
    ++_epoch;
    _closeClients();
    _session = null;
    access = null;
    challenge = null;
    notice = null;
    busy = false;
    unawaited(_storage.clearSession());
    _awaitingTenant = false;
    final authorityLogout = authority?.logout() ?? Future<void>.value();
    _publish();
    return _serialize(() async {
      await authorityLogout;
      await _repository.logout();
      if (token == null) return;
      final result = await _repository.revokeRefreshToken(token);
      if (result == RevocationOutcome.retry) {
        notice =
            'Você saiu desta aba. Não foi possível confirmar a saída no servidor.';
        _publish();
      }
    });
  }

  @override
  void dispose() {
    _disposed = true;
    authority?.removeListener(_publish);
    ++_epoch;
    _session = null;
    access = null;
    challenge = null;
    _closeClients();
    _authClient.close(force: true);
    unawaited(_storage.clearSession());
    super.dispose();
  }
}
