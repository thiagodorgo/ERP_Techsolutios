import 'package:dio/dio.dart';
import 'package:equatable/equatable.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/auth/auth_notifier.dart';
import '../../../core/auth/session_http_client.dart';
import '../../../core/bootstrap/bootstrap_repository.dart';
import '../../../core/bootstrap/bootstrap_session.dart';
import '../../../core/bootstrap/bootstrap_session_match.dart';
import '../../../core/local_db/database_provider.dart';
import '../../../core/local_db/drift_notices_cache.dart';
import '../../../core/network/http_client.dart';
import '../../work_orders/data/work_order_repository.dart'
    show remoteAuthModeProvider;
import '../domain/app_notice.dart';

const noticesPath = '/api/v1/notifications';

/// O máximo que o servidor aceita por leitura.
const noticesLimit = 100;

/// A lista guardada no aparelho vale por (organização, pessoa).
class NoticesScope extends Equatable {
  const NoticesScope({required this.tenantId, required this.userId});

  final String tenantId;
  final String userId;

  @override
  List<Object?> get props => [tenantId, userId];
}

/// A última resposta do servidor, com a hora em que chegou.
class SavedNotices {
  const SavedNotices({required this.notices, required this.fetchedAt});

  final List<AppNotice> notices;
  final DateTime fetchedAt;
}

abstract class NoticesCache {
  Future<SavedNotices?> load(NoticesScope scope);

  Future<void> save(NoticesScope scope, SavedNotices saved);

  Future<void> clear(NoticesScope scope);
}

abstract class NoticesApi {
  Future<List<AppNotice>> fetch();

  Future<void> markRead(String noticeId);

  Future<void> markAllRead();
}

class DioNoticesApi implements NoticesApi {
  DioNoticesApi(this._client);

  final Dio _client;

  @override
  Future<List<AppNotice>> fetch() => _mapped(() async {
    final response = await _client.get<Object?>(
      noticesPath,
      queryParameters: {'limit': '$noticesLimit'},
    );
    return decodeNotices(response.data);
  });

  @override
  Future<void> markRead(String noticeId) => _mapped(
    () => _client.post<Object?>(
      '$noticesPath/${Uri.encodeComponent(noticeId)}/read',
    ),
  );

  @override
  Future<void> markAllRead() =>
      _mapped(() => _client.post<Object?>('$noticesPath/read-all'));

  static Future<T> _mapped<T>(Future<T> Function() call) async {
    try {
      return await call();
    } on DioException catch (error) {
      throw mapDioError(error);
    }
  }
}

/// Lê `{ data: [...] }`. Resposta sem a lista, ou com itens e nenhum legível, é
/// erro: nunca vira "nenhum aviso".
List<AppNotice> decodeNotices(Object? body) {
  final raw = body is Map ? body['data'] : null;
  if (raw is! List) throw const FormatException('Resposta sem a lista.');
  final notices = [for (final item in raw) ?AppNotice.tryParse(item)];
  if (raw.isNotEmpty && notices.isEmpty) {
    throw const FormatException('Nenhum aviso legível.');
  }
  return notices..sort((a, b) => b.createdAt.compareTo(a.createdAt));
}

/// O servidor e o aparelho, para a pessoa da sessão.
class NoticesRepository {
  const NoticesRepository({
    required this.scope,
    required this.cache,
    required this.canRead,
    required this.canUpdate,
    this.api,
  });

  final NoticesScope scope;
  final NoticesCache cache;
  final NoticesApi? api;

  /// `notifications:read`, a permissão que a leitura exige no servidor.
  final bool canRead;

  /// `notifications:update`, a que o "marcar como lida" exige.
  final bool canUpdate;

  Future<SavedNotices?> loadSaved() async {
    try {
      return await cache.load(scope);
    } catch (_) {
      return null; // lista ilegível vale como lista ausente
    }
  }

  // A resposta do servidor vale mesmo se o aparelho não conseguir guardá-la.
  Future<void> save(SavedNotices saved) async {
    try {
      await cache.save(scope, saved);
    } catch (_) {}
  }

  Future<void> clear() async {
    try {
      await cache.clear(scope);
    } catch (_) {}
  }
}

final noticesApiProvider = Provider<NoticesApi?>((ref) {
  if (!ref.watch(remoteAuthModeProvider)) return null;
  final config = ref.watch(authenticatedApiConfigProvider);
  if (config.accessToken == null) return null;
  return DioNoticesApi(sessionHttpClient(ref, config));
});

final noticesCacheProvider = Provider<NoticesCache>(
  (ref) => DriftNoticesCache(ref.watch(appDatabaseProvider)),
);

/// `null` enquanto a sessão ainda não é conhecida.
final noticesRepositoryProvider = Provider<NoticesRepository?>((ref) {
  final session = ref.watch(bootstrapSessionProvider).asData?.value;
  if (session == null) return null;
  // troca: sem API com bootstrap de outra sessão
  final sameSession = bootstrapMatchesLiveSession(
    session,
    ref.read(authStateProvider).asData?.value,
  );
  return NoticesRepository(
    scope: NoticesScope(
      tenantId: session.activeTenant.tenantId,
      userId: session.user.userId,
    ),
    cache: ref.watch(noticesCacheProvider),
    canRead: canReadNotices(session),
    canUpdate: session.permissions.contains('notifications:update'),
    api: sameSession ? ref.watch(noticesApiProvider) : null,
  );
});

/// A régua única do atalho e da tela: a permissão da rota de leitura.
bool canReadNotices(BootstrapSession session) =>
    session.permissions.contains('notifications:read');
