import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/evidence/evidence_picker.dart';
import '../../../core/network/api_error.dart';
import '../../../shared/theme/ps_cores.dart';
import '../../../shared/theme/ps_letra.dart';
import '../../../shared/theme/ps_medidas.dart';
import '../../../shared/ui/campo_kit.dart';
import '../../../shared/ui/erp_scaffold.dart';
import '../../../shared/ui/mobile_kit.dart';
import '../../campo/ui/checklist_coleta_tela.dart';
import '../../campo/ui/evidencia_assinatura_telas.dart';
import '../../work_orders/data/work_order_repository.dart';
import '../../work_orders/domain/work_order_models.dart';
import '../data/checklist_repository.dart';
import '../domain/checklist_models.dart';
import '../domain/checklist_signature_answer.dart';
import '../domain/signature_image.dart';
import 'checklist_partes.dart';
import 'collection_instruments_card.dart';
import 'entrega_diferencas_card.dart';
import 'vehicle_asset_helper.dart';

class ChecklistRunScreen extends ConsumerStatefulWidget {
  const ChecklistRunScreen({
    required this.checklistId,
    required this.workOrderId,
    this.kind = MobileChecklistRunKind.collection,
    super.key,
  });

  final String checklistId;
  final String workOrderId;
  final MobileChecklistRunKind kind;

  @override
  ConsumerState<ChecklistRunScreen> createState() => _ChecklistRunScreenState();
}

class _ChecklistRunScreenState extends ConsumerState<ChecklistRunScreen> {
  Map<String, MobileChecklistAnswer> _answers = {};
  final Map<String, TextEditingController> _controllers = {};
  bool _completing = false;

  /// F2 — a parte aberta (coleta e entrega). Trocar de parte não mexe nas
  /// respostas: elas ficam neste mesmo `State`.
  int _parte = 0;

  /// A parte Avarias já foi aberta: antes disso a entrega não afirma nada.
  bool _viuAvarias = false;

  /// Se o modelo da coleta tem mapa, buscado uma vez só por tela.
  final Map<String, Future<bool>> _mapaDaColeta = {};

  ChecklistRepository? _lastRepo;
  Future<_RunData>? _runFuture;
  int _loadVersion = 0;

  @override
  void didUpdateWidget(covariant ChecklistRunScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.checklistId != widget.checklistId ||
        oldWidget.workOrderId != widget.workOrderId ||
        oldWidget.kind != widget.kind) {
      _lastRepo = null;
    }
  }

  @override
  void dispose() {
    for (final c in _controllers.values) {
      c.dispose();
    }
    super.dispose();
  }

  Future<_RunData> _ensureFuture(ChecklistRepository repo) {
    if (_lastRepo != repo) {
      _lastRepo = repo;
      _answers = {};
      _parte = 0;
      _completing = false;
      _viuAvarias = false;
      _mapaDaColeta.clear();
      final antigos = _controllers.values.toList();
      _controllers.clear();
      if (antigos.isNotEmpty) {
        WidgetsBinding.instance.addPostFrameCallback((_) {
          for (final controlador in antigos) {
            controlador.dispose();
          }
        });
      }
      _runFuture = _doLoad(repo, ++_loadVersion);
    }
    return _runFuture!;
  }

  Future<_RunData> _doLoad(ChecklistRepository repo, int version) async {
    final checklistId = widget.checklistId;
    final workOrderId = widget.workOrderId;
    final kind = widget.kind;
    await repo.load();
    final schema = await repo.getSchema(checklistId);
    if (schema == null) {
      throw Exception('Schema não encontrado: $checklistId');
    }
    // D-CHK-DISPATCH-CREATE — o guincheiro BAIXA a run pré-criada pelo despacho;
    // não a cria. Lista vazia = aguardando despacho.
    final resolution = await repo.resolveRunForWorkOrder(
      checklistId: checklistId,
      workOrderId: workOrderId,
      schemaVersion: schema.version,
      kind: kind,
    );
    // B-SAN3-14 (R-R2-02(i)) — sem sinal, a entrega não confirmada não abre.
    if (resolution.isAwaitingDispatch || resolution.isDeliveryUnverified) {
      return _RunData(
        schema: schema,
        runId: null,
        deliveryUnverified: resolution.isDeliveryUnverified,
      );
    }
    final run = resolution.run!;
    // B-LEG-M02-10c — estados da correção na vistoria de pátio (Q6=A): o
    // motivo/versão anterior quando a gestão reabriu, o aviso honesto de
    // conflito e a marca de trabalho guardado no aparelho.
    YardCorrectionInfo? correction;
    String? blockedNotice;
    var awaitingSend = false;
    if (kind == MobileChecklistRunKind.yardEntry) {
      correction = await repo.yardCorrectionInfo(run.localId);
      blockedNotice = await repo.yardRunBlockedNotice(run.localId);
      awaitingSend = (await repo.localRunIdsWithPendingActions(
        workOrderId,
      )).contains(run.localId);
    }
    final order = vistoriaUsaPartes(kind) ? await _atendida(workOrderId) : null;
    if (mounted && version == _loadVersion) {
      _answers = Map.from(run.answers);
      for (final e in run.answers.entries) {
        final ctrl = TextEditingController();
        if (e.value.textValue != null) ctrl.text = e.value.textValue!;
        if (e.value.numberValue != null) {
          ctrl.text = e.value.numberValue!.toString();
        }
        if (e.value.observationText != null) {
          ctrl.text = e.value.observationText!;
        }
        _controllers[e.key] = ctrl;
      }
    }
    return _RunData(
      schema: schema,
      runId: run.localId,
      offline: resolution.offline,
      correction: correction,
      blockedNotice: blockedNotice,
      awaitingSend: awaitingSend,
      workOrder: order,
    );
  }

  /// Abrir a vistoria por um atalho também usa a OS guardada no aparelho.
  Future<WorkOrder?> _atendida(String id) async {
    if (!mounted || id.isEmpty || widget.workOrderId != id) return null;
    try {
      final repo = ref.read(workOrderRepositoryProvider);
      final cache = repo.findById(id);
      if (cache != null) return cache;
      await repo.refreshLocalState();
      return mounted && widget.workOrderId == id ? repo.findById(id) : null;
    } catch (_) {
      return null;
    }
  }

  void _irPara(int parte) {
    FocusScope.of(context).unfocus();
    setState(() => _parte = parte);
  }

  /// B-LEG-M02-10c — resolver o conflito e reenviar sem perda: o trabalho que
  /// ficou preso na vistoria anterior volta para a fila endereçado à sucessora.
  Future<void> _reattachCorrectionWork(ChecklistRepository repo) async {
    final version = _loadVersion;
    final reenviados = await repo.reattachConflictedWorkToCorrection(
      widget.workOrderId,
    );
    if (!mounted || version != _loadVersion) return;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(
          reenviados > 0
              ? '$reenviados registro(s) da vistoria anterior voltaram para a '
                    'fila de envio.'
              : 'Nada pendente da vistoria anterior.',
        ),
      ),
    );
    setState(() {
      _lastRepo = null;
      _runFuture = null;
    });
  }

  void _onAnswer(
    ChecklistRepository repo,
    String runId,
    MobileChecklistAnswer answer,
    int version,
  ) {
    _showAnswer(answer, version);
    repo.saveAnswer(runId: runId, answer: answer);
  }

  void _showAnswer(MobileChecklistAnswer answer, int version) {
    if (mounted && version == _loadVersion) {
      setState(() {
        _answers = Map.from(_answers)..[answer.fieldId] = answer;
      });
    }
  }

  bool _canComplete(MobileChecklistSchema schema) =>
      schema.requiredFields.every((f) => _answers[f.id]?.hasValue ?? false);

  void _leaveAfterCompletion() {
    if (widget.kind == MobileChecklistRunKind.yardEntry && !context.canPop()) {
      // Sem tela empilhada para onde voltar: o Início.
      context.go('/');
    } else {
      context.pop();
    }
    ScaffoldMessenger.of(context).showSnackBar(
      const SnackBar(content: Text('Checklist concluído com sucesso.')),
    );
  }

  Future<void> _doComplete(
    ChecklistRepository repo,
    String runId,
    MobileChecklistSchema schema,
  ) async {
    final version = _loadVersion;
    final answers = _answers.values.toList();
    setState(() => _completing = true);
    try {
      for (final answer in answers) {
        await repo.saveAnswer(runId: runId, answer: answer);
      }
      await repo.completeRun(runId: runId, schema: schema);
      if (mounted && version == _loadVersion) _leaveAfterCompletion();
    } catch (e) {
      if (mounted && version == _loadVersion) {
        setState(() => _completing = false);
        ScaffoldMessenger.of(
          context,
        ).showSnackBar(SnackBar(content: Text('Erro ao concluir: $e')));
      }
    }
  }

  Future<MobileChecklistAttachmentMetadata?> _doPickAndAttach(
    ChecklistRepository repo,
    String runId,
    String fieldId,
    EvidenceCaptureSource source,
  ) async {
    final picker = ref.read(evidencePickerProvider);
    final EvidencePickerResult? result;
    try {
      result = await picker.pickImage(source);
    } on EvidenceTooLargeException {
      if (mounted) {
        ScaffoldMessenger.of(
          context,
        ).showSnackBar(const SnackBar(content: Text(kEvidenceTooLargeMessage)));
      }
      return null;
    }
    if (result == null) return null;
    // Passa os BYTES: o binário é gravado no blob store e sobe por multipart
    // (POST /mobile/checklist-runs/:runId/attachments) quando houver conexão.
    return repo.addAttachment(
      runId: runId,
      fieldId: fieldId,
      fileName: result.fileName,
      mimeType: result.mimeType,
      sizeBytes: result.sizeBytes,
      captureSource: result.captureSource.name,
      checksum: result.sha256,
      bytes: result.bytes,
    );
  }

  TextEditingController _ctrl(String fieldId) =>
      _controllers.putIfAbsent(fieldId, () => TextEditingController());

  String? _vehicleTypeFromAnswers(MobileChecklistSchema schema) {
    for (final f in schema.fields) {
      if (f.type == MobileChecklistFieldType.vehicleSelector) {
        return _answers[f.id]?.choiceValue;
      }
    }
    return null;
  }

  @override
  Widget build(BuildContext context) {
    final repo = ref.watch(checklistRepositoryProvider);

    return FutureBuilder<_RunData>(
      future: _ensureFuture(repo),
      builder: (context, snapshot) {
        if (snapshot.hasError &&
            widget.kind == MobileChecklistRunKind.collection) {
          return ChecklistColetaTela(
            titulo: 'Checklist de coleta',
            situacao: snapshot.error is ApiUnauthorizedError
                ? CampoSituacao.semAcesso
                : CampoSituacao.erro,
            onVoltar: () => Navigator.of(context).maybePop(),
            onTentarDeNovo: () => setState(() => _lastRepo = null),
          );
        }
        if (snapshot.hasError) {
          // A-09: sem termo técnico nem UUID visível — mensagem segura em
          // PT-BR por tipo de erro (acesso negado tem a frase do campo).
          final mensagem = switch (snapshot.error) {
            ApiUnauthorizedError() =>
              'Acesso não permitido. Fale com o responsável pelo pátio.',
            ApiError(:final safeMessage) => safeMessage,
            _ => 'Não foi possível abrir a vistoria agora. Tente novamente.',
          };
          return ErpScaffold(
            showAppBar: false,
            body: Column(
              children: [
                MobileScreenHeader(
                  title: 'Checklist',
                  onBack: () => Navigator.of(context).maybePop(),
                ),
                Expanded(child: Center(child: Text(mensagem))),
              ],
            ),
          );
        }
        if (!snapshot.hasData &&
            widget.kind == MobileChecklistRunKind.collection) {
          return ChecklistColetaTela(
            titulo: 'Checklist de coleta',
            situacao: CampoSituacao.carregando,
            onVoltar: () => Navigator.of(context).maybePop(),
          );
        }
        if (!snapshot.hasData) {
          return const ErpScaffold(
            showAppBar: false,
            body: Center(child: CircularProgressIndicator()),
          );
        }

        final data = snapshot.data!;
        // As partes, o título e o botão da fase valem só para OS de guincho.
        final veiculo = data.workOrder;
        final guincho =
            vistoriaUsaPartes(widget.kind) &&
            veiculo?.serviceType == WorkOrderServiceType.tow;
        // D-DONO-2812-KM-COMBUSTIVEL-NA-ENTRADA: as leituras são do veículo
        // recolhido; a vistoria do prestador segue só com o modelo dela.
        final coleta =
            guincho && widget.kind == MobileChecklistRunKind.collection;
        final schema = coleta
            ? optionalCollectionInstruments(data.schema)
            : data.schema;
        final runId = data.runId;

        // "Aguardando despacho": o backend não devolveu run pré-criada. Pode ser
        // OS sem checklist despachado OU falha de provisão (lista vazia é
        // ambígua) — o guincheiro não cria a run (D-CHK-DISPATCH-CREATE).
        if (runId == null) {
          return AwaitingDispatchView(
            title: schema.title,
            kind: widget.kind,
            deliveryUnverified: data.deliveryUnverified,
            onBack: () => Navigator.of(context).maybePop(),
            onRetry: () => setState(() {
              _lastRepo = null;
              _runFuture = null;
            }),
          );
        }

        final fields = schema.sortedFields;
        final noCartao = coleta
            ? collectionInstrumentIds(schema.fields)
            : const <String>{};
        final totalRequired = schema.requiredFields.length;
        final answeredRequired = totalRequired == 0
            ? 0
            : schema.requiredFields
                  .where((f) => _answers[f.id]?.hasValue ?? false)
                  .length;
        final vehicleType = _vehicleTypeFromAnswers(schema);

        final grupos = guincho
            ? agruparPartes(fields)
            : const <GrupoVistoria>[];
        // Modelo com uma parte só fica como a lista de sempre: um contador
        // "1 de 1" e um botão preso embaixo só tirariam espaço do campo.
        final emPartes = grupos.length > 1;
        final parte = emPartes ? _parte.clamp(0, grupos.length - 1) : 0;
        final ultima = !emPartes || parte == grupos.length - 1;
        final visiveis = emPartes ? grupos[parte].campos : fields;

        final concluir = FilledButton(
          style: FilledButton.styleFrom(
            minimumSize: const Size.fromHeight(PsMedidas.botaoPrincipal),
          ),
          onPressed: _canComplete(schema) && !_completing
              ? () => _doComplete(repo, runId, schema)
              : null,
          child: Text(
            _completing
                ? 'Concluindo...'
                : !guincho
                ? 'Concluir checklist'
                : widget.kind == MobileChecklistRunKind.delivery
                ? 'Concluir a entrega'
                : 'Concluir a coleta',
          ),
        );

        final version = _loadVersion;
        Widget cartaoDoCampo(MobileChecklistField field) => _FieldCard(
          field: field,
          answer: _answers[field.id],
          ctrl: _ctrl(field.id),
          checklistId: widget.checklistId,
          runId: runId,
          kind: widget.kind,
          // Na entrega do guincho a lista vem no quadro da comparação.
          listarAvarias:
              guincho && widget.kind != MobileChecklistRunKind.delivery,
          vehicleType: vehicleType,
          onAnswer: (answer) => _onAnswer(repo, runId, answer, version),
          pickAndAttach: (fieldId, source) =>
              _doPickAndAttach(repo, runId, fieldId, source),
          signatureRepository: repo,
          onSignatureConfirmed: (answer) => _showAnswer(answer, version),
        );

        final faltando = [
          for (final grupo in grupos)
            for (final f in grupo.campos)
              if (f.required && !(_answers[f.id]?.hasValue ?? false))
                '${f.label} (${grupo.parte.rotulo})',
        ];
        final falta = ultima && faltando.isNotEmpty
            ? 'Falta preencher: ${faltando.join(', ')}'
            : null;

        // Guincho: título pela fase, OS e cliente no topo.
        final titulo = !guincho
            ? schema.title
            : widget.kind == MobileChecklistRunKind.delivery
            ? 'Checklist de entrega'
            : 'Checklist de coleta';
        final obrigatorios = totalRequired > 0
            ? 'Obrigatórios: $answeredRequired/$totalRequired'
            : null;
        final identificacao = [
          if (veiculo != null) veiculo.code.trim(),
          if (veiculo != null) veiculo.customerName.trim(),
        ].where((t) => t.isNotEmpty).join(' · ');
        if (grupos.isNotEmpty && grupos[parte].parte == ParteVistoria.avarias) {
          _viuAvarias = true;
        }
        final mostraDiferencas =
            guincho &&
            widget.kind == MobileChecklistRunKind.delivery &&
            (!emPartes ||
                parte == 0 ||
                grupos[parte].parte == ParteVistoria.avarias);
        final itens = <Widget>[
          if (emPartes)
            VistoriaParteIndicador(
              atual: parte,
              total: grupos.length,
              rotulo: grupos[parte].parte.rotulo,
            ),
          if (mostraDiferencas)
            EntregaDiferencasCard(
              workOrderId: widget.workOrderId,
              runId: runId,
              schema: schema,
              respostas: _answers,
              avariasVistas: _viuAvarias,
              mapaDaColeta: _mapaDaColeta,
            ),
          if (grupos.isNotEmpty &&
              grupos[parte].parte == ParteVistoria.veiculo &&
              veiculo != null &&
              VistoriaVeiculoCard.temDados(
                veiculo.attendedVehiclePlateForDisplay,
                veiculo.attendedVehicleModel,
                veiculo.attendedVehicleColor,
              ))
            VistoriaVeiculoCard(
              placa: veiculo.attendedVehiclePlateForDisplay,
              modelo: veiculo.attendedVehicleModel,
              cor: veiculo.attendedVehicleColor,
            ),
          if (coleta && parte == 0)
            CollectionInstrumentsCard(
              key: ValueKey(runId),
              fields: schema.fields,
              answers: _answers,
              onAnswer: (answer) => _onAnswer(repo, runId, answer, version),
            ),
          for (final field in visiveis)
            if (!noCartao.contains(field.id)) cartaoDoCampo(field),
          if (!emPartes && !coleta) ...[
            Padding(padding: const EdgeInsets.only(top: 8), child: concluir),
            if (falta != null) Text(falta),
          ],
        ];

        final rodapePorParte = VistoriaRodape(
          falta: falta,
          botao: ultima
              ? concluir
              : FilledButton.icon(
                  key: const Key('vistoria-avancar'),
                  style: FilledButton.styleFrom(
                    minimumSize: const Size.fromHeight(
                      PsMedidas.botaoPrincipal,
                    ),
                  ),
                  onPressed: () => _irPara(parte + 1),
                  icon: Icon(grupos[parte + 1].parte.icone),
                  label: Text(grupos[parte + 1].parte.acao),
                ),
        );
        final tela = coleta
            ? ChecklistColetaTela(
                key: ValueKey('vistoria-parte-$parte'),
                titulo: titulo,
                identificacao: identificacao.isEmpty ? null : identificacao,
                etapaOs:
                    2 + passoDoGuinchoNaVistoria(veiculo!.status, widget.kind),
                onVoltar: () {
                  if (parte > 0) {
                    _irPara(parte - 1);
                  } else {
                    Navigator.of(context).maybePop();
                  }
                },
                progresso: obrigatorios == null
                    ? null
                    : Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          LinearProgressIndicator(
                            value: answeredRequired / totalRequired,
                            semanticsLabel: 'Progresso dos campos obrigatórios',
                          ),
                          const SizedBox(height: 8),
                          Text(obrigatorios),
                        ],
                      ),
                campos: [
                  if (data.offline)
                    const CampoFaixa(
                      tom: CampoTom.atencao,
                      icone: Icons.cloud_off_outlined,
                      destaque: 'Sem conexão',
                      texto: 'As respostas ficam guardadas no aparelho.',
                    ),
                  ...itens,
                ],
                rodape: rodapePorParte,
              )
            : ErpScaffold(
                showAppBar: false,
                body: Column(
                  children: [
                    MobileScreenHeader(
                      title: titulo,
                      subtitle: guincho
                          ? (identificacao.isEmpty ? null : identificacao)
                          : obrigatorios,
                      onBack: () => Navigator.of(context).maybePop(),
                      // Na coleta e na entrega a fase já está no título.
                      trailing: guincho
                          ? null
                          : MobilePill(
                              label: widget.kind.label,
                              tone: PillTone.info,
                            ),
                    ),
                    if (guincho)
                      Container(
                        color: context.psCores.superficie,
                        padding: const EdgeInsets.fromLTRB(12, 4, 12, 8),
                        child: MobileShortSteps(
                          labels: passosDoGuincho,
                          current: passoDoGuinchoNaVistoria(
                            veiculo!.status,
                            widget.kind,
                          ),
                        ),
                      ),
                    if (totalRequired > 0)
                      LinearProgressIndicator(
                        value: answeredRequired / totalRequired,
                        semanticsLabel: 'Progresso dos campos obrigatórios',
                      ),
                    if (guincho && obrigatorios != null)
                      Padding(
                        padding: const EdgeInsets.fromLTRB(16, 6, 16, 0),
                        child: Align(
                          alignment: Alignment.centerLeft,
                          child: Text(
                            obrigatorios,
                            style: TextStyle(
                              fontSize: PsLetra.rotulo,
                              color: context.psCores.textoMudo,
                            ),
                          ),
                        ),
                      ),
                    // B-LEG-M02-10c — estados da correção e do offline (pátio):
                    // motivo/versões em PT-BR, aviso honesto de conflito e a marca
                    // de trabalho guardado no aparelho. Sem termo técnico nem UUID.
                    // Só na vistoria de pátio: o layout das fases de OS não muda.
                    if (widget.kind == MobileChecklistRunKind.yardEntry &&
                        (data.correction != null ||
                            data.blockedNotice != null ||
                            data.awaitingSend ||
                            data.offline))
                      Padding(
                        padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            if (data.correction != null)
                              _CorrectionBanner(
                                info: data.correction!,
                                onReattach: () => _reattachCorrectionWork(repo),
                              ),
                            if (data.blockedNotice != null)
                              Padding(
                                padding: const EdgeInsets.only(top: 8),
                                child: Container(
                                  padding: const EdgeInsets.all(12),
                                  decoration: BoxDecoration(
                                    color: context.psCores.erroFundo,
                                    borderRadius: BorderRadius.circular(12),
                                  ),
                                  child: Row(
                                    crossAxisAlignment:
                                        CrossAxisAlignment.start,
                                    children: [
                                      Icon(
                                        Icons.error_outline,
                                        size: 20,
                                        color: context.psCores.textoSobreEstado(
                                          context.psCores.erro,
                                        ),
                                      ),
                                      const SizedBox(width: 8),
                                      Expanded(
                                        child: Text(
                                          data.blockedNotice!,
                                          style: TextStyle(
                                            color: context.psCores
                                                .textoSobreEstado(
                                                  context.psCores.erro,
                                                ),
                                          ),
                                        ),
                                      ),
                                    ],
                                  ),
                                ),
                              ),
                            if (data.awaitingSend || data.offline)
                              Padding(
                                padding: const EdgeInsets.only(top: 8),
                                child: Row(
                                  children: [
                                    Icon(
                                      Icons.cloud_off,
                                      size: 16,
                                      color: Theme.of(
                                        context,
                                      ).colorScheme.onSurfaceVariant,
                                    ),
                                    const SizedBox(width: 6),
                                    Expanded(
                                      child: Text(
                                        data.offline
                                            ? 'Sem conexão agora. O trabalho fica salvo no aparelho e é enviado quando a conexão voltar.'
                                            : 'Trabalho salvo no aparelho — aguardando envio.',
                                        style: Theme.of(
                                          context,
                                        ).textTheme.bodySmall,
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                          ],
                        ),
                      ),
                    Expanded(
                      child: ListView.separated(
                        // Cada parte começa do topo, com os seus próprios cartões.
                        key: ValueKey('vistoria-parte-$parte'),
                        padding: const EdgeInsets.all(16),
                        itemCount: itens.length,
                        separatorBuilder: (_, _) => const SizedBox(height: 8),
                        itemBuilder: (_, i) => itens[i],
                      ),
                    ),
                    if (emPartes) rodapePorParte,
                  ],
                ),
              );

        // "Voltar" (do aparelho ou do topo) volta uma parte antes de sair.
        return PopScope(
          canPop: parte == 0,
          onPopInvokedWithResult: (saiu, _) {
            if (!saiu) _irPara(parte - 1);
          },
          child: tela,
        );
      },
    );
  }
}

// ---------------------------------------------------------------------------
// Loaded data record
// ---------------------------------------------------------------------------

class _RunData {
  const _RunData({
    required this.schema,
    required this.runId,
    this.deliveryUnverified = false,
    this.offline = false,
    this.correction,
    this.blockedNotice,
    this.awaitingSend = false,
    this.workOrder,
  });

  final MobileChecklistSchema schema;

  /// `null` quando a run ainda não foi despachada (estado "aguardando despacho").
  final String? runId;

  /// B-SAN3-14 — sem sinal, a entrega que o servidor nunca confirmou.
  final bool deliveryUnverified;

  /// B-LEG-M02-10c — dados desatualizados/offline e estados da correção.
  final bool offline;
  final YardCorrectionInfo? correction;
  final String? blockedNotice;
  final bool awaitingSend;

  /// F2 — a OS atendida, quando já está no aparelho.
  final WorkOrder? workOrder;
}

/// B-LEG-M02-10c — a vistoria corrigida (Q6=A: a gestão reabre, o campo
/// recebe a tarefa). Mostra o motivo declarado pela gestão quando o recibo do
/// replay já o trouxe, e deixa claro que a versão anterior permanece guardada.
/// Nunca promete "correção concluída": a tarefa está em andamento, e o que
/// estava preso na vistoria anterior só reenvia por escolha do campo.
class _CorrectionBanner extends StatelessWidget {
  const _CorrectionBanner({required this.info, required this.onReattach});

  final YardCorrectionInfo info;
  final VoidCallback onReattach;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    return Container(
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: colors.secondaryContainer,
        borderRadius: BorderRadius.circular(12),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(
                Icons.fact_check_outlined,
                size: 20,
                color: colors.onSecondaryContainer,
              ),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  'Vistoria em correção',
                  style: TextStyle(
                    fontWeight: FontWeight.w600,
                    color: colors.onSecondaryContainer,
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 6),
          Text(
            info.reopenReason != null
                ? 'Motivo informado pela gestão: ${info.reopenReason}'
                : 'A gestão reabriu esta vistoria. O motivo aparece após a '
                      'sincronização.',
            style: TextStyle(color: colors.onSecondaryContainer),
          ),
          if (info.hasPreviousVersion) ...[
            const SizedBox(height: 4),
            Text(
              'A versão anterior permanece guardada para consulta.',
              style: TextStyle(color: colors.onSecondaryContainer),
            ),
            const SizedBox(height: 8),
            OutlinedButton.icon(
              onPressed: onReattach,
              icon: const Icon(Icons.replay, size: 18),
              label: const Text('Reenviar trabalho da vistoria anterior'),
            ),
          ],
        ],
      ),
    );
  }
}

// ---------------------------------------------------------------------------
// Field card
// ---------------------------------------------------------------------------

class _FieldCard extends StatelessWidget {
  const _FieldCard({
    required this.field,
    required this.ctrl,
    required this.checklistId,
    required this.runId,
    required this.kind,
    required this.listarAvarias,
    required this.onAnswer,
    required this.pickAndAttach,
    required this.signatureRepository,
    required this.onSignatureConfirmed,
    this.answer,
    this.vehicleType,
  });

  final MobileChecklistField field;
  final MobileChecklistAnswer? answer;
  final TextEditingController ctrl;
  final String checklistId;
  final String runId;
  final MobileChecklistRunKind kind;
  final bool listarAvarias;
  final String? vehicleType;
  final void Function(MobileChecklistAnswer) onAnswer;
  final Future<MobileChecklistAttachmentMetadata?> Function(
    String fieldId,
    EvidenceCaptureSource source,
  )
  pickAndAttach;
  final ChecklistRepository signatureRepository;
  final ValueChanged<MobileChecklistAnswer> onSignatureConfirmed;

  @override
  Widget build(BuildContext context) {
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Expanded(
                  child: Text(
                    field.label,
                    style: Theme.of(context).textTheme.titleSmall,
                  ),
                ),
                if (field.required)
                  Text(' *', style: TextStyle(color: context.psCores.erro)),
              ],
            ),
            if (field.description != null) ...[
              const SizedBox(height: 4),
              Text(
                field.description!,
                style: Theme.of(context).textTheme.bodySmall,
              ),
            ],
            const SizedBox(height: 12),
            _buildInput(context),
          ],
        ),
      ),
    );
  }

  Widget _buildInput(BuildContext context) {
    return switch (field.type) {
      MobileChecklistFieldType.text => TextField(
        controller: ctrl,
        decoration: const InputDecoration(
          border: OutlineInputBorder(),
          hintText: 'Digite o valor',
        ),
        onChanged: (v) => onAnswer(
          MobileChecklistAnswer(
            fieldId: field.id,
            textValue: v.trim().isEmpty ? null : v,
            answeredAt: DateTime.now(),
          ),
        ),
      ),
      MobileChecklistFieldType.number => TextField(
        controller: ctrl,
        decoration: const InputDecoration(
          border: OutlineInputBorder(),
          hintText: 'Digite o número',
        ),
        keyboardType: const TextInputType.numberWithOptions(decimal: true),
        onChanged: (v) => onAnswer(
          MobileChecklistAnswer(
            fieldId: field.id,
            numberValue: double.tryParse(v),
            answeredAt: DateTime.now(),
          ),
        ),
      ),
      MobileChecklistFieldType.boolean => SwitchListTile(
        title: Text(answer?.boolValue == true ? 'Sim' : 'Não'),
        value: answer?.boolValue ?? false,
        contentPadding: EdgeInsets.zero,
        onChanged: (v) => onAnswer(
          MobileChecklistAnswer(
            fieldId: field.id,
            boolValue: v,
            answeredAt: DateTime.now(),
          ),
        ),
      ),
      MobileChecklistFieldType.singleChoice when field.options != null =>
        RadioGroup<String>(
          groupValue: answer?.choiceValue,
          onChanged: (v) {
            if (v == null) return;
            onAnswer(
              MobileChecklistAnswer(
                fieldId: field.id,
                choiceValue: v,
                answeredAt: DateTime.now(),
              ),
            );
          },
          child: Column(
            children: [
              for (final opt in field.options!)
                RadioListTile<String>(
                  title: Text(opt.label),
                  value: opt.value,
                  contentPadding: EdgeInsets.zero,
                ),
            ],
          ),
        ),
      MobileChecklistFieldType.multiChoice when field.options != null =>
        _buildMultiChoice(),
      MobileChecklistFieldType.vehicleSelector => _VehicleSelectorField(
        field: field,
        answer: answer,
        onAnswer: onAnswer,
      ),
      MobileChecklistFieldType.photoUpload => _PhotoUploadField(
        field: field,
        answer: answer,
        onAnswer: onAnswer,
        pickAndAttach: pickAndAttach,
      ),
      MobileChecklistFieldType.beforeAfter => _BeforeAfterField(
        field: field,
        answer: answer,
        onAnswer: onAnswer,
        pickAndAttach: pickAndAttach,
      ),
      MobileChecklistFieldType.observation => TextField(
        controller: ctrl,
        decoration: const InputDecoration(
          border: OutlineInputBorder(),
          hintText: 'Adicione observações',
        ),
        maxLines: 4,
        onChanged: (v) => onAnswer(
          MobileChecklistAnswer(
            fieldId: field.id,
            observationText: v.trim().isEmpty ? null : v,
            answeredAt: DateTime.now(),
          ),
        ),
      ),
      MobileChecklistFieldType.damageMap => _AvariasCampo(
        runId: runId,
        listar: listarAvarias,
        onMarcar: () {
          final vt = vehicleType ?? 'sedan';
          // componentId = id do campo de mapa de danos: o backend exige
          // component_id no marker_create (senão o marcador é rejeitado).
          context.push(
            '${kind == MobileChecklistRunKind.yardEntry ? '/yard-operation' : ''}/checklists/$checklistId/run/damage-map'
            '?runId=$runId&vehicleType=$vt&componentId=${field.id}',
          );
        },
      ),
      MobileChecklistFieldType.acknowledgement => OutlinedButton.icon(
        onPressed: () => context.push(
          '${kind == MobileChecklistRunKind.yardEntry ? '/yard-operation' : ''}/checklists/$checklistId/run/acknowledgement?runId=$runId',
        ),
        icon: const Icon(Icons.verified_user_outlined),
        label: const Text('Registrar ciência'),
      ),
      MobileChecklistFieldType.signature => _SignatureField(
        field: field,
        answer: answer,
        onAnswer: onAnswer,
        repository: signatureRepository,
        runId: runId,
        onConfirmed: onSignatureConfirmed,
        deliveryMode: kind == MobileChecklistRunKind.delivery,
      ),
      _ => Container(
        padding: const EdgeInsets.all(12),
        decoration: BoxDecoration(
          color: Theme.of(context).colorScheme.surfaceContainerHighest,
          borderRadius: BorderRadius.circular(8),
        ),
        child: Text(
          'Componente não suportado nesta versão do app.',
          style: Theme.of(context).textTheme.bodySmall,
        ),
      ),
    };
  }

  Widget _buildMultiChoice() {
    final selected = answer?.multiChoiceValues?.toSet() ?? <String>{};
    return Column(
      children: [
        for (final opt in field.options!)
          CheckboxListTile(
            value: selected.contains(opt.value),
            title: Text(opt.label),
            dense: true,
            contentPadding: EdgeInsets.zero,
            onChanged: (v) {
              final updated = Set<String>.from(selected);
              if (v == true) {
                updated.add(opt.value);
              } else {
                updated.remove(opt.value);
              }
              onAnswer(
                MobileChecklistAnswer(
                  fieldId: field.id,
                  multiChoiceValues: updated.isEmpty ? null : updated.toList(),
                  answeredAt: DateTime.now(),
                ),
              );
            },
          ),
      ],
    );
  }
}

// ---------------------------------------------------------------------------
// damageMap — o botão e o que já foi marcado
// ---------------------------------------------------------------------------

class _AvariasCampo extends ConsumerWidget {
  const _AvariasCampo({
    required this.runId,
    required this.listar,
    required this.onMarcar,
  });

  final String runId;
  final bool listar;
  final VoidCallback onMarcar;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    // Observa o repositório: marcar no mapa redesenha a lista na volta.
    final repo = ref.watch(checklistRepositoryProvider);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        OutlinedButton.icon(
          onPressed: onMarcar,
          icon: const Icon(Icons.car_repair_outlined),
          label: const Text('Marcar avaria'),
        ),
        if (listar)
          FutureBuilder<List<MobileChecklistMarker>>(
            future: repo.getMarkers(runId),
            builder: (context, snapshot) =>
                ListaAvarias(marcadores: snapshot.data ?? const []),
          ),
      ],
    );
  }
}

// ---------------------------------------------------------------------------
// vehicleSelector — StatefulWidget (tracks active view tab locally)
// ---------------------------------------------------------------------------

class _VehicleSelectorField extends StatefulWidget {
  const _VehicleSelectorField({
    required this.field,
    required this.onAnswer,
    this.answer,
  });

  final MobileChecklistField field;
  final MobileChecklistAnswer? answer;
  final void Function(MobileChecklistAnswer) onAnswer;

  @override
  State<_VehicleSelectorField> createState() => _VehicleSelectorFieldState();
}

class _VehicleSelectorFieldState extends State<_VehicleSelectorField> {
  String _activeView = 'left';

  @override
  Widget build(BuildContext context) {
    final options = widget.field.options?.isNotEmpty == true
        ? widget.field.options!
        : VehicleAssetHelper.defaultOptions;
    final vehicleType = widget.answer?.choiceValue ?? options.first.value;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        InputDecorator(
          decoration: const InputDecoration(
            labelText: 'Tipo de veículo',
            border: OutlineInputBorder(),
            contentPadding: EdgeInsets.symmetric(horizontal: 12, vertical: 4),
          ),
          child: DropdownButton<String>(
            value: widget.answer?.choiceValue,
            isExpanded: true,
            underline: const SizedBox.shrink(),
            hint: const Text('Selecione'),
            items: options
                .map(
                  (opt) => DropdownMenuItem<String>(
                    value: opt.value,
                    child: Text(opt.label),
                  ),
                )
                .toList(),
            onChanged: (v) {
              if (v == null) return;
              widget.onAnswer(
                MobileChecklistAnswer(
                  fieldId: widget.field.id,
                  choiceValue: v,
                  answeredAt: DateTime.now(),
                ),
              );
            },
          ),
        ),
        const SizedBox(height: 12),
        Text(
          'Vista do veículo',
          style: Theme.of(
            context,
          ).textTheme.labelMedium?.copyWith(fontWeight: FontWeight.w600),
        ),
        const SizedBox(height: 8),
        Row(
          mainAxisAlignment: MainAxisAlignment.spaceEvenly,
          children: VehicleAssetHelper.views.map((view) {
            final selected = _activeView == view;
            return GestureDetector(
              onTap: () => setState(() => _activeView = view),
              child: AnimatedContainer(
                duration: const Duration(milliseconds: 150),
                padding: const EdgeInsets.all(4),
                decoration: BoxDecoration(
                  border: Border.all(
                    color: selected
                        ? Theme.of(context).colorScheme.primary
                        : context.psCores.borda,
                    width: selected ? 2 : 1,
                  ),
                  borderRadius: BorderRadius.circular(8),
                ),
                child: Column(
                  children: [
                    SizedBox(
                      width: 56,
                      height: 42,
                      child: FundoDoDesenho(
                        child: Image.asset(
                          VehicleAssetHelper.assetPath(vehicleType, view),
                          fit: BoxFit.contain,
                          errorBuilder: (_, _, _) => Icon(
                            Icons.directions_car_outlined,
                            color: context.psCores.textoMudo,
                          ),
                        ),
                      ),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      VehicleAssetHelper.viewLabels[view] ?? view,
                      style: TextStyle(
                        fontSize: PsLetra.legenda,
                        color: selected
                            ? Theme.of(context).colorScheme.primary
                            : context.psCores.textoMudo,
                        fontWeight: selected
                            ? FontWeight.w700
                            : FontWeight.normal,
                      ),
                    ),
                  ],
                ),
              ),
            );
          }).toList(),
        ),
        const SizedBox(height: 12),
        ClipRRect(
          borderRadius: BorderRadius.circular(8),
          child: FundoDoDesenho(
            child: Image.asset(
              VehicleAssetHelper.assetPath(vehicleType, _activeView),
              width: double.infinity,
              height: 140,
              fit: BoxFit.contain,
              errorBuilder: (_, _, _) => Container(
                height: 140,
                color: Theme.of(context).colorScheme.surfaceContainerHighest,
                child: Center(
                  child: Icon(
                    Icons.directions_car_outlined,
                    size: 48,
                    color: Theme.of(context).colorScheme.outline,
                  ),
                ),
              ),
            ),
          ),
        ),
      ],
    );
  }
}

// ---------------------------------------------------------------------------
// photoUpload — StatefulWidget (tracks adding state)
// ---------------------------------------------------------------------------

class _PhotoUploadField extends StatefulWidget {
  const _PhotoUploadField({
    required this.field,
    required this.onAnswer,
    required this.pickAndAttach,
    this.answer,
  });

  final MobileChecklistField field;
  final MobileChecklistAnswer? answer;
  final void Function(MobileChecklistAnswer) onAnswer;
  final Future<MobileChecklistAttachmentMetadata?> Function(
    String fieldId,
    EvidenceCaptureSource source,
  )
  pickAndAttach;

  @override
  State<_PhotoUploadField> createState() => _PhotoUploadFieldState();
}

class _PhotoUploadFieldState extends State<_PhotoUploadField> {
  bool _adding = false;

  Future<void> _add() async {
    final source = await showEvidenceSourcePicker(context);
    if (source == null || !mounted) return;
    setState(() => _adding = true);
    try {
      final att = await widget.pickAndAttach(widget.field.id, source);
      if (att == null) return;
      widget.onAnswer(
        MobileChecklistAnswer(
          fieldId: widget.field.id,
          textValue: att.localId,
          answeredAt: DateTime.now(),
        ),
      );
    } finally {
      if (mounted) setState(() => _adding = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final hasAtt = widget.answer?.textValue != null;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        OutlinedButton.icon(
          onPressed: _adding ? null : _add,
          icon: Icon(
            _adding ? Icons.hourglass_empty : Icons.add_a_photo_outlined,
          ),
          label: Text(
            _adding
                ? 'Registrando...'
                : hasAtt
                ? 'Tirar outra foto'
                : 'Tirar foto',
          ),
        ),
        if (hasAtt) ...[
          const SizedBox(height: 8),
          Row(
            children: [
              Icon(
                Icons.check_circle_outline,
                color: context.psCores.sucesso,
                size: 16,
              ),
              const SizedBox(width: 4),
              Text(
                'Foto registrada',
                style: TextStyle(
                  color: context.psCores.sucesso,
                  fontSize: PsLetra.rotulo,
                ),
              ),
              const SizedBox(width: 8),
              const Chip(label: Text('Aguardando envio')),
            ],
          ),
        ],
      ],
    );
  }
}

// ---------------------------------------------------------------------------
// beforeAfter — StatefulWidget (tracks adding state for each side)
// ---------------------------------------------------------------------------

class _BeforeAfterField extends StatefulWidget {
  const _BeforeAfterField({
    required this.field,
    required this.onAnswer,
    required this.pickAndAttach,
    this.answer,
  });

  final MobileChecklistField field;
  final MobileChecklistAnswer? answer;
  final void Function(MobileChecklistAnswer) onAnswer;
  final Future<MobileChecklistAttachmentMetadata?> Function(
    String fieldId,
    EvidenceCaptureSource source,
  )
  pickAndAttach;

  @override
  State<_BeforeAfterField> createState() => _BeforeAfterFieldState();
}

class _BeforeAfterFieldState extends State<_BeforeAfterField> {
  bool _addingBefore = false;
  bool _addingAfter = false;

  String? _extractId(String tag) {
    final prefix = '$tag:';
    return widget.answer?.multiChoiceValues
        ?.where((v) => v.startsWith(prefix))
        .map((v) => v.substring(prefix.length))
        .firstOrNull;
  }

  void _updateAnswer(String? beforeId, String? afterId) {
    final values = <String>[
      if (beforeId != null) 'before:$beforeId',
      if (afterId != null) 'after:$afterId',
    ];
    widget.onAnswer(
      MobileChecklistAnswer(
        fieldId: widget.field.id,
        multiChoiceValues: values.isEmpty ? null : values,
        answeredAt: DateTime.now(),
      ),
    );
  }

  Future<void> _addBefore() async {
    final source = await showEvidenceSourcePicker(context);
    if (source == null || !mounted) return;
    final afterId = _extractId('after');
    setState(() => _addingBefore = true);
    try {
      final att = await widget.pickAndAttach(
        '${widget.field.id}_before',
        source,
      );
      if (att == null) return;
      _updateAnswer(att.localId, afterId);
    } finally {
      if (mounted) setState(() => _addingBefore = false);
    }
  }

  Future<void> _addAfter() async {
    final source = await showEvidenceSourcePicker(context);
    if (source == null || !mounted) return;
    final beforeId = _extractId('before');
    setState(() => _addingAfter = true);
    try {
      final att = await widget.pickAndAttach(
        '${widget.field.id}_after',
        source,
      );
      if (att == null) return;
      _updateAnswer(beforeId, att.localId);
    } finally {
      if (mounted) setState(() => _addingAfter = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final beforeId = _extractId('before');
    final afterId = _extractId('after');
    return Column(
      children: [
        _PhotoRow(
          label: 'Antes',
          hasAttachment: beforeId != null,
          adding: _addingBefore,
          onTap: _addBefore,
        ),
        const SizedBox(height: 10),
        _PhotoRow(
          label: 'Depois',
          hasAttachment: afterId != null,
          adding: _addingAfter,
          onTap: _addAfter,
        ),
      ],
    );
  }
}

// ---------------------------------------------------------------------------
// signature — assinatura persistida (traços salvos no answer.textValue)
// ---------------------------------------------------------------------------

class _SignatureField extends ConsumerStatefulWidget {
  const _SignatureField({
    required this.field,
    required this.onAnswer,
    required this.repository,
    required this.runId,
    required this.onConfirmed,
    this.answer,
    this.deliveryMode = false,
  });

  final MobileChecklistField field;
  final MobileChecklistAnswer? answer;
  final void Function(MobileChecklistAnswer) onAnswer;
  final ChecklistRepository repository;
  final String runId;
  final ValueChanged<MobileChecklistAnswer> onConfirmed;
  final bool deliveryMode;

  @override
  ConsumerState<_SignatureField> createState() => _SignatureFieldState();
}

class _SignatureFieldState extends ConsumerState<_SignatureField> {
  bool _opening = false;

  String get _title =>
      widget.deliveryMode ? 'Assinatura de quem recebeu' : widget.field.label;

  String get _role =>
      widget.field.metadata?['signatureRole'] ??
      (widget.deliveryMode ? 'responsible' : 'inspector');

  MobileChecklistSignatureAnswer? get _signature =>
      MobileChecklistSignatureAnswer.tryDecode(widget.answer?.textValue);

  Future<String?> _askName(
    BuildContext context, {
    required String initialName,
    Future<void> Function(String)? onChanged,
  }) async {
    var name = initialName;
    Future<void>? pending;
    return showDialog<String>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('Identificação de quem assina'),
        content: TextFormField(
          key: const Key('signature-name'),
          initialValue: name,
          autofocus: true,
          onChanged: (value) {
            name = value;
            final save = onChanged;
            if (save != null) {
              final write = pending = save(value);
              unawaited(
                write.catchError((Object _) {
                  if (dialogContext.mounted) _draftError(dialogContext);
                }),
              );
            }
          },
          decoration: const InputDecoration(
            labelText: 'Nome completo',
            border: OutlineInputBorder(),
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(),
            child: const Text('Cancelar'),
          ),
          FilledButton(
            key: const Key('signature-name-confirm'),
            onPressed: () async {
              final normalizedName = name.trim();
              if (normalizedName.isEmpty) return;
              try {
                await pending;
                if (dialogContext.mounted &&
                    ModalRoute.of(dialogContext)?.isCurrent == true) {
                  Navigator.of(dialogContext).pop(name);
                }
              } catch (_) {
                if (dialogContext.mounted) _draftError(dialogContext);
              }
            },
            child: const Text('Continuar'),
          ),
        ],
      ),
    );
  }

  void _draftError(BuildContext context) {
    ScaffoldMessenger.of(context).showSnackBar(
      const SnackBar(content: Text('Não foi possível guardar o rascunho.')),
    );
  }

  Future<void> _capture(BuildContext context) async {
    if (_opening) return;
    _opening = true;
    final repository = widget.repository;
    final runId = widget.runId;
    final fieldId = widget.field.id;
    final onConfirmed = widget.onConfirmed;
    final role = _role;
    final title = _title;
    final draft = repository.signatureDraft(runId, fieldId);
    bool isCurrent() =>
        mounted &&
        widget.runId == runId &&
        widget.field.id == fieldId &&
        identical(repository, ref.read(checklistRepositoryProvider));
    try {
      final values = await draft?.load() ?? const <String, String>{};
      if (!context.mounted || !isCurrent()) return;
      final originalStrokes = values['strokes'] ?? '';
      final name = await _askName(
        context,
        initialName: values['name'] ?? _signature?.name ?? '',
        onChanged: draft == null
            ? null
            : (name) => draft.save({'name': name, 'strokes': originalStrokes}),
      );
      if (name == null || !context.mounted || !isCurrent()) return;
      await Navigator.of(context).push<void>(
        MaterialPageRoute(
          fullscreenDialog: true,
          builder: (captureContext) => AssinaturaPaisagemTela(
            titulo: title,
            tracosIniciais: originalStrokes,
            onTracoTerminado: draft == null
                ? null
                : (strokes) => draft.save({'name': name, 'strokes': strokes}),
            onLimpar: draft?.clear,
            onConfirmar: (strokes) async {
              final bytes = await SignatureImage.renderPng(strokes);
              if (!isCurrent()) throw StateError('A vistoria mudou.');
              final answer = await repository.confirmSignature(
                runId: runId,
                fieldId: fieldId,
                role: role,
                name: name.trim(),
                bytes: bytes,
              );
              if (isCurrent()) onConfirmed(answer);
              if (captureContext.mounted) Navigator.of(captureContext).pop();
            },
          ),
        ),
      );
    } catch (_) {
      if (context.mounted) _draftError(context);
    } finally {
      _opening = false;
    }
  }

  Future<void> _refuse(BuildContext context) async {
    final name = await _askName(context, initialName: _signature?.name ?? '');
    if (name == null || !mounted) return;
    widget.onAnswer(
      MobileChecklistAnswer(
        fieldId: widget.field.id,
        textValue: MobileChecklistSignatureAnswer(
          status: 'refused',
          role: _role,
          name: name.trim(),
        ).encode(),
        answeredAt: DateTime.now(),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final signature = _signature;
    final hasSignature = signature?.isSigned == true;
    final refused = signature?.isRefused == true;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        if (widget.deliveryMode) ...[
          Text(
            'Assinatura de quem recebeu',
            style: Theme.of(
              context,
            ).textTheme.labelMedium?.copyWith(fontWeight: FontWeight.w600),
          ),
          const SizedBox(height: 8),
        ],
        if (hasSignature || refused) ...[
          Row(
            children: [
              Icon(
                Icons.check_circle_outline,
                color: refused
                    ? context.psCores.atencao
                    : context.psCores.sucesso,
                size: 16,
              ),
              const SizedBox(width: 4),
              Text(
                refused ? 'Recusa registrada' : 'Assinatura registrada',
                style: TextStyle(
                  color: refused
                      ? context.psCores.atencao
                      : context.psCores.sucesso,
                  fontSize: PsLetra.rotulo,
                ),
              ),
            ],
          ),
          const SizedBox(height: 8),
        ],
        Wrap(
          spacing: 8,
          children: [
            OutlinedButton.icon(
              key: const Key('signature-open'),
              onPressed: () => _capture(context),
              icon: const Icon(Icons.draw_outlined),
              label: Text(hasSignature ? 'Refazer assinatura' : 'Assinar'),
            ),
            TextButton(
              key: const Key('signature-refuse'),
              onPressed: () => _refuse(context),
              child: const Text('Registrar recusa'),
            ),
          ],
        ),
      ],
    );
  }
}

class _PhotoRow extends StatelessWidget {
  const _PhotoRow({
    required this.label,
    required this.hasAttachment,
    required this.adding,
    required this.onTap,
  });

  final String label;
  final bool hasAttachment;
  final bool adding;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Row(
      children: [
        Container(
          width: 56,
          height: 48,
          decoration: BoxDecoration(
            color: hasAttachment
                ? context.psCores.sucessoFundo
                : context.psCores.superficie2,
            borderRadius: BorderRadius.circular(8),
            border: Border.all(
              color: hasAttachment
                  ? context.psCores.sucesso
                  : context.psCores.borda,
            ),
          ),
          child: Icon(
            hasAttachment
                ? Icons.check_circle_outline
                : Icons.add_a_photo_outlined,
            color: hasAttachment
                ? context.psCores.textoSobreEstado(context.psCores.sucesso)
                : context.psCores.textoMudo,
            size: 24,
          ),
        ),
        const SizedBox(width: 12),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(label, style: const TextStyle(fontWeight: FontWeight.w600)),
              Text(
                hasAttachment ? 'Foto registrada' : 'Sem foto',
                style: TextStyle(
                  color: hasAttachment
                      ? context.psCores.sucesso
                      : context.psCores.textoMudo,
                  fontSize: PsLetra.legenda,
                ),
              ),
            ],
          ),
        ),
        OutlinedButton(
          onPressed: adding ? null : onTap,
          child: Text(
            adding
                ? '...'
                : hasAttachment
                ? 'Substituir'
                : 'Adicionar',
          ),
        ),
      ],
    );
  }
}

// ---------------------------------------------------------------------------
// "Aguardando despacho" — a run ainda não foi criada pelo despacho, ou a
// provisão da run falhou. O guincheiro não cria a run (D-CHK-DISPATCH-CREATE).
// ---------------------------------------------------------------------------

// Público (não `_`) para permitir o widget test de fumaça (junta PR-B §6c).
class AwaitingDispatchView extends StatelessWidget {
  const AwaitingDispatchView({
    required this.title,
    required this.kind,
    required this.onBack,
    required this.onRetry,
    this.deliveryUnverified = false,
    super.key,
  });

  final String title;
  final MobileChecklistRunKind kind;
  final VoidCallback onBack;
  final VoidCallback onRetry;
  final bool deliveryUnverified;

  @override
  Widget build(BuildContext context) {
    return ErpScaffold(
      showAppBar: false,
      body: Column(
        children: [
          MobileScreenHeader(
            title: title,
            onBack: onBack,
            trailing: MobilePill(label: kind.label, tone: PillTone.info),
          ),
          Expanded(
            child: Center(
              child: SingleChildScrollView(
                padding: const EdgeInsets.all(24),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(
                      Icons.pending_actions_outlined,
                      size: 56,
                      color: Theme.of(context).colorScheme.outline,
                    ),
                    const SizedBox(height: 16),
                    Text(
                      deliveryUnverified
                          ? 'Entrega não verificada'
                          : 'Aguardando liberação da vistoria',
                      textAlign: TextAlign.center,
                      style: Theme.of(context).textTheme.titleMedium,
                    ),
                    const SizedBox(height: 8),
                    Text(
                      deliveryUnverified
                          ? 'Entrega não verificada — conecte-se para atualizar.'
                          : 'A vistoria ainda não foi liberada para esta OS. '
                                'Assim que a central liberar, ela aparece aqui '
                                'para você responder.\n\n'
                                'Se você já deveria ter recebido, pode ser uma '
                                'falha ao preparar a vistoria — tente atualizar '
                                'em instantes.',
                      textAlign: TextAlign.center,
                      style: Theme.of(context).textTheme.bodyMedium,
                    ),
                    const SizedBox(height: 20),
                    SizedBox(
                      height: 48,
                      child: FilledButton.icon(
                        onPressed: onRetry,
                        icon: const Icon(Icons.refresh),
                        label: const Text('Atualizar'),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}
