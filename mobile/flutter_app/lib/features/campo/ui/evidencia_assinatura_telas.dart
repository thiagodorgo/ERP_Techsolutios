import 'package:flutter/material.dart';

import '../../checklists/ui/signature_pad.dart';
import 'campo_kit.dart';

/// Momento do registro da evidência.
enum MomentoEvidencia { antes, durante, depois }

/// Estado de envio de um arquivo de evidência, com o selo do PNG aprovado:
/// `stored` = Armazenado; `uploading` = Enviando (barra); `local`/`pending`
/// = Salvo no aparelho; `failed`/`scan_failed`/`rejected` = Falha + Reenviar,
/// e o arquivo continua no aparelho (B-108).
enum EnvioEvidencia { armazenado, enviando, noAparelho, falha }

class ArquivoEvidencia {
  const ArquivoEvidencia({
    required this.titulo,
    required this.detalhe,
    required this.envio,
    this.documento = false,
    this.progresso,
  });

  final String titulo;
  final String detalhe;
  final EnvioEvidencia envio;
  final bool documento;

  /// 0–1, só em [EnvioEvidencia.enviando].
  final double? progresso;
}

/// B-LEG-M10-07 — Registro de evidência (evidencias.png aprovado, maquete
/// 37d335d8): Antes/Durante/Depois, as duas fotos obrigatórias, o status de
/// cada arquivo (Armazenado, Enviando, Salvo no aparelho, Falha + Reenviar)
/// e "Rascunho" + "Coletar assinatura".
class RegistroEvidenciaTela extends StatelessWidget {
  const RegistroEvidenciaTela({
    required this.codigoOs,
    required this.equipamento,
    required this.tipoServico,
    this.momento = MomentoEvidencia.antes,
    this.fotoAntes,
    this.fotoDepois,
    this.arquivos = const [],
    this.semCamera = false,
    this.situacao = CampoSituacao.normal,
    this.onMomento,
    this.onFotoAntes,
    this.onFotoDepois,
    this.onReenviar,
    this.onAbrirConfiguracoes,
    this.onRascunho,
    this.onColetarAssinatura,
    this.onVoltar,
    this.onTentarDeNovo,
    this.onAtualizar,
    super.key,
  });

  final String codigoOs;
  final String equipamento;
  final String tipoServico;
  final MomentoEvidencia momento;

  /// Hora da foto do "antes" (null = ainda não tirada).
  final String? fotoAntes;
  final String? fotoDepois;
  final List<ArquivoEvidencia> arquivos;

  /// O app não tem permissão de câmera.
  final bool semCamera;
  final CampoSituacao situacao;
  final ValueChanged<MomentoEvidencia>? onMomento;
  final VoidCallback? onFotoAntes;
  final VoidCallback? onFotoDepois;
  final ValueChanged<ArquivoEvidencia>? onReenviar;
  final VoidCallback? onAbrirConfiguracoes;
  final VoidCallback? onRascunho;
  final VoidCallback? onColetarAssinatura;
  final VoidCallback? onVoltar;
  final VoidCallback? onTentarDeNovo;
  final VoidCallback? onAtualizar;

  static (String, CampoTom, IconData) _selo(EnvioEvidencia e) => switch (e) {
    EnvioEvidencia.armazenado => (
      'Armazenado',
      CampoTom.sucesso,
      Icons.verified_user_outlined,
    ),
    EnvioEvidencia.enviando => ('Enviando', CampoTom.pendente, Icons.sync),
    EnvioEvidencia.noAparelho => (
      'Salvo no aparelho',
      CampoTom.informacao,
      Icons.schedule,
    ),
    EnvioEvidencia.falha => (
      'Falha na leitura',
      CampoTom.erro,
      Icons.error_outline,
    ),
  };

  Widget _botaoFoto(
    BuildContext context,
    String rotulo,
    String? hora,
    VoidCallback? onTap,
  ) {
    final t = Theme.of(context).textTheme;
    final c = Theme.of(context).colorScheme;
    final ok = campoTom(context, CampoTom.sucesso);
    final feita = hora != null;
    return Expanded(
      child: Semantics(
        button: true,
        label: feita
            ? 'Foto $rotulo tirada às $hora'
            : 'Tirar a foto $rotulo, obrigatória',
        excludeSemantics: true,
        child: InkWell(
          onTap: onTap ?? () {},
          borderRadius: BorderRadius.circular(12),
          child: Container(
            height: 96,
            decoration: BoxDecoration(
              color: feita ? ok.fundo : c.surfaceContainerLow,
              borderRadius: BorderRadius.circular(12),
              border: Border.all(
                color: feita ? ok.frente : c.outline,
                width: feita ? 2 : 1,
              ),
            ),
            child: Column(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                Icon(
                  Icons.photo_camera_outlined,
                  color: feita ? ok.frente : c.onSurfaceVariant,
                ),
                const SizedBox(height: 4),
                Text(
                  feita ? '$rotulo · $hora' : '$rotulo · obrigatório',
                  style: t.labelMedium?.copyWith(
                    color: feita ? ok.frente : c.onSurfaceVariant,
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }

  Widget _arquivo(BuildContext context, ArquivoEvidencia a) {
    final t = Theme.of(context).textTheme;
    final (rotulo, tom, icone) = _selo(a.envio);
    final cor = campoTom(context, tom).frente;
    return CampoCartao(
      padding: EdgeInsets.zero,
      child: Container(
        decoration: BoxDecoration(
          border: Border(left: BorderSide(color: cor, width: 4)),
        ),
        padding: const EdgeInsets.all(12),
        child: Row(
          children: [
            Icon(
              a.documento
                  ? Icons.description_outlined
                  : Icons.photo_camera_outlined,
            ),
            const SizedBox(width: 10),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    a.titulo,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: t.bodyMedium?.copyWith(fontWeight: FontWeight.w700),
                  ),
                  Text(
                    a.detalhe,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: t.bodySmall,
                  ),
                  if (a.envio == EnvioEvidencia.enviando)
                    Padding(
                      padding: const EdgeInsets.only(top: 6),
                      child: LinearProgressIndicator(
                        value: a.progresso,
                        semanticsLabel: 'Envio',
                      ),
                    ),
                ],
              ),
            ),
            const SizedBox(width: 8),
            Column(
              crossAxisAlignment: CrossAxisAlignment.end,
              children: [
                CampoChip(rotulo, tom: tom, icone: icone),
                if (a.envio == EnvioEvidencia.falha)
                  TextButton(
                    style: TextButton.styleFrom(
                      minimumSize: const Size(campoAlvoMinimo, campoAlvoMinimo),
                    ),
                    onPressed: () => onReenviar?.call(a),
                    child: Text(
                      'Reenviar',
                      semanticsLabel: 'Reenviar ${a.titulo}',
                    ),
                  ),
              ],
            ),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final protegidas = arquivos
        .where((a) => a.envio == EnvioEvidencia.armazenado)
        .length;
    final vazio = fotoAntes == null && arquivos.isEmpty;
    return CampoTela(
      situacao: situacao,
      cabecalho: CampoCabecalho(
        titulo: 'Registro de Evidência',
        subtitulo: '$codigoOs · $equipamento',
        selo: situacao.bloqueiaConteudo
            ? null
            : const CampoSelo('Técnico', CampoTom.informacao),
        rotuloVoltar: 'Voltar para a OS',
        onVoltar: onVoltar,
      ),
      rotuloCarregando: 'Carregando as evidências',
      tituloErro: 'Não foi possível carregar as evidências',
      textoErro:
          'Os arquivos guardados no aparelho continuam aqui. Tente de novo.',
      textoSemAcesso: 'Seu perfil não pode registrar evidências nesta OS.',
      onTentarDeNovo: onTentarDeNovo,
      filaNoRodape: false,
      corpo: [
        const CampoFaixa(
          tom: CampoTom.informacao,
          icone: Icons.info_outline,
          texto:
              'Registre a condição do equipamento antes e depois do serviço.',
        ),
        if (semCamera)
          CampoFaixa(
            tom: CampoTom.erro,
            icone: Icons.no_photography_outlined,
            destaque: 'O app não tem acesso à câmera.',
            texto: 'Libere nas configurações do aparelho.',
            acao: 'Abrir',
            onAcao: onAbrirConfiguracoes,
          ),
        CampoTopoSituacao(
          situacao: situacao,
          onAtualizar: onAtualizar,
          textoSemRede:
              'Sem conexão. Pode registrar: os arquivos ficam no aparelho e vão quando a internet voltar.',
          textoDesatualizado:
              'Pode haver evidência nova de outra pessoa nesta OS.',
        ),
        Semantics(
          container: true,
          label: 'Momento do registro',
          child: SizedBox(
            width: double.infinity,
            child: SegmentedButton<MomentoEvidencia>(
              showSelectedIcon: false,
              segments: const [
                ButtonSegment(
                  value: MomentoEvidencia.antes,
                  label: Text('Antes'),
                ),
                ButtonSegment(
                  value: MomentoEvidencia.durante,
                  label: Text('Durante'),
                ),
                ButtonSegment(
                  value: MomentoEvidencia.depois,
                  label: Text('Depois'),
                ),
              ],
              selected: {momento},
              onSelectionChanged: (s) => onMomento?.call(s.first),
            ),
          ),
        ),
        const CampoSecao('Fotos'),
        Row(
          children: [
            _botaoFoto(context, 'Antes', fotoAntes, onFotoAntes),
            const SizedBox(width: 8),
            _botaoFoto(context, 'Depois', fotoDepois, onFotoDepois),
          ],
        ),
        const SizedBox(height: 12),
        if (vazio)
          const CampoVazio(
            icone: Icons.photo_camera_outlined,
            titulo: 'Nenhuma evidência ainda',
            descricao:
                'Tire a foto do "antes" para começar. Os arquivos ficam no aparelho até a central confirmar.',
          )
        else ...[
          CampoSecao(
            'Status das evidências',
            acao: CampoChip(
              '$protegidas de ${arquivos.length} protegidas',
              tom: CampoTom.sucesso,
              icone: Icons.verified_user_outlined,
            ),
          ),
          for (final a in arquivos) _arquivo(context, a),
          CampoCartao(
            child: Column(
              children: [
                CampoInfoLinha(
                  icone: Icons.inventory_2_outlined,
                  rotulo: 'Equipamento/Bem',
                  valor: equipamento,
                ),
                CampoInfoLinha(
                  icone: Icons.build_outlined,
                  rotulo: 'Tipo de serviço',
                  valor: tipoServico,
                ),
              ],
            ),
          ),
        ],
      ],
      rodape: CampoRodape(
        botao: Row(
          children: [
            Expanded(
              child: CampoBotaoPrincipal(
                rotulo: 'Rascunho',
                secundario: true,
                onPressed: onRascunho ?? () {},
              ),
            ),
            const SizedBox(width: 8),
            Expanded(
              flex: 2,
              child: CampoBotaoPrincipal(
                rotulo: 'Coletar assinatura',
                onPressed: onColetarAssinatura ?? () {},
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// B-LEG-M10-07 — Assinatura deitada (assinatura.png aprovado, maquete
/// 37d335d8): quadro grande, "Cliente ausente" (pede o motivo), "Limpar" e
/// "Confirmar assinatura", apagado até haver assinatura.
///
/// A tela não gira o aparelho sozinha: quem abre a rota trava a orientação
/// em paisagem. Pendência de backend: "Cliente ausente" como desfecho da
/// assinatura (motivo no lugar da assinatura).
class AssinaturaPaisagemTela extends StatefulWidget {
  const AssinaturaPaisagemTela({
    this.titulo = 'Assinatura',
    this.situacao = CampoSituacao.normal,
    this.clienteAusente = false,
    this.onClienteAusente,
    this.onConfirmar,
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
  final ValueChanged<String>? onConfirmar;
  final ValueChanged<String>? onRegistrarAusencia;
  final VoidCallback? onFechar;

  @override
  State<AssinaturaPaisagemTela> createState() => _AssinaturaPaisagemTelaState();
}

class _AssinaturaPaisagemTelaState extends State<AssinaturaPaisagemTela> {
  final SignaturePadController _traco = SignaturePadController();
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

  void _alternar() {
    setState(() => _ausente = !_ausente);
    widget.onClienteAusente?.call(_ausente);
  }

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    final c = Theme.of(context).colorScheme;
    final semAcesso = widget.situacao == CampoSituacao.semAcesso;

    final Widget area;
    if (semAcesso) {
      area = Center(
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(Icons.lock_outline, color: c.onSurfaceVariant),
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
              child: SignaturePad(controller: _traco, height: double.infinity),
            ),
            if (_traco.isEmpty)
              IgnorePointer(
                child: Center(
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Icon(Icons.draw_outlined, color: c.onSurfaceVariant),
                      const SizedBox(width: 6),
                      Flexible(
                        child: Text(
                          'Assine no quadro',
                          textAlign: TextAlign.center,
                          style: t.titleMedium?.copyWith(
                            color: c.onSurfaceVariant,
                          ),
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

    return Scaffold(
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
                    onPressed:
                        widget.onFechar ??
                        () => Navigator.of(context).maybePop(),
                    icon: const Icon(Icons.close),
                  ),
                ],
              ),
              const SizedBox(height: 8),
              Expanded(
                child: Container(
                  decoration: BoxDecoration(
                    color: c.surfaceContainerLowest,
                    borderRadius: BorderRadius.circular(12),
                    border: Border.all(color: c.outline),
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
                      onPressed: _ausente
                          ? (_motivo.text.isEmpty ? null : _motivo.clear)
                          : (_traco.isEmpty ? null : _traco.clear),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: CampoBotaoPrincipal(
                        key: const Key('signature-confirm'),
                        rotulo: _ausente
                            ? 'Registrar ausência'
                            : 'Confirmar assinatura',
                        icone: Icons.check,
                        onPressed: !podeConfirmar
                            ? null
                            : (_ausente
                                  ? () => widget.onRegistrarAusencia?.call(
                                      _motivo.text.trim(),
                                    )
                                  : () => widget.onConfirmar?.call(
                                      _traco.encode(),
                                    )),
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
  }
}
