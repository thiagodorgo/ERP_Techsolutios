import 'dart:async';

import 'package:flutter/material.dart';

import '../../../shared/theme/ps_cores.dart';
import '../../../shared/theme/ps_letra.dart';
import '../../../shared/ui/campo_kit.dart';
import '../../checklists/ui/signature_pad.dart';

enum EnvioEvidencia {
  rascunho,
  armazenado,
  enviando,
  noAparelho,
  falha,
  conflito,
}

class ArquivoEvidencia {
  const ArquivoEvidencia({
    required this.id,
    required this.titulo,
    required this.envio,
    this.descricao = '',
    this.documento = false,
    this.progresso,
  });

  final String id;
  final String titulo;
  final String descricao;
  final EnvioEvidencia envio;
  final bool documento;
  final double? progresso;
}

/// A origem dos arquivos, a gravação e o reenvio pertencem ao fluxo da OS.
class RegistroEvidenciaTela extends StatelessWidget {
  const RegistroEvidenciaTela({
    required this.codigoOs,
    required this.arquivos,
    this.situacao = CampoSituacao.normal,
    this.minutosDesdeAtualizacao,
    this.onAnexar,
    this.onSalvarDescricao,
    this.onCarregarDescricao,
    this.onEditarDescricao,
    this.onReenviar,
    this.onVoltar,
    this.onTentarDeNovo,
    super.key,
  });

  final String codigoOs;
  final List<ArquivoEvidencia> arquivos;
  final CampoSituacao situacao;
  final int? minutosDesdeAtualizacao;
  final VoidCallback? onAnexar;
  final Future<void> Function(String id, String descricao)? onSalvarDescricao;
  final Future<String?> Function(String id)? onCarregarDescricao;
  final Future<void> Function(String id, String descricao)? onEditarDescricao;
  final ValueChanged<ArquivoEvidencia>? onReenviar;
  final VoidCallback? onVoltar;
  final VoidCallback? onTentarDeNovo;

  static (String, CampoTom) _selo(EnvioEvidencia envio) => switch (envio) {
    EnvioEvidencia.rascunho => ('Rascunho', CampoTom.neutro),
    EnvioEvidencia.armazenado => ('Armazenado', CampoTom.sucesso),
    EnvioEvidencia.enviando => ('Enviando', CampoTom.pendente),
    EnvioEvidencia.noAparelho => ('Salvo no aparelho', CampoTom.informacao),
    EnvioEvidencia.falha => ('Falha no envio', CampoTom.erro),
    EnvioEvidencia.conflito => ('Conflito', CampoTom.erro),
  };

  Widget _arquivo(BuildContext context, ArquivoEvidencia arquivo) {
    final (rotulo, tom) = _selo(arquivo.envio);
    final salvar = onSalvarDescricao;
    final carregar = onCarregarDescricao;
    final editar = onEditarDescricao;
    final selo = CampoChip(rotulo, tom: tom);
    final fonteGrande =
        MediaQuery.textScalerOf(context).scale(PsLetra.legenda) >
        PsLetra.rotulo;
    return CampoCartao(
      key: ValueKey(arquivo.id),
      padding: EdgeInsets.zero,
      child: InkWell(
        onTap: arquivo.envio == EnvioEvidencia.rascunho && salvar != null
            ? () => showDialog<void>(
                context: context,
                builder: (context) => _DescricaoEvidencia(
                  arquivo: arquivo,
                  onSalvar: (descricao) => salvar(arquivo.id, descricao),
                  onCarregar: carregar == null
                      ? null
                      : () => carregar(arquivo.id),
                  onEditar: editar == null
                      ? null
                      : (texto) => editar(arquivo.id, texto),
                ),
              )
            : null,
        child: Container(
          constraints: const BoxConstraints(minHeight: campoAlvoMinimo),
          decoration: BoxDecoration(
            border: Border(
              left: BorderSide(color: campoTom(context, tom).frente, width: 4),
            ),
          ),
          padding: const EdgeInsets.all(12),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Icon(
                    arquivo.documento
                        ? Icons.description_outlined
                        : Icons.photo_camera_outlined,
                  ),
                  const SizedBox(width: 8),
                  Expanded(child: Text(arquivo.titulo)),
                  if (!fonteGrande) ...[const SizedBox(width: 8), selo],
                ],
              ),
              if (arquivo.descricao.trim().isNotEmpty) Text(arquivo.descricao),
              if (fonteGrande) ...[const SizedBox(height: 6), selo],
              if (arquivo.envio == EnvioEvidencia.falha && onReenviar != null)
                Align(
                  alignment: AlignmentDirectional.centerEnd,
                  child: TextButton(
                    style: TextButton.styleFrom(
                      minimumSize: const Size(campoAlvoMinimo, campoAlvoMinimo),
                    ),
                    onPressed: () => onReenviar!(arquivo),
                    child: const Text('Reenviar'),
                  ),
                ),
              if (arquivo.envio == EnvioEvidencia.enviando &&
                  arquivo.progresso != null)
                LinearProgressIndicator(
                  value: arquivo.progresso,
                  semanticsLabel: 'Envio da evidência',
                ),
            ],
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return CampoTela(
      situacao: situacao,
      cabecalho: CampoCabecalho(
        titulo: 'Registro de evidência',
        subtitulo: codigoOs,
        onVoltar: onVoltar,
      ),
      filaNoRodape: false,
      rotuloCarregando: 'Carregando as evidências',
      tituloErro: 'Não foi possível carregar as evidências',
      onTentarDeNovo: onTentarDeNovo,
      corpo: [
        if (onAnexar != null)
          CampoBotaoPrincipal(
            rotulo: 'Anexar evidência',
            icone: Icons.attach_file,
            onPressed: onAnexar,
          ),
        if (arquivos.isEmpty)
          const CampoVazio(
            icone: Icons.attach_file,
            titulo: 'Nenhuma evidência ainda',
          ),
        if (arquivos.isNotEmpty) ...[
          const SizedBox(height: 12),
          const CampoSecao('Evidências anexadas'),
          for (final arquivo in arquivos) _arquivo(context, arquivo),
        ],
        if (minutosDesdeAtualizacao case final minutos?)
          CampoLinhaAtualizacao(minutos: minutos),
      ],
    );
  }
}

class _DescricaoEvidencia extends StatefulWidget {
  const _DescricaoEvidencia({
    required this.arquivo,
    required this.onSalvar,
    this.onCarregar,
    this.onEditar,
  });

  final ArquivoEvidencia arquivo;
  final Future<void> Function(String descricao) onSalvar;
  final Future<String?> Function()? onCarregar;
  final Future<void> Function(String descricao)? onEditar;

  @override
  State<_DescricaoEvidencia> createState() => _DescricaoEvidenciaState();
}

class _DescricaoEvidenciaState extends State<_DescricaoEvidencia> {
  final _form = GlobalKey<FormState>();
  late final _descricao = TextEditingController(text: widget.arquivo.descricao);
  bool _salvando = false;
  bool _erro = false;
  bool _erroLeitura = false;
  late bool _carregando = widget.onCarregar != null;
  Future<void>? _gravacaoRascunho;

  @override
  void initState() {
    super.initState();
    final carregar = widget.onCarregar;
    if (carregar != null) unawaited(_carregar(carregar));
  }

  Future<void> _carregar(Future<String?> Function() carregar) async {
    try {
      final descricao = await carregar();
      if (mounted && descricao != null) _descricao.text = descricao;
    } catch (_) {
      _erroLeitura = true;
    } finally {
      if (mounted) setState(() => _carregando = false);
    }
  }

  void _editar(String texto) {
    final editar = widget.onEditar;
    if (editar == null) return;
    final gravacao = _gravacaoRascunho = editar(texto);
    unawaited(
      gravacao.catchError((Object _) {
        if (mounted) setState(() => _erro = true);
      }),
    );
  }

  @override
  void dispose() {
    _descricao.dispose();
    super.dispose();
  }

  Future<void> _salvar() async {
    if (_salvando || !_form.currentState!.validate()) return;
    setState(() {
      _salvando = true;
      _erro = false;
    });
    try {
      await _gravacaoRascunho;
      await widget.onSalvar(_descricao.text.trim());
      if (mounted) Navigator.of(context).pop();
    } catch (_) {
      if (mounted) setState(() => _erro = true);
    } finally {
      if (mounted) setState(() => _salvando = false);
    }
  }

  @override
  Widget build(BuildContext context) => AlertDialog(
    title: const Text('Descrever evidência'),
    scrollable: true,
    content: _carregando
        ? const Text('Carregando a descrição…')
        : _erroLeitura
        ? const Text(
            'Não foi possível abrir o rascunho. Volte e tente novamente.',
          )
        : Form(
            key: _form,
            child: TextFormField(
              controller: _descricao,
              enabled: !_salvando,
              onChanged: _editar,
              minLines: 2,
              maxLines: 5,
              decoration: InputDecoration(
                labelText: 'Descrição obrigatória',
                errorText: _erro
                    ? 'Não foi possível salvar. Tente novamente.'
                    : null,
              ),
              validator: (valor) => (valor ?? '').trim().isEmpty
                  ? 'Informe a descrição da evidência.'
                  : null,
            ),
          ),
    actions: [
      TextButton(
        onPressed: _salvando ? null : () => Navigator.of(context).pop(),
        child: const Text('Voltar'),
      ),
      FilledButton(
        onPressed: _salvando || _carregando || _erroLeitura ? null : _salvar,
        child: const Text('Salvar'),
      ),
    ],
  );
}

/// B-LEG-M10-07 — Assinatura deitada (assinatura.png aprovado, maquete
/// 37d335d8): quadro grande, "Cliente ausente" (pede o motivo), "Limpar" e
/// "Confirmar assinatura", apagado até haver assinatura.
///
/// O quadro usa a largura longa do aparelho sem mudar a orientação das
/// outras telas. A ausência só aparece quando o fluxo oferece seu registro.
class AssinaturaPaisagemTela extends StatefulWidget {
  const AssinaturaPaisagemTela({
    this.titulo = 'Assinatura',
    this.situacao = CampoSituacao.normal,
    this.clienteAusente = false,
    this.onClienteAusente,
    this.onConfirmar,
    this.tracosIniciais,
    this.onTracoTerminado,
    this.onLimpar,
    this.onRegistrarAusencia,
    this.onFechar,
    super.key,
  });

  final CampoSituacao situacao;

  final String titulo;

  /// Começa no modo "Cliente ausente".
  final bool clienteAusente;
  final ValueChanged<bool>? onClienteAusente;

  /// Traços no formato do `SignatureStrokes` do checklist.
  final FutureOr<void> Function(String)? onConfirmar;
  final String? tracosIniciais;
  final Future<void> Function(String)? onTracoTerminado;
  final Future<void> Function()? onLimpar;
  final ValueChanged<String>? onRegistrarAusencia;
  final VoidCallback? onFechar;

  @override
  State<AssinaturaPaisagemTela> createState() => _AssinaturaPaisagemTelaState();
}

class _AssinaturaPaisagemTelaState extends State<AssinaturaPaisagemTela> {
  late final _traco = SignaturePadController(initial: widget.tracosIniciais);
  bool _salvando = false;
  Future<void>? _gravacaoRascunho;
  final TextEditingController _motivo = TextEditingController();
  late bool _ausente = widget.clienteAusente;

  @override
  void initState() {
    super.initState();
    _traco.addListener(() => setState(() {}));
    _motivo.addListener(() => setState(() {}));
  }

  @override
  void dispose() {
    _traco.dispose();
    _motivo.dispose();
    super.dispose();
  }

  void _gravarRascunho(Future<void> Function() gravar) {
    final gravacao = _gravacaoRascunho = gravar();
    unawaited(
      gravacao.catchError((Object _) {
        if (mounted) {
          ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(
              content: Text('Não foi possível guardar o rascunho.'),
            ),
          );
        }
      }),
    );
  }

  void _terminarTraco() {
    if (_salvando) return;
    final gravar = widget.onTracoTerminado;
    if (gravar != null) _gravarRascunho(() => gravar(_traco.encode()));
  }

  void _limpar() {
    _traco.clear();
    final limpar = widget.onLimpar;
    if (limpar != null) _gravarRascunho(limpar);
  }

  Future<void> _confirmar() async {
    final confirmar = widget.onConfirmar;
    if (_salvando || confirmar == null) return;
    setState(() => _salvando = true);
    try {
      final gravacao = _gravacaoRascunho;
      if (gravacao != null) await gravacao;
      await confirmar(_traco.encode());
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text('Não foi possível confirmar a assinatura.'),
          ),
        );
      }
    } finally {
      if (mounted) setState(() => _salvando = false);
    }
  }

  void _alternar() {
    setState(() => _ausente = !_ausente);
    widget.onClienteAusente?.call(_ausente);
  }

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    final c = context.psCores;
    final semAcesso = widget.situacao == CampoSituacao.semAcesso;

    final Widget area;
    if (semAcesso) {
      area = Center(
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(Icons.lock_outline, color: c.textoMudo),
            const SizedBox(width: 8),
            Flexible(
              child: Text(
                'Seu perfil não pode colher assinatura nesta OS.',
                style: t.bodyLarge,
              ),
            ),
          ],
        ),
      );
    } else if (_ausente) {
      area = Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            TextField(
              key: const Key('assinatura-ausente-motivo'),
              controller: _motivo,
              decoration: const InputDecoration(
                labelText: 'Cliente ausente: o que aconteceu? (obrigatório)',
                border: OutlineInputBorder(),
              ),
            ),
            const SizedBox(height: 8),
            Text(
              'A central recebe o motivo no lugar da assinatura.',
              style: t.bodySmall,
            ),
          ],
        ),
      );
    } else {
      area = Semantics(
        label: _traco.isEmpty
            ? 'Quadro de assinatura vazio'
            : 'Quadro com a assinatura do cliente',
        excludeSemantics: true,
        child: Stack(
          children: [
            Positioned.fill(
              child: SignaturePad(
                controller: _traco,
                height: double.infinity,
                readOnly: _salvando,
                onStrokeEnd: _terminarTraco,
              ),
            ),
            if (_traco.isEmpty)
              IgnorePointer(
                child: Center(
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Icon(Icons.draw_outlined, color: c.textoMudo),
                      const SizedBox(width: 6),
                      // Letra grande: a instrução quebra em vez de transbordar.
                      Flexible(
                        child: Text(
                          'Assine no quadro',
                          textAlign: TextAlign.center,
                          style: t.titleMedium?.copyWith(color: c.textoMudo),
                        ),
                      ),
                    ],
                  ),
                ),
              ),
          ],
        ),
      );
    }

    final podeConfirmar = _ausente
        ? _motivo.text.trim().isNotEmpty
        : _traco.isNotEmpty;

    final tela = Scaffold(
      body: SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(12),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                children: [
                  Expanded(
                    child: Text(
                      widget.titulo,
                      style: t.titleLarge?.copyWith(
                        fontWeight: FontWeight.w800,
                      ),
                    ),
                  ),
                  if (widget.situacao == CampoSituacao.offline)
                    const CampoChip(
                      'Sem conexão: fica no aparelho',
                      tom: CampoTom.atencao,
                      icone: Icons.cloud_off_outlined,
                    ),
                  IconButton.outlined(
                    key: const Key('signature-cancel'),
                    tooltip: 'Fechar a assinatura',
                    constraints: const BoxConstraints(
                      minWidth: 48,
                      minHeight: 48,
                    ),
                    onPressed: _salvando
                        ? null
                        : (widget.onFechar ??
                              () => Navigator.of(context).maybePop()),
                    icon: const Icon(Icons.close),
                  ),
                ],
              ),
              const SizedBox(height: 8),
              Expanded(
                child: Container(
                  decoration: BoxDecoration(
                    color: c.superficie,
                    borderRadius: BorderRadius.circular(12),
                    border: Border.all(color: c.textoMudo),
                  ),
                  clipBehavior: Clip.antiAlias,
                  child: area,
                ),
              ),
              if (!semAcesso) ...[
                const SizedBox(height: 8),
                Row(
                  children: [
                    if (widget.onRegistrarAusencia != null) ...[
                      CampoBotaoPrincipal(
                        rotulo: _ausente
                            ? 'Voltar a assinar'
                            : 'Cliente ausente',
                        perigo: true,
                        expandir: false,
                        onPressed: _alternar,
                      ),
                      const SizedBox(width: 8),
                    ],
                    CampoBotaoPrincipal(
                      key: const Key('signature-clear'),
                      rotulo: 'Limpar',
                      icone: Icons.delete_outline,
                      secundario: true,
                      expandir: false,
                      onPressed: _salvando
                          ? null
                          : _ausente
                          ? (_motivo.text.isEmpty ? null : _motivo.clear)
                          : (_traco.isEmpty && widget.onLimpar == null
                                ? null
                                : _limpar),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: CampoBotaoPrincipal(
                        key: const Key('signature-confirm'),
                        rotulo: _ausente
                            ? 'Registrar ausência'
                            : 'Confirmar assinatura',
                        icone: Icons.check,
                        onPressed: _salvando || !podeConfirmar
                            ? null
                            : (_ausente
                                  ? () => widget.onRegistrarAusencia?.call(
                                      _motivo.text.trim(),
                                    )
                                  : _confirmar),
                      ),
                    ),
                  ],
                ),
              ],
            ],
          ),
        ),
      ),
    );
    return PopScope(
      canPop: !_salvando,
      child: MediaQuery.orientationOf(context) == Orientation.portrait
          ? RotatedBox(quarterTurns: 1, child: tela)
          : tela,
    );
  }
}
