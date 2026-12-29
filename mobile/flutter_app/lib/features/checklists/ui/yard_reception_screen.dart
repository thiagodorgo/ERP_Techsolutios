import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/bootstrap/bootstrap_repository.dart';
import '../../../core/network/api_error.dart';
import '../../../core/network/connectivity_repository.dart';
import '../../../core/permissions/mobile_gates.dart';
import '../../../core/sync/auto_sync_coordinator.dart';
import '../../../shared/theme/ps_cores.dart';
import '../../../shared/theme/ps_medidas.dart';
import '../../../shared/ui/erp_components.dart';
import '../../../shared/ui/erp_scaffold.dart';
import '../../../shared/ui/mobile_kit.dart';
import '../data/checklist_repository.dart';
import '../data/yard_entry_photo_upload.dart';
import '../../../shared/ui/ps_componentes.dart';
import '../data/yard_reception_store.dart';
import '../domain/checklist_models.dart';
import '../domain/yard_reception_draft.dart';
import '../domain/yard_reception_suggestion.dart';
import 'yard_entry_photos_screen.dart' show yardEntryPhotosLocation;
import 'yard_processes_screen.dart' show scheduleYardProcessesAutoRefresh;

String yardReceptionLocation(String processId) =>
    '/yard-processes/${Uri.encodeComponent(processId)}/reception';

/// Os cinco dados do estado do veículo, com os rótulos e as respostas prontas
/// do console web (`recepcao.logic.ts`).
const yardReceptionScreenFields = <(YardReceptionField, String, String, int)>[
  (YardReceptionField.bodyworkState, 'Lataria', 'Sem avarias aparentes', 500),
  (YardReceptionField.paintState, 'Pintura', 'Sem riscos aparentes', 500),
  (YardReceptionField.tiresState, 'Pneus', 'Em bom estado', 500),
  (YardReceptionField.internalObjects, 'Objetos internos', 'Nenhum', 2000),
  (
    YardReceptionField.missingEquipment,
    'Equipamentos ausentes',
    'Nenhum',
    2000,
  ),
];

/// "Dados da recepção": o que o pátio registra depois das fotos por posição.
///
/// Cada alteração entra na fila local assim que a pessoa sai do campo; o envio
/// acontece quando há conexão. Nada é concluído sem o toque em "Concluir
/// vistoria", que só existe com conexão e permissão. Base visual:
/// `screen-refs/mobile/checklist-entrega.png` (cabeçalho, campos em cartão e
/// ação fixa embaixo) e a tela "Fotos da entrada".
class YardReceptionScreen extends ConsumerStatefulWidget {
  const YardReceptionScreen({required this.processId, super.key});

  final String processId;

  @override
  ConsumerState<YardReceptionScreen> createState() =>
      _YardReceptionScreenState();
}

class _YardReceptionScreenState extends ConsumerState<YardReceptionScreen> {
  final _controllers = {
    for (final (field, _, _, _) in yardReceptionScreenFields)
      field: TextEditingController(),
  };
  final _focus = {
    for (final (field, _, _, _) in yardReceptionScreenFields)
      field: FocusNode(),
  };

  /// O que o servidor respondeu por último (nulo: ainda não foi lido aqui).
  YardReceptionDraft? _server;
  List<YardReceptionEdit> _pending = const [];
  Map<YardReceptionField, String> _suggestions = const {};
  YardReceptionStore? _store;
  Timer? _refreshTimer;
  Future<void> _queue = Future.value();
  int _generation = 0;
  bool _loading = true;
  bool _busy = false;
  bool _readFailed = false;
  bool _forbidden = false;

  @override
  void initState() {
    super.initState();
    for (final (field, _, _, _) in yardReceptionScreenFields) {
      _focus[field]!.addListener(() {
        if (!_focus[field]!.hasFocus) unawaited(_commit(field));
      });
    }
    Future.microtask(_refresh);
    _refreshTimer = scheduleYardProcessesAutoRefresh(() {
      if (mounted && !_loading && !_busy) _refresh();
    });
  }

  @override
  void dispose() {
    _refreshTimer?.cancel();
    for (final controller in _controllers.values) {
      controller.dispose();
    }
    for (final node in _focus.values) {
      node.dispose();
    }
    super.dispose();
  }

  bool get _offline => ref.read(networkStatusProvider) == NetworkStatus.offline;

  bool get _completed => _server?.completedAt != null;

  /// Campo com o que a pessoa vê: o servidor mais o que está na fila.
  String _saved(YardReceptionField field) {
    var value = _server?.fields[field];
    if (!_completed) {
      for (final edit in _pending) {
        if (edit.changes.containsKey(field)) value = edit.changes[field];
      }
    }
    return value ?? '';
  }

  bool get _conflict {
    final revision = _server?.revision;
    return revision != null &&
        !_completed &&
        _pending.any((edit) => edit.revision != revision);
  }

  /// Só escreve no campo que a pessoa não está editando nem alterou.
  void _fill(Map<YardReceptionField, String> before) {
    for (final (field, _, _, _) in yardReceptionScreenFields) {
      final controller = _controllers[field]!;
      if (_focus[field]!.hasFocus) continue;
      if (controller.text.trim() != (before[field] ?? '').trim()) continue;
      controller.text = _saved(field);
    }
  }

  Map<YardReceptionField, String> get _snapshot => {
    for (final (field, _, _, _) in yardReceptionScreenFields)
      field: _saved(field),
  };

  Future<void> _refresh() async {
    final generation = ++_generation;
    bool current() => mounted && generation == _generation;
    try {
      await ref.read(bootstrapSessionProvider.future);
    } catch (_) {}
    if (!current()) return;
    final session = ref.read(bootstrapSessionProvider).asData?.value;
    final store = ref.read(yardReceptionStoreProvider);
    if (!canOpenYardReception(session) || store == null) {
      setState(() => _loading = false);
      return;
    }
    setState(() {
      _store = store;
      _loading = true;
    });
    var server = _server;
    var failed = false;
    var forbidden = false;
    try {
      await _readPending();
      if (!current()) return;
      if (!_offline) {
        await store.flush(store.tenantId);
        if (!current()) return;
        server = await _fetch(current);
      }
    } on ApiForbiddenError {
      forbidden = true;
    } catch (_) {
      failed = true;
    }
    if (!current()) return;
    final suggestions = await _readSuggestions();
    if (!current()) return;
    final before = _snapshot;
    final pending = await store.pending(widget.processId);
    if (!current()) return;
    setState(() {
      _server = server;
      _pending = pending;
      _suggestions = suggestions;
      _readFailed = failed;
      _forbidden = forbidden;
      _loading = false;
    });
    _fill(before);
    if (_overwritesNothing) await _keepMine();
  }

  /// Digitado antes da primeira leitura, e o servidor não tem nada nos mesmos
  /// campos: não há o que a pessoa decidir.
  bool get _overwritesNothing =>
      _conflict &&
      !_offline &&
      _pending.every(
        (edit) =>
            edit.revision == 'none' &&
            edit.changes.keys.every(
              (field) => (_server!.fields[field] ?? '').isEmpty,
            ),
      );

  /// Lê a vistoria; se ainda não existe, abre (como o console web faz).
  Future<YardReceptionDraft?> _fetch(bool Function() current) async {
    final api = ref.read(yardReceptionApiProvider);
    try {
      return await api.fetch(widget.processId);
    } on ApiForbiddenError {
      rethrow;
    } on ApiError {
      final photos = ref.read(yardEntryPhotoApiProvider);
      final found = await photos.fetchInspection(widget.processId);
      if (found.exists || !current()) rethrow;
      await photos.openInspection(widget.processId, DateTime.now());
      return api.fetch(widget.processId);
    }
  }

  Future<void> _readPending() async {
    final before = _snapshot;
    final pending = await _store!.pending(widget.processId);
    if (!mounted) return;
    setState(() => _pending = pending);
    _fill(before);
  }

  Future<Map<YardReceptionField, String>> _readSuggestions() async {
    try {
      final repository = ref.read(checklistRepositoryProvider);
      final runs =
          (await repository.getRunsForWorkOrder(widget.processId))
              .where(
                (run) =>
                    run.kind == MobileChecklistRunKind.yardEntry &&
                    run.status == MobileChecklistRunStatus.completed,
              )
              .toList()
            ..sort(
              (a, b) => (b.completedAt ?? b.startedAt).compareTo(
                a.completedAt ?? a.startedAt,
              ),
            );
      if (runs.isEmpty) return const {};
      final schema = await repository.getSchema(runs.first.checklistId);
      if (schema == null) return const {};
      return suggestReception(schema, runs.first.answers);
    } catch (_) {
      return const {};
    }
  }

  /// Guarda na fila o que mudou no campo; um guardar de cada vez.
  Future<void> _commit(YardReceptionField field) {
    return _queue = _queue.then((_) async {
      final store = _store;
      if (!mounted || store == null || _completed || !_canEdit) return;
      final value = _controllers[field]!.text.trim();
      if (value == _saved(field).trim()) return;
      // Sem leitura do servidor, a revisão "none" força a conferência antes de
      // o que foi digitado substituir o que outra pessoa gravou.
      final base =
          _server ??
          YardReceptionDraft.fromResponse(widget.processId, 'none', {
            'processId': widget.processId,
          });
      final revision = _pending.isEmpty ? null : _pending.last.revision;
      try {
        await store.enqueue(
          revision == null || revision == base.revision
              ? base
              : YardReceptionDraft.fromResponse(widget.processId, revision, {
                  'processId': widget.processId,
                }),
          {field: value},
        );
        await _readPending();
        await _send();
      } catch (_) {
        _say('Não foi possível guardar no aparelho. Tente de novo.');
      }
    });
  }

  bool get _canEdit =>
      canOpenYardReception(ref.read(bootstrapSessionProvider).asData?.value);

  Future<void> _commitAll() async {
    for (final (field, _, _, _) in yardReceptionScreenFields) {
      await _commit(field);
    }
  }

  /// Envia a fila e relê a revisão do servidor.
  Future<void> _send() async {
    final store = _store;
    if (store == null || !mounted || _offline || _pending.isEmpty) return;
    if (_server == null || _conflict) return;
    try {
      await store.flush(store.tenantId);
      if (!mounted) return;
      final server = await ref
          .read(yardReceptionApiProvider)
          .fetch(widget.processId);
      if (!mounted) return;
      setState(() {
        _server = server;
        _readFailed = false;
      });
      await _readPending();
    } catch (_) {
      // O que foi digitado continua na fila do aparelho.
      if (mounted) await _readPending();
    }
  }

  void _say(String message) {
    if (!mounted) return;
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text(message)));
  }

  Future<bool> _confirm(String title, String message, String action) async =>
      await showDialog<bool>(
        context: context,
        builder: (dialogContext) => AlertDialog(
          title: Text(title),
          content: Text(message),
          actions: [
            TextButton(
              onPressed: () => Navigator.of(dialogContext).pop(false),
              child: const Text('Voltar'),
            ),
            TextButton(
              onPressed: () => Navigator.of(dialogContext).pop(true),
              child: Text(action),
            ),
          ],
        ),
      ) ??
      false;

  Future<void> _answer(YardReceptionField field, String value) async {
    final controller = _controllers[field]!;
    final typed = controller.text.trim();
    if (typed.isNotEmpty && typed != value) {
      final replace = await _confirm(
        'Trocar o que está no campo?',
        'Está escrito: "$typed". Passará a ser: "$value".',
        'Trocar',
      );
      if (!replace || !mounted) return;
    }
    controller.text = value;
    await _commit(field);
  }

  Future<void> _keepMine() async {
    final store = _store;
    final server = _server;
    if (store == null || server == null) return;
    for (final revision in {for (final edit in _pending) edit.revision}) {
      if (revision != server.revision) {
        await store.reconcile(revision, server);
      }
    }
    if (!mounted) return;
    await _readPending();
    await _send();
  }

  Future<void> _useServer() async {
    final store = _store;
    if (store == null) return;
    final discard = await _confirm(
      'Descartar o que está no aparelho?',
      'O que você escreveu e ainda não foi enviado será apagado.',
      'Descartar',
    );
    if (!discard || !mounted) return;
    await store.discard(widget.processId);
    if (!mounted) return;
    setState(() => _pending = const []);
    for (final (field, _, _, _) in yardReceptionScreenFields) {
      _controllers[field]!.text = _saved(field);
    }
  }

  Future<void> _complete() async {
    if (_busy) return;
    FocusScope.of(context).unfocus();
    setState(() => _busy = true);
    try {
      await _commitAll();
      await _send();
      if (!mounted) return;
      final empty = [
        for (final (field, label, _, _) in yardReceptionScreenFields)
          if (_saved(field).trim().isEmpty) label,
      ];
      if (empty.isNotEmpty) {
        _say('Ainda falta: ${empty.join(', ')}.');
        return;
      }
      if (_pending.isNotEmpty) {
        _say('Ainda há dados por enviar. Tente de novo em instantes.');
        return;
      }
      final sure = await _confirm(
        'Concluir a vistoria?',
        'Depois de concluída, só o console do pátio corrige.',
        'Concluir',
      );
      if (!sure || !mounted) return;
      await ref.read(yardReceptionApiProvider).complete(widget.processId);
      if (!mounted) return;
      await _refresh();
      _say('Vistoria concluída.');
    } on ApiConflictError {
      _say(
        'Ainda falta algum dado ou foto obrigatória. '
        'Confira as fotos e os campos.',
      );
    } on ApiForbiddenError {
      _say('Seu perfil não permite concluir a vistoria.');
    } catch (_) {
      _say('Não foi possível concluir. Verifique a conexão e tente de novo.');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _leave() async {
    FocusScope.of(context).unfocus();
    await _commitAll();
    if (mounted) context.go(yardEntryPhotosLocation(widget.processId));
  }

  @override
  Widget build(BuildContext context) {
    final session = ref.watch(bootstrapSessionProvider).asData?.value;
    final offline = ref.watch(networkStatusProvider) == NetworkStatus.offline;
    // Outra sessão ou organização recomeça a tela: nada do anterior fica.
    ref.listen(yardReceptionStoreProvider, (previous, next) {
      if (identical(previous, next)) return;
      _generation++;
      setState(() {
        _store = null;
        _server = null;
        _pending = const [];
        _suggestions = const {};
        _loading = true;
      });
      for (final controller in _controllers.values) {
        controller.clear();
      }
      Future.microtask(_refresh);
    });
    ref.listen(networkStatusProvider, (previous, next) {
      if (previous == NetworkStatus.offline && next == NetworkStatus.online) {
        _refresh();
      }
    });
    ref.listen(autoSyncCoordinatorProvider.select((state) => state.isRunning), (
      previous,
      next,
    ) {
      if (previous == true && !next && !_busy) unawaited(_refresh());
    });

    if (_forbidden || (session != null && !canOpenYardReception(session))) {
      return _frame(
        const PermissionBlockedState(
          title: 'Acesso não permitido',
          message:
              'O seu perfil não preenche a recepção do veículo. '
              'Fale com o responsável pelo pátio.',
        ),
      );
    }
    if (_loading && _server == null && _pending.isEmpty) {
      return _frame(
        const SingleChildScrollView(
          padding: EdgeInsets.all(PsMedidas.margemTela),
          child: MobileSkeletonList(rows: 5),
        ),
      );
    }
    if (_server == null && _pending.isEmpty && _readFailed && !offline) {
      return _frame(
        EmptyState(
          icon: Icons.error_outline,
          title: 'Não foi possível carregar',
          message: 'Verifique a conexão e tente de novo.',
          action: TextButton(
            onPressed: _refresh,
            child: const Text('Tentar de novo'),
          ),
        ),
      );
    }

    final canComplete =
        session != null &&
        session.permissions.contains('impound:inspect') &&
        !offline &&
        !_completed &&
        _server != null &&
        !_conflict;
    return _frame(
      RefreshIndicator(
        onRefresh: _refresh,
        child: SingleChildScrollView(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 24),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              ..._notices(offline),
              for (final (field, label, quick, max)
                  in yardReceptionScreenFields)
                _field(field, label, quick, max),
            ],
          ),
        ),
      ),
      bar: canComplete
          ? MobileStickyBar(
              children: [
                Expanded(
                  child: FilledButton(
                    key: const Key('recepcao-concluir'),
                    onPressed: _busy ? null : _complete,
                    style: FilledButton.styleFrom(
                      minimumSize: const Size.fromHeight(
                        PsMedidas.botaoPrincipal,
                      ),
                    ),
                    child: Text(_busy ? 'Concluindo…' : 'Concluir vistoria'),
                  ),
                ),
              ],
            )
          : null,
    );
  }

  List<Widget> _notices(bool offline) {
    final server = _server;
    Widget spaced(Widget child) => Padding(
      padding: const EdgeInsets.only(bottom: PsMedidas.espaco8),
      child: child,
    );
    return [
      if (server?.completedAt case final DateTime done) ...[
        spaced(
          MobileNoticeBanner(
            icon: Icons.check_circle_outline,
            tone: PillTone.done,
            message:
                'Vistoria concluída em ${_dateTime(done)}. '
                'Para mudar algo, use o console do pátio.',
          ),
        ),
        if (_pending.isNotEmpty)
          spaced(
            _Choice(
              message:
                  'O que ficou neste aparelho não foi enviado, porque a '
                  'vistoria já estava concluída.',
              actions: [('Descartar', _useServer)],
            ),
          ),
      ],
      if (offline)
        spaced(
          const MobileNoticeBanner(
            icon: Icons.wifi_off_outlined,
            tone: PillTone.warning,
            message:
                'Sem internet: o que você preencher fica guardado no aparelho '
                'e é enviado quando a conexão voltar.',
          ),
        ),
      if (_readFailed && !offline && !_loading)
        spaced(
          StaleDataBanner(
            message: 'Os dados podem estar desatualizados.',
            onRefresh: _refresh,
          ),
        ),
      if (_conflict)
        spaced(
          _Choice(
            key: const Key('recepcao-conflito'),
            message: [
              'Outra pessoa alterou esta vistoria. O que você escreveu '
                  'continua aqui.',
              for (final (field, label, _, _) in yardReceptionScreenFields)
                if (_pending.any((edit) => edit.changes.containsKey(field)) &&
                    (server!.fields[field] ?? '') != _saved(field))
                  '$label. No servidor: ${_quoted(server.fields[field])}. '
                      'Neste aparelho: ${_quoted(_saved(field))}.',
            ].join('\n\n'),
            actions: [
              ('Enviar o meu', _keepMine),
              ('Usar o do servidor', _useServer),
            ],
          ),
        )
      else if (_pending.isNotEmpty && !_completed)
        spaced(
          MobileNoticeBanner(
            key: const Key('recepcao-pendente'),
            icon: Icons.schedule_send_outlined,
            message: 'Guardado no aparelho, aguardando envio.',
          ),
        ),
    ];
  }

  static String _quoted(String? value) =>
      value == null || value.isEmpty ? 'vazio' : '"$value"';

  static String _dateTime(DateTime value) {
    final local = value.toLocal();
    String two(int n) => n.toString().padLeft(2, '0');
    return '${two(local.day)}/${two(local.month)}/${local.year} às '
        '${two(local.hour)}:${two(local.minute)}';
  }

  Widget _field(YardReceptionField field, String label, String quick, int max) {
    final cores = context.psCores;
    final suggestion = _suggestions[field];
    final editable = !_completed;
    // Botão do kit, não chip: o texto da sugestão quebra linha em vez de cortar.
    Widget chip(Key key, String text, VoidCallback onTap) => Padding(
      padding: const EdgeInsets.only(top: PsMedidas.espaco8),
      child: OutlinedButton(key: key, onPressed: onTap, child: Text(text)),
    );
    return Padding(
      padding: const EdgeInsets.only(bottom: PsMedidas.espaco12),
      child: PsCard(
        padding: const EdgeInsets.all(PsMedidas.espaco12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              label,
              style: TextStyle(
                fontSize: PsMedidas.letra14,
                fontWeight: FontWeight.w700,
                color: cores.texto,
              ),
            ),
            const SizedBox(height: PsMedidas.espaco8),
            TextField(
              key: Key('recepcao-${field.name}'),
              controller: _controllers[field],
              focusNode: _focus[field],
              enabled: editable,
              minLines: 1,
              maxLines: 4,
              maxLength: max,
              buildCounter:
                  (
                    _, {
                    required currentLength,
                    required isFocused,
                    maxLength,
                  }) => null,
              textCapitalization: TextCapitalization.sentences,
              decoration: InputDecoration(hintText: 'Escreva aqui'),
              onTapOutside: (_) => _focus[field]!.unfocus(),
            ),
            if (editable)
              Wrap(
                spacing: PsMedidas.espaco8,
                children: [
                  chip(
                    Key('recepcao-pronta-${field.name}'),
                    quick,
                    () => _answer(field, quick),
                  ),
                ],
              ),
            if (editable && suggestion != null) ...[
              const SizedBox(height: PsMedidas.espaco8),
              Text(
                'Do checklist: $suggestion',
                style: TextStyle(
                  fontSize: PsMedidas.letra13,
                  color: cores.textoMudo,
                ),
              ),
              chip(
                Key('recepcao-sugestao-${field.name}'),
                'Usar resposta do checklist',
                () => _answer(field, suggestion),
              ),
            ],
          ],
        ),
      ),
    );
  }

  Widget _frame(Widget body, {Widget? bar}) => PopScope(
    canPop: false,
    onPopInvokedWithResult: (didPop, _) {
      if (!didPop) _leave();
    },
    child: ErpScaffold(
      key: const Key('recepcao'),
      showAppBar: false,
      body: Column(
        children: [
          MobileScreenHeader(
            title: 'Dados da recepção',
            subtitle: 'Vistoria de pátio',
            onBack: _leave,
          ),
          Expanded(child: body),
          ?bar,
        ],
      ),
    ),
  );
}

/// Aviso que pede uma escolha da pessoa.
class _Choice extends StatelessWidget {
  const _Choice({required this.message, required this.actions, super.key});

  final String message;
  final List<(String, VoidCallback)> actions;

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      MobileNoticeBanner(
        icon: Icons.sync_problem_outlined,
        tone: PillTone.warning,
        message: message,
      ),
      Wrap(
        alignment: WrapAlignment.end,
        spacing: PsMedidas.espaco8,
        children: [
          for (final (label, onTap) in actions)
            TextButton(
              onPressed: onTap,
              style: TextButton.styleFrom(
                minimumSize: const Size(64, PsMedidas.toqueMinimo),
              ),
              child: Text(label),
            ),
        ],
      ),
    ],
  );
}
