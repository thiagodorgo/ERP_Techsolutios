import 'package:dio/dio.dart';
import 'package:equatable/equatable.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/auth/auth_notifier.dart';
import '../../../core/auth/session_http_client.dart';
import '../../../core/bootstrap/bootstrap_repository.dart';
import '../../../core/bootstrap/bootstrap_session.dart';
import '../../../core/bootstrap/bootstrap_session_match.dart';
import '../../../core/local_db/database_provider.dart';
import '../../../core/local_db/drift_work_order_yard_options_cache.dart';
import '../../../core/network/api_contracts.dart';
import '../../../core/network/api_error.dart';
import '../../../core/network/connectivity_repository.dart';
import '../../../core/network/http_client.dart';
import '../../../core/sync/sync_models.dart';
import 'work_order_repository.dart';

/// B-REQUISITOS-OS-PATIO-APP — um pátio em que a pessoa pode abrir OS: só o identificador e o nome.
class WorkOrderYardOption extends Equatable {
  const WorkOrderYardOption({required this.id, required this.name});

  final String id;
  final String name;

  @override
  List<Object?> get props => [id, name];
}

/// A lista guardada no aparelho vale por (organização, pessoa): quem entra depois não vê os pátios de outra pessoa.
class WorkOrderYardScope extends Equatable {
  const WorkOrderYardScope({required this.tenantId, required this.userId});

  final String tenantId;
  final String userId;

  @override
  List<Object?> get props => [tenantId, userId];
}

/// A última resposta do servidor, com a hora em que chegou.
class SavedWorkOrderYards {
  const SavedWorkOrderYards({required this.yards, required this.fetchedAt});

  final List<WorkOrderYardOption> yards;
  final DateTime fetchedAt;
}

/// De onde vieram os pátios que a tela mostra.
enum WorkOrderYardsSource {
  /// Ainda lendo o aparelho ou esperando a primeira resposta.
  loading,

  /// Resposta do servidor de agora.
  live,

  /// Guardados no aparelho, enquanto a resposta nova não chega.
  updating,

  /// Guardados no aparelho, sem internet.
  savedOffline,

  /// Guardados no aparelho: havia internet, mas a atualização falhou.
  savedAfterFailure,

  /// Nada guardado e sem resposta do servidor.
  unavailable,

  /// O servidor disse que a pessoa não pode criar OS.
  forbidden,
}

class WorkOrderYardsState {
  const WorkOrderYardsState(
    this.source, {
    this.yards = const [],
    this.fetchedAt,
  });

  static const loading = WorkOrderYardsState(WorkOrderYardsSource.loading);

  final WorkOrderYardsSource source;
  final List<WorkOrderYardOption> yards;
  final DateTime? fetchedAt;

  /// Existe uma lista (do servidor ou guardada), mesmo vazia.
  bool get hasAnswer => switch (source) {
    WorkOrderYardsSource.live ||
    WorkOrderYardsSource.updating ||
    WorkOrderYardsSource.savedOffline ||
    WorkOrderYardsSource.savedAfterFailure => true,
    _ => false,
  };

  bool get hasNoYard => hasAnswer && yards.isEmpty;

  /// O pátio que vale agora: o único da lista, já escolhido; ou o que a pessoa escolheu, se ainda está na lista. Com
  /// vários e sem escolha, nenhum: o app nunca escolhe pela pessoa.
  WorkOrderYardOption? effectiveYard(String? chosenId) {
    if (!hasAnswer) return null;
    if (yards.length == 1) return yards.single;
    for (final yard in yards) {
      if (yard.id == chosenId) return yard;
    }
    return null;
  }
}

/// B-REQUISITOS-OS-PATIO-APP — o contrato do pátio da OS com o servidor: o campo da criação, os dois conflitos e o
/// formato das opções (`GET WorkOrderApiEndpoints.yardOptions`).
class WorkOrderYardContract {
  const WorkOrderYardContract._();

  /// O campo do pátio na ação `work_order.create`: o mesmo nome na fila do aparelho e no envio.
  static const yardIdField = 'yard_id';

  /// O nome do pátio fica só na fila do aparelho, para a tela; nunca é enviado.
  static const yardNameField = 'yard_name';

  static const yardRequired = 'yard_required';
  static const yardNotAvailable = 'yard_not_available';

  /// Lê `{ yards: [{ id, name }] }`, dentro ou fora de `data`. Resposta sem a lista é erro, nunca "nenhum pátio".
  static List<WorkOrderYardOption> decodeOptions(Object? body) {
    final outer = body is Map ? body : const <Object?, Object?>{};
    final data = outer['data'];
    final raw = data is Map ? data['yards'] : outer['yards'];
    if (raw is! List) {
      throw const FormatException('Resposta sem a lista de pátios.');
    }
    final yards = <String, WorkOrderYardOption>{};
    for (final item in raw.whereType<Map<Object?, Object?>>()) {
      final id = _text(item['id']);
      final name = _text(item['name']);
      // Sem nome não há o que mostrar: a tela nunca exibe o identificador.
      if (id == null || name == null) continue;
      yards[id] = WorkOrderYardOption(id: id, name: name);
    }
    return yards.values.toList(growable: false)
      ..sort((a, b) => a.name.toLowerCase().compareTo(b.name.toLowerCase()));
  }

  static String? yardNameOf(Map<String, Object?> payload) =>
      _text(payload[yardNameField]);

  /// A frase do conflito, ou `null` quando o conflito não é de pátio.
  static String? conflictMessage(String? code) => switch (code) {
    yardRequired => 'Escolha o pátio responsável por esta OS.',
    yardNotAvailable =>
      'O pátio desta OS não está disponível para você. Escolha outro.',
    _ => null,
  };

  static String? _text(Object? value) =>
      value is String && value.trim().isNotEmpty ? value.trim() : null;
}

/// A criação que o servidor devolveu por causa do pátio: nada foi gravado lá, e a saída é a pessoa escolher o pátio.
bool isYardChoiceConflict(SyncAction action) =>
    action.status == SyncStatus.conflict &&
    action.type == WorkOrderSyncActionTypes.create &&
    WorkOrderYardContract.conflictMessage(action.lastErrorCode) != null;

/// Os pátios da pessoa guardados no aparelho, para criar OS sem internet.
abstract class WorkOrderYardOptionsCache {
  Future<SavedWorkOrderYards?> load(WorkOrderYardScope scope);

  Future<void> save(
    WorkOrderYardScope scope,
    List<WorkOrderYardOption> yards,
    DateTime fetchedAt,
  );

  Future<void> clear(WorkOrderYardScope scope);
}

abstract class WorkOrderYardOptionsApi {
  Future<List<WorkOrderYardOption>> fetch();
}

class DioWorkOrderYardOptionsApi implements WorkOrderYardOptionsApi {
  DioWorkOrderYardOptionsApi(this._client);

  final Dio _client;

  @override
  Future<List<WorkOrderYardOption>> fetch() async {
    try {
      final response = await _client.get<Object?>(
        WorkOrderApiEndpoints.yardOptions,
      );
      return WorkOrderYardContract.decodeOptions(response.data);
    } on DioException catch (error) {
      throw mapDioError(error);
    }
  }
}

/// Pega os pátios no servidor e guarda no aparelho a última resposta, por (organização, pessoa).
class WorkOrderYardOptionsRepository {
  WorkOrderYardOptionsRepository({
    required WorkOrderYardScope? scope,
    required WorkOrderYardOptionsCache cache,
    WorkOrderYardOptionsApi? api,
    DateTime Function()? clock,
  }) : _scope = scope,
       _cache = cache,
       _api = api,
       _clock = clock ?? DateTime.now;

  /// `null` = sem pessoa autenticada: nada se lê nem se guarda.
  final WorkOrderYardScope? _scope;
  final WorkOrderYardOptionsCache _cache;
  final WorkOrderYardOptionsApi? _api;
  final DateTime Function() _clock;

  /// Primeiro o que está no aparelho; depois, com internet, a resposta do servidor.
  Stream<WorkOrderYardsState> watch({required bool offline}) async* {
    final saved = await _loadSaved();
    if (offline) {
      yield _saved(saved, WorkOrderYardsSource.savedOffline);
      return;
    }
    if (saved != null) yield _saved(saved, WorkOrderYardsSource.updating);
    yield await _fetch(saved);
  }

  Future<WorkOrderYardsState> _fetch(SavedWorkOrderYards? saved) async {
    final scope = _scope;
    final api = _api;
    if (scope == null || api == null) {
      return _saved(saved, WorkOrderYardsSource.savedAfterFailure);
    }
    final List<WorkOrderYardOption> yards;
    try {
      yards = await api.fetch();
    } on ApiForbiddenError {
      await _ignoringStorage(() => _cache.clear(scope));
      return const WorkOrderYardsState(WorkOrderYardsSource.forbidden);
    } catch (_) {
      return _saved(saved, WorkOrderYardsSource.savedAfterFailure);
    }
    final fetchedAt = _clock().toUtc();
    await _ignoringStorage(() => _cache.save(scope, yards, fetchedAt));
    return WorkOrderYardsState(
      WorkOrderYardsSource.live,
      yards: yards,
      fetchedAt: fetchedAt,
    );
  }

  Future<SavedWorkOrderYards?> _loadSaved() async {
    final scope = _scope;
    if (scope == null) return null;
    try {
      return await _cache.load(scope);
    } catch (_) {
      return null; // lista ilegível vale como lista ausente
    }
  }

  static WorkOrderYardsState _saved(
    SavedWorkOrderYards? saved,
    WorkOrderYardsSource source,
  ) => saved == null
      ? const WorkOrderYardsState(WorkOrderYardsSource.unavailable)
      : WorkOrderYardsState(
          source,
          yards: saved.yards,
          fetchedAt: saved.fetchedAt,
        );

  // A resposta do servidor vale mesmo se o aparelho não conseguir guardá-la.
  static Future<void> _ignoringStorage(Future<void> Function() write) async {
    try {
      await write();
    } catch (_) {}
  }
}

final workOrderYardOptionsApiProvider = Provider<WorkOrderYardOptionsApi?>((
  ref,
) {
  if (!ref.watch(remoteAuthModeProvider)) return null;
  final config = ref.watch(authenticatedApiConfigProvider);
  if (config.accessToken == null) return null;
  return DioWorkOrderYardOptionsApi(sessionHttpClient(ref, config));
});

final workOrderYardOptionsCacheProvider = Provider<WorkOrderYardOptionsCache>(
  (ref) => DriftWorkOrderYardOptionsCache(ref.watch(appDatabaseProvider)),
);

final workOrderYardOptionsRepositoryProvider =
    Provider<WorkOrderYardOptionsRepository>((ref) {
      final session = ref.watch(bootstrapSessionProvider).asData?.value;
      final authenticated = session != null && session != devBootstrapSession;
      // troca: sem API com bootstrap de outra sessão
      final sameSession = bootstrapMatchesLiveSession(
        session,
        ref.read(authStateProvider).asData?.value,
      );
      return WorkOrderYardOptionsRepository(
        scope: authenticated
            ? WorkOrderYardScope(
                tenantId: session.activeTenant.tenantId,
                userId: session.user.userId,
              )
            : null,
        cache: ref.watch(workOrderYardOptionsCacheProvider),
        api: sameSession ? ref.watch(workOrderYardOptionsApiProvider) : null,
      );
    });

/// O que a tela mostra. Refaz a leitura quando a internet volta e quando a sessão muda (a resposta atrasada da sessão
/// anterior é descartada); "Tentar de novo" = `ref.invalidate`.
final workOrderYardsProvider = StreamProvider.autoDispose<WorkOrderYardsState>((
  ref,
) {
  final repository = ref.watch(workOrderYardOptionsRepositoryProvider);
  final offline = ref.watch(
    networkStatusProvider.select((s) => s == NetworkStatus.offline),
  );
  return repository.watch(offline: offline);
});
