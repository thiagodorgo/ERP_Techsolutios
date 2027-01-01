import 'package:flutter/material.dart';

import '../theme/ps_acabamento.dart';
import '../theme/ps_cores.dart';
import '../theme/ps_medidas.dart';
import '../theme/ps_letra.dart';
import 'mobile_kit.dart';
import 'ps_componentes.dart';

/// B-LEG-M10-07 — peças comuns das telas do app de campo (guincho e
/// prestador) aprovadas pelo dono em 18/12, sobre os PNGs de
/// `screen-refs/mobile`: UM layout, três temas pessoais.
///
/// Regra de cor: nenhuma cor solta. Toda cor sai de [PsCores] (o tema ativo),
/// e os tons de situação passam por [campoTom], o único ponto que traduz
/// "sucesso, atenção, erro, informação, pendente" em cor.

/// Tom de situação de um selo, faixa ou cartão.
enum CampoTom { neutro, sucesso, atencao, erro, informacao, pendente }

/// Situação transversal de uma tela (§7 do contrato): carregando, erro,
/// acesso não permitido, sem conexão, envio guardado no aparelho, falha no
/// envio, dados desatualizados e atualizando agora.
enum CampoSituacao {
  normal,
  atualizando,
  offline,
  fila,
  falha,
  desatualizado,
  carregando,
  erro,
  semAcesso,
}

extension CampoSituacaoX on CampoSituacao {
  /// Estados em que a tela inteira vira esqueleto, erro ou sem acesso.
  bool get bloqueiaConteudo =>
      this == CampoSituacao.carregando ||
      this == CampoSituacao.erro ||
      this == CampoSituacao.semAcesso;

  /// O que o usuário fez está guardado no aparelho (sem conexão ou na fila).
  bool get noAparelho =>
      this == CampoSituacao.offline ||
      this == CampoSituacao.fila ||
      this == CampoSituacao.falha;

  /// Rodapé troca o botão do fluxo por "Ver fila de envio".
  bool get mostraFila =>
      this == CampoSituacao.fila || this == CampoSituacao.falha;
}

/// Par de cores (frente e fundo) de um tom, derivado do tema ativo.
class CampoCores {
  const CampoCores(this.frente, this.fundo);
  final Color frente;
  final Color fundo;
}

PillTone _tomSelo(CampoTom tom) => switch (tom) {
  CampoTom.neutro => PillTone.neutral,
  CampoTom.sucesso => PillTone.done,
  CampoTom.atencao => PillTone.warning,
  CampoTom.erro => PillTone.danger,
  CampoTom.informacao => PillTone.info,
  CampoTom.pendente => PillTone.purple,
};

CampoCores campoTom(BuildContext context, CampoTom tom) {
  final (fundo, frente) = MobilePill.colorsFor(_tomSelo(tom), context.psCores);
  return CampoCores(frente, fundo);
}

/// A letra comum sobre o fundo de um tom: no alto contraste o fundo é cheio, e
/// a letra branca do tema não se lê nele.
Color _letraSobre(BuildContext context, CampoCores cores) =>
    context.psCores.altoContraste ? cores.frente : context.psCores.texto;

/// Cartão no fundo de um tom de situação. O que [builder] monta (texto, ícone,
/// linha e botão sem fundo) já nasce com letra legível sobre ele.
class CampoCartaoTom extends StatelessWidget {
  const CampoCartaoTom({required this.tom, required this.builder, super.key});

  final CampoTom tom;
  final WidgetBuilder builder;

  @override
  Widget build(BuildContext context) {
    final cores = campoTom(context, tom);
    final letra = _letraSobre(context, cores);
    final tema = Theme.of(context);
    final semFundo = ButtonStyle(
      foregroundColor: WidgetStatePropertyAll(letra),
      iconColor: WidgetStatePropertyAll(letra),
    );
    return Card(
      color: cores.fundo,
      child: Theme(
        data: tema.copyWith(
          textTheme: tema.textTheme.apply(
            bodyColor: letra,
            displayColor: letra,
          ),
          iconTheme: tema.iconTheme.copyWith(color: letra),
          outlinedButtonTheme: OutlinedButtonThemeData(
            style: semFundo
                .copyWith(
                  side: WidgetStatePropertyAll(
                    BorderSide(
                      color: letra,
                      width: context.psCores.larguraBorda,
                    ),
                  ),
                )
                .merge(tema.outlinedButtonTheme.style),
          ),
          textButtonTheme: TextButtonThemeData(
            style: semFundo.merge(tema.textButtonTheme.style),
          ),
        ),
        child: IconTheme.merge(
          data: IconThemeData(color: letra),
          child: ListTileTheme.merge(
            textColor: letra,
            iconColor: letra,
            child: DefaultTextStyle.merge(
              style: TextStyle(color: letra),
              child: Builder(builder: builder),
            ),
          ),
        ),
      ),
    );
  }
}

/// Selo de situação no cabeçalho (`pill`) ou chip dentro de um cartão.
class CampoSelo {
  const CampoSelo(this.texto, this.tom);
  final String texto;
  final CampoTom tom;
}

/// Selo de envio do cabeçalho: "Na fila" ou "Falha"; nulo nas outras.
CampoSelo? seloEnvio(CampoSituacao s) {
  if (s == CampoSituacao.fila) {
    return const CampoSelo('Na fila', CampoTom.pendente);
  }
  if (s == CampoSituacao.falha) {
    return const CampoSelo('Falha', CampoTom.erro);
  }
  return null;
}

const double campoAlvoMinimo = PsMedidas.toqueMinimo;

class CampoChip extends StatelessWidget {
  const CampoChip(
    this.texto, {
    this.tom = CampoTom.neutro,
    this.icone,
    super.key,
  });

  final String texto;
  final CampoTom tom;
  final IconData? icone;

  @override
  Widget build(BuildContext context) =>
      MobilePill(label: texto, tone: _tomSelo(tom), icon: icone);
}

/// Cabeçalho das telas do fluxo: voltar, título, subtítulo e selo.
class CampoCabecalho extends StatelessWidget {
  const CampoCabecalho({
    required this.titulo,
    this.subtitulo,
    this.selo,
    this.rotuloVoltar = 'Voltar',
    this.onVoltar,
    this.mostrarVoltar = true,
    this.iconeInicio,
    super.key,
  });

  final String titulo;
  final String? subtitulo;
  final CampoSelo? selo;
  final String rotuloVoltar;
  final VoidCallback? onVoltar;
  final bool mostrarVoltar;

  /// Ícone no lugar do voltar (ex.: o selo da tela de conclusão).
  final Widget? iconeInicio;

  @override
  Widget build(BuildContext context) {
    final c = context.psCores;
    final t = Theme.of(context).textTheme;
    return Material(
      color: c.superficie,
      child: SafeArea(
        bottom: false,
        child: Container(
          constraints: const BoxConstraints(minHeight: 60),
          padding: const EdgeInsets.fromLTRB(4, 6, 12, 6),
          decoration: BoxDecoration(
            border: Border(bottom: BorderSide(color: c.texto, width: 3)),
          ),
          child: Row(
            children: [
              if (iconeInicio != null)
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 8),
                  child: iconeInicio,
                )
              else if (mostrarVoltar)
                IconButton(
                  tooltip: rotuloVoltar,
                  constraints: const BoxConstraints(
                    minWidth: campoAlvoMinimo,
                    minHeight: campoAlvoMinimo,
                  ),
                  onPressed: onVoltar ?? () => Navigator.of(context).maybePop(),
                  icon: const Icon(Icons.arrow_back),
                )
              else
                const SizedBox(width: 12),
              Expanded(
                child: Semantics(
                  header: true,
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Text(
                        titulo,
                        style: t.titleMedium?.copyWith(
                          fontWeight: FontWeight.w700,
                        ),
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                      ),
                      if (subtitulo != null)
                        Text(
                          subtitulo!,
                          style: t.bodySmall?.copyWith(color: c.textoMudo),
                          overflow: TextOverflow.ellipsis,
                        ),
                    ],
                  ),
                ),
              ),
              // Com letra grande o selo não pode tomar o lugar do título.
              if (selo != null)
                ConstrainedBox(
                  constraints: BoxConstraints(
                    maxWidth: MediaQuery.sizeOf(context).width / 3,
                  ),
                  child: CampoChip(selo!.texto, tom: selo!.tom),
                ),
            ],
          ),
        ),
      ),
    );
  }
}

/// Etapas da OS ("passo a passo"), no formato do checklist de coleta.
class CampoPassos extends StatelessWidget {
  const CampoPassos({required this.nomes, required this.atual, super.key});

  final List<String> nomes;
  final int atual;

  static const guincho = [
    'Início',
    'Rota coleta',
    'Coleta',
    'Rota entrega',
    'Entrega',
    'Conclusão',
  ];
  static const prestador = ['Início', 'Rota', 'Atendimento', 'Conclusão'];

  @override
  Widget build(BuildContext context) {
    final c = context.psCores;
    final t = Theme.of(context).textTheme;
    final escala = MediaQuery.textScalerOf(context);
    final grande = escala.scale(PsLetra.legenda) > PsLetra.rotulo;
    final colunas = grande ? (nomes.length + 1) ~/ 2 : nomes.length;
    final diametro = escala.scale(PsLetra.legenda) + 12;
    return Semantics(
      label: 'Etapas da OS',
      child: Container(
        color: c.superficie,
        padding: const EdgeInsets.fromLTRB(8, 10, 8, 10),
        child: LayoutBuilder(
          builder: (context, constraints) => Wrap(
            runSpacing: 8,
            children: [
              for (var i = 0; i < nomes.length; i++)
                SizedBox(
                  width: constraints.maxWidth / colunas,
                  child: Semantics(
                    label:
                        '${nomes[i]}, ${i < atual ? 'feita' : (i == atual ? 'atual' : 'a fazer')}',
                    excludeSemantics: true,
                    child: Column(
                      children: [
                        // k01: a etapa que avança muda de cor com
                        // animação (zero no alto contraste e com "reduzir
                        // movimento").
                        AnimatedContainer(
                          duration: context.movimento(PsMedidas.movimentoTroca),
                          curve: PsMedidas.curva,
                          width: diametro,
                          height: diametro,
                          alignment: Alignment.center,
                          decoration: BoxDecoration(
                            shape: BoxShape.circle,
                            color: i <= atual ? c.texto : c.superficie,
                            border: Border.all(
                              color: i <= atual ? c.texto : c.textoMudo,
                              width: 1.5,
                            ),
                          ),
                          child: i < atual
                              ? Icon(Icons.check, size: 14, color: c.superficie)
                              : Text(
                                  '${i + 1}',
                                  style: t.labelSmall?.copyWith(
                                    color: i == atual
                                        ? c.superficie
                                        : c.textoMudo,
                                    fontWeight: FontWeight.w700,
                                  ),
                                ),
                        ),
                        const SizedBox(height: 4),
                        // Quebra só entre palavras; nunca no meio de uma.
                        FittedBox(
                          fit: BoxFit.scaleDown,
                          child: Text(
                            nomes[i].replaceAll(' ', '\n'),
                            textAlign: TextAlign.center,
                            softWrap: false,
                            style: t.labelSmall?.copyWith(
                              color: i == atual ? c.texto : c.textoMudo,
                              fontWeight: i == atual
                                  ? FontWeight.w700
                                  : FontWeight.w400,
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
            ],
          ),
        ),
      ),
    );
  }
}

/// Faixa de topo "Sem conexão · N envios na fila".
class CampoFaixaSemConexao extends StatelessWidget {
  const CampoFaixaSemConexao({this.naFila = 0, super.key});

  final int naFila;

  @override
  Widget build(BuildContext context) {
    final c = context.psCores;
    return Semantics(
      liveRegion: true,
      child: Container(
        width: double.infinity,
        color: c.cabecalho,
        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
        child: SafeArea(
          bottom: false,
          child: Row(
            children: [
              Icon(Icons.cloud_off_outlined, size: 18, color: c.sobreCabecalho),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  'Sem conexão${naFila > 0 ? ' · $naFila envios na fila' : ''}',
                  style: TextStyle(color: c.sobreCabecalho),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// Faixa colorida dentro do corpo (aviso, erro, desatualizado).
class CampoFaixa extends StatelessWidget {
  const CampoFaixa({
    required this.tom,
    required this.icone,
    required this.texto,
    this.destaque,
    this.acao,
    this.onAcao,
    this.alerta = false,
    super.key,
  });

  final CampoTom tom;
  final IconData icone;
  final String texto;
  final String? destaque;
  final String? acao;
  final VoidCallback? onAcao;
  final bool alerta;

  @override
  Widget build(BuildContext context) {
    final cores = campoTom(context, tom);
    return Semantics(
      liveRegion: true,
      container: true,
      child: Container(
        margin: const EdgeInsets.only(bottom: 12),
        padding: const EdgeInsets.fromLTRB(12, 10, 8, 10),
        decoration: BoxDecoration(
          color: cores.fundo,
          borderRadius: BorderRadius.circular(10),
        ),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Icon(icone, size: 18, color: cores.frente),
            const SizedBox(width: 8),
            Expanded(
              child: Text.rich(
                TextSpan(
                  children: [
                    if (destaque != null)
                      TextSpan(
                        text: '$destaque ',
                        style: const TextStyle(fontWeight: FontWeight.w700),
                      ),
                    TextSpan(text: texto),
                  ],
                ),
                style: TextStyle(color: cores.frente),
              ),
            ),
            if (acao != null)
              TextButton(
                style: TextButton.styleFrom(
                  minimumSize: const Size(campoAlvoMinimo, campoAlvoMinimo),
                  foregroundColor: _letraSobre(context, cores),
                ),
                onPressed: onAcao,
                child: Text(acao!),
              ),
          ],
        ),
      ),
    );
  }
}

/// "Atualizado há N min · atualiza sozinho a cada 15 min".
class CampoLinhaAtualizacao extends StatelessWidget {
  const CampoLinhaAtualizacao({
    this.minutos = 0,
    this.atualizando = false,
    super.key,
  });

  final int minutos;
  final bool atualizando;

  @override
  Widget build(BuildContext context) {
    final c = context.psCores;
    final estilo = Theme.of(
      context,
    ).textTheme.bodySmall?.copyWith(color: c.textoMudo);
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Semantics(
        liveRegion: atualizando,
        child: Row(
          children: [
            if (atualizando)
              const SizedBox(
                width: 14,
                height: 14,
                child: CircularProgressIndicator(strokeWidth: 2),
              )
            else
              Icon(Icons.schedule, size: 16, color: c.textoMudo),
            const SizedBox(width: 6),
            Expanded(
              child: Text(
                atualizando
                    ? 'Atualizando…'
                    : 'Atualizado há $minutos min · atualiza sozinho a cada 15 min',
                style: estilo,
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// Topo do corpo conforme a situação: faixa sem rede, faixa de dados velhos,
/// "Atualizando…" ou a linha de atualização.
class CampoTopoSituacao extends StatelessWidget {
  const CampoTopoSituacao({
    required this.situacao,
    this.textoSemRede =
        'Sem conexão. Você pode seguir: o que fizer fica guardado no aparelho, com as fotos, e vai quando a internet voltar.',
    this.textoDesatualizado = 'A OS pode ter mudado na central.',
    this.minutos = 2,
    this.minutosDesatualizado = 42,
    this.onAtualizar,
    this.mostrarHorario = true,
    super.key,
  });

  final CampoSituacao situacao;
  final String textoSemRede;
  final String textoDesatualizado;
  final int minutos;
  final int minutosDesatualizado;
  final VoidCallback? onAtualizar;
  final bool mostrarHorario;

  @override
  Widget build(BuildContext context) {
    switch (situacao) {
      case CampoSituacao.offline:
        return CampoFaixa(
          tom: CampoTom.atencao,
          icone: Icons.cloud_off_outlined,
          texto: textoSemRede,
        );
      case CampoSituacao.desatualizado:
        return CampoFaixa(
          tom: CampoTom.atencao,
          icone: Icons.warning_amber_outlined,
          destaque: mostrarHorario
              ? 'Atualizado há $minutosDesatualizado min.'
              : null,
          texto: textoDesatualizado,
          acao: 'Atualizar',
          onAcao: onAtualizar,
        );
      case CampoSituacao.atualizando:
        return const CampoLinhaAtualizacao(atualizando: true);
      default:
        return mostrarHorario
            ? CampoLinhaAtualizacao(minutos: minutos)
            : const SizedBox.shrink();
    }
  }
}

class CampoCartao extends StatelessWidget {
  const CampoCartao({
    required this.child,
    this.padding = const EdgeInsets.all(14),
    this.margin = const EdgeInsets.only(bottom: 12),
    this.bordaEsquerda,
    super.key,
  });

  final Widget child;
  final EdgeInsetsGeometry padding;
  final EdgeInsetsGeometry margin;
  final Color? bordaEsquerda;

  @override
  Widget build(BuildContext context) {
    final c = context.psCores;
    return Container(
      margin: margin,
      width: double.infinity,
      decoration: BoxDecoration(
        color: c.superficie,
        borderRadius: BorderRadius.circular(PsMedidas.cantoCartao),
        border: Border.all(color: c.textoMudo),
        boxShadow: c.sombraNivel1,
      ),
      clipBehavior: Clip.antiAlias,
      child: Container(
        padding: padding,
        decoration: bordaEsquerda == null
            ? null
            : BoxDecoration(
                border: Border(
                  left: BorderSide(color: bordaEsquerda!, width: 4),
                ),
              ),
        child: child,
      ),
    );
  }
}

/// Cartão de situação: ícone num quadrado do tom, título e explicação.
class CampoCartaoSituacao extends StatelessWidget {
  const CampoCartaoSituacao({
    required this.tom,
    required this.icone,
    required this.titulo,
    this.texto,
    super.key,
  });

  final CampoTom tom;
  final IconData icone;
  final String titulo;
  final String? texto;

  @override
  Widget build(BuildContext context) {
    final cores = campoTom(context, tom);
    final t = Theme.of(context).textTheme;
    return Semantics(
      liveRegion: true,
      child: CampoCartao(
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Container(
              width: 40,
              height: 40,
              decoration: BoxDecoration(
                color: cores.fundo,
                borderRadius: BorderRadius.circular(10),
              ),
              child: Icon(icone, size: 22, color: cores.frente),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    titulo,
                    style: t.bodyLarge?.copyWith(fontWeight: FontWeight.w700),
                  ),
                  if (texto != null) ...[
                    const SizedBox(height: 2),
                    Text(texto!, style: t.bodyMedium),
                  ],
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// Cartão de envio: "guardado no aparelho" (fila) ou "a central não aceitou"
/// (falha). Nada aparece nas outras situações.
class CampoCartaoEnvio extends StatelessWidget {
  const CampoCartaoEnvio({
    required this.situacao,
    required this.oQue,
    this.textoFila =
        'As fotos ficam no aparelho até a central confirmar que recebeu; nada se perde.',
    this.textoFalha =
        'Nada foi perdido: o envio e as fotos seguem na fila, no aparelho.',
    super.key,
  });

  final CampoSituacao situacao;
  final String oQue;
  final String textoFila;
  final String textoFalha;

  @override
  Widget build(BuildContext context) {
    if (situacao == CampoSituacao.fila) {
      return CampoCartaoSituacao(
        tom: CampoTom.pendente,
        icone: Icons.pending_actions_outlined,
        titulo: '$oQue guardado no aparelho',
        texto: textoFila,
      );
    }
    if (situacao == CampoSituacao.falha) {
      return CampoCartaoSituacao(
        tom: CampoTom.erro,
        icone: Icons.error_outline,
        titulo: 'A central não aceitou o envio',
        texto: textoFalha,
      );
    }
    return const SizedBox.shrink();
  }
}

class CampoSecao extends StatelessWidget {
  const CampoSecao(this.texto, {this.acao, super.key});

  final String texto;
  final Widget? acao;

  @override
  Widget build(BuildContext context) {
    final c = context.psCores;
    return Padding(
      padding: const EdgeInsets.fromLTRB(2, 8, 2, 8),
      child: Row(
        children: [
          Expanded(
            child: Semantics(
              header: true,
              child: Text(
                texto.toUpperCase(),
                style: Theme.of(context).textTheme.labelMedium?.copyWith(
                  color: c.textoMudo,
                  fontWeight: FontWeight.w700,
                  letterSpacing: 0.6,
                ),
              ),
            ),
          ),
          ?acao,
        ],
      ),
    );
  }
}

class CampoVazio extends StatelessWidget {
  const CampoVazio({
    required this.icone,
    required this.titulo,
    this.descricao,
    this.botao,
    super.key,
  });

  final IconData icone;
  final String titulo;
  final String? descricao;
  final Widget? botao;

  @override
  Widget build(BuildContext context) => PsEmptyState(
    icon: icone,
    title: titulo,
    message: descricao,
    action: botao,
  );
}

class CampoEsqueleto extends StatelessWidget {
  const CampoEsqueleto({
    this.cartoes = 4,
    this.rotulo = 'Carregando',
    super.key,
  });

  final int cartoes;
  final String rotulo;

  @override
  Widget build(BuildContext context) =>
      PsSkeleton(rows: cartoes, label: rotulo);
}

/// Botão "Tentar de novo" dos estados de erro.
class CampoBotaoTentar extends StatelessWidget {
  const CampoBotaoTentar({
    this.onPressed,
    this.rotulo = 'Tentar de novo',
    super.key,
  });

  final VoidCallback? onPressed;
  final String rotulo;

  @override
  Widget build(BuildContext context) => OutlinedButton.icon(
    style: OutlinedButton.styleFrom(
      minimumSize: const Size(campoAlvoMinimo, 48),
    ),
    onPressed: onPressed,
    icon: const Icon(Icons.sync),
    label: Text(rotulo),
  );
}

/// Botão principal do rodapé (largura inteira, 52 dp).
class CampoBotaoPrincipal extends StatelessWidget {
  const CampoBotaoPrincipal({
    required this.rotulo,
    this.icone,
    this.onPressed,
    this.secundario = false,
    this.perigo = false,
    this.expandir = true,
    super.key,
  });

  final String rotulo;
  final IconData? icone;

  /// Nulo = desabilitado.
  final VoidCallback? onPressed;
  final bool secundario;
  final bool perigo;
  final bool expandir;

  @override
  Widget build(BuildContext context) {
    if (!secundario && !perigo) {
      return PsPrimaryButton.material(
        label: rotulo,
        icon: icone,
        onPressed: onPressed,
        expand: expandir,
      );
    }
    final c = context.psCores;
    final tamanho = Size(expandir ? double.infinity : campoAlvoMinimo, 52);
    final filho = icone == null
        ? Text(rotulo, textAlign: TextAlign.center)
        : Row(
            mainAxisSize: MainAxisSize.min,
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              Icon(icone, size: 20),
              const SizedBox(width: 8),
              Flexible(child: Text(rotulo, textAlign: TextAlign.center)),
            ],
          );
    return OutlinedButton(
      style: OutlinedButton.styleFrom(
        minimumSize: tamanho,
        foregroundColor: perigo ? c.erro : null,
        side: perigo ? BorderSide(color: c.erro) : null,
      ),
      onPressed: onPressed,
      child: filho,
    );
  }
}

/// Rodapé fixo: nota opcional, linha extra opcional e o botão principal.
class CampoRodape extends StatelessWidget {
  const CampoRodape({this.nota, this.extra, this.botao, super.key});

  final String? nota;
  final Widget? extra;
  final Widget? botao;

  @override
  Widget build(BuildContext context) {
    final c = context.psCores;
    return Material(
      color: c.superficie,
      child: SafeArea(
        top: false,
        child: Container(
          padding: const EdgeInsets.fromLTRB(16, 10, 16, 12),
          decoration: BoxDecoration(
            border: Border(top: BorderSide(color: c.textoMudo)),
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              if (nota != null)
                Padding(
                  padding: const EdgeInsets.only(bottom: 8),
                  child: Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Icon(Icons.info_outline, size: 16, color: c.textoMudo),
                      const SizedBox(width: 6),
                      Expanded(
                        child: Text(
                          nota!,
                          style: Theme.of(
                            context,
                          ).textTheme.bodySmall?.copyWith(color: c.textoMudo),
                        ),
                      ),
                    ],
                  ),
                ),
              if (extra != null)
                Padding(
                  padding: const EdgeInsets.only(bottom: 8),
                  child: extra,
                ),
              ?botao,
            ],
          ),
        ),
      ),
    );
  }
}

/// Rodapé "Ver fila de envio" das situações fila e falha.
class CampoRodapeFila extends StatelessWidget {
  const CampoRodapeFila({this.onVerFila, super.key});

  final VoidCallback? onVerFila;

  @override
  Widget build(BuildContext context) => CampoRodape(
    botao: CampoBotaoPrincipal(
      rotulo: 'Ver fila de envio',
      icone: Icons.pending_actions_outlined,
      onPressed: onVerFila ?? () {},
    ),
  );
}

/// Linha "rótulo: valor" com ícone (endereço, janela, serviço...).
class CampoInfoLinha extends StatelessWidget {
  const CampoInfoLinha({
    required this.icone,
    required this.valor,
    this.rotulo,
    this.tom,
    this.trailing,
    super.key,
  });

  final IconData icone;
  final String? rotulo;
  final String valor;
  final CampoTom? tom;
  final Widget? trailing;

  @override
  Widget build(BuildContext context) {
    final c = context.psCores;
    final t = Theme.of(context).textTheme;
    final cores = tom == null ? null : campoTom(context, tom!);
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 6),
      child: Row(
        children: [
          Container(
            width: 36,
            height: 36,
            decoration: BoxDecoration(
              color: cores?.fundo ?? c.superficie2,
              borderRadius: BorderRadius.circular(10),
            ),
            child: Icon(icone, size: 20, color: cores?.frente ?? c.textoMudo),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                if (rotulo != null)
                  Text(
                    rotulo!,
                    style: t.labelSmall?.copyWith(color: c.textoMudo),
                  ),
                Text(
                  valor,
                  style: t.bodyLarge?.copyWith(fontWeight: FontWeight.w600),
                ),
              ],
            ),
          ),
          ?trailing,
        ],
      ),
    );
  }
}

/// Veículo do cartão da OS: placa, tipo, modelo e cor, sem foto.
class CampoVeiculo {
  const CampoVeiculo({
    required this.placa,
    required this.tipo,
    required this.modelo,
    required this.cor,
  });

  /// Nulo: o aparelho não tem o dado, e o campo some (nada é inventado).
  final String? placa;
  final String? tipo;
  final String? modelo;
  final String? cor;

  bool get vazio =>
      placa == null && tipo == null && modelo == null && cor == null;
}

class CampoGradeVeiculo extends StatelessWidget {
  const CampoGradeVeiculo(this.veiculo, {super.key});

  final CampoVeiculo veiculo;

  @override
  Widget build(BuildContext context) {
    final c = context.psCores;
    final t = Theme.of(context).textTheme;
    Widget campo(String rotulo, String valor, {bool placa = false}) => Expanded(
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 6),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(rotulo, style: t.labelSmall?.copyWith(color: c.textoMudo)),
            Text(
              valor,
              style: t.bodyLarge?.copyWith(
                fontWeight: FontWeight.w700,
                fontFamily: placa ? 'monospace' : null,
              ),
            ),
          ],
        ),
      ),
    );
    final campos = [
      if (veiculo.placa != null) campo('Placa', veiculo.placa!, placa: true),
      if (veiculo.tipo != null) campo('Tipo', veiculo.tipo!),
      if (veiculo.modelo != null) campo('Modelo', veiculo.modelo!),
      if (veiculo.cor != null) campo('Cor', veiculo.cor!),
    ];
    return Column(
      children: [
        for (var i = 0; i < campos.length; i += 2)
          Row(
            children: [
              campos[i],
              if (i + 1 < campos.length)
                campos[i + 1]
              else
                const Expanded(child: SizedBox.shrink()),
            ],
          ),
      ],
    );
  }
}

/// Situação de uma foto na grade.
enum CampoFotoSituacao { adicionar, noAparelho, enviada }

class CampoFoto extends StatelessWidget {
  const CampoFoto({
    required this.rotulo,
    required this.situacao,
    this.onTap,
    this.destaqueErro = false,
    super.key,
  });

  final String rotulo;
  final CampoFotoSituacao situacao;
  final VoidCallback? onTap;
  final bool destaqueErro;

  @override
  Widget build(BuildContext context) {
    final c = context.psCores;
    final t = Theme.of(context).textTheme;
    final add = situacao == CampoFotoSituacao.adicionar;
    final semantica = switch (situacao) {
      CampoFotoSituacao.adicionar => rotulo,
      CampoFotoSituacao.noAparelho =>
        '$rotulo, guardada no aparelho, aguardando envio',
      CampoFotoSituacao.enviada => '$rotulo, enviada',
    };
    return Semantics(
      button: true,
      label: semantica,
      excludeSemantics: true,
      child: InkWell(
        onTap: onTap ?? () {},
        borderRadius: BorderRadius.circular(10),
        child: Container(
          // Cresce com a letra, para a etiqueta não sair cortada.
          constraints: const BoxConstraints(
            minWidth: 104,
            maxWidth: 156,
            minHeight: 104,
          ),
          decoration: BoxDecoration(
            color: add ? c.superficie : c.superficie2,
            borderRadius: BorderRadius.circular(10),
            border: Border.all(
              color: destaqueErro ? c.erro : c.textoMudo,
              width: add ? 1.5 : 1,
            ),
          ),
          padding: const EdgeInsets.all(4),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              Icon(
                add ? Icons.photo_camera_outlined : Icons.image_outlined,
                size: 24,
                color: c.textoMudo,
              ),
              Text(
                rotulo,
                textAlign: TextAlign.center,
                maxLines: 2,
                style: t.labelSmall,
              ),
              if (!add)
                CampoChip(
                  situacao == CampoFotoSituacao.enviada
                      ? 'Enviada'
                      : 'No aparelho',
                  tom: situacao == CampoFotoSituacao.enviada
                      ? CampoTom.sucesso
                      : CampoTom.pendente,
                ),
            ],
          ),
        ),
      ),
    );
  }
}

/// Seletor de quantidade (− N +), alvos de 44 dp.
class CampoQuantidade extends StatelessWidget {
  const CampoQuantidade({
    required this.texto,
    required this.nomeItem,
    this.onMenos,
    this.onMais,
    super.key,
  });

  final String texto;
  final String nomeItem;
  final VoidCallback? onMenos;
  final VoidCallback? onMais;

  @override
  Widget build(BuildContext context) {
    final c = context.psCores;
    return Container(
      decoration: BoxDecoration(
        border: Border.all(color: c.textoMudo),
        borderRadius: BorderRadius.circular(10),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          IconButton(
            tooltip: 'Diminuir $nomeItem',
            constraints: const BoxConstraints(
              minWidth: campoAlvoMinimo,
              minHeight: campoAlvoMinimo,
            ),
            onPressed: onMenos ?? () {},
            icon: const Icon(Icons.remove),
          ),
          Semantics(
            liveRegion: true,
            child: Text(
              texto,
              style: Theme.of(
                context,
              ).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w700),
            ),
          ),
          IconButton(
            tooltip: 'Aumentar $nomeItem',
            constraints: const BoxConstraints(
              minWidth: campoAlvoMinimo,
              minHeight: campoAlvoMinimo,
            ),
            onPressed: onMais ?? () {},
            icon: const Icon(Icons.add),
          ),
        ],
      ),
    );
  }
}

/// Folha de baixo (bottom sheet) das telas: pega, título, texto e conteúdo.
class CampoFolha extends StatelessWidget {
  const CampoFolha({
    required this.titulo,
    required this.children,
    this.texto,
    super.key,
  });

  final String titulo;
  final String? texto;
  final List<Widget> children;

  @override
  Widget build(BuildContext context) {
    final c = context.psCores;
    final t = Theme.of(context).textTheme;
    return SafeArea(
      child: Padding(
        padding: EdgeInsets.fromLTRB(
          16,
          8,
          16,
          16 + MediaQuery.of(context).viewInsets.bottom,
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Center(
              child: Container(
                width: 40,
                height: 4,
                margin: const EdgeInsets.only(bottom: 12),
                decoration: BoxDecoration(
                  color: c.textoMudo,
                  borderRadius: BorderRadius.circular(2),
                ),
              ),
            ),
            Semantics(
              header: true,
              child: Text(
                titulo,
                style: t.titleLarge?.copyWith(fontWeight: FontWeight.w700),
              ),
            ),
            if (texto != null) ...[
              const SizedBox(height: 4),
              Text(texto!, style: t.bodyMedium?.copyWith(color: c.textoMudo)),
            ],
            const SizedBox(height: 16),
            ...children,
          ],
        ),
      ),
    );
  }
}

/// Esqueleto comum das telas: trata carregando, erro e sem acesso, a faixa
/// de sem conexão e o rodapé de fila; a tela só monta o conteúdo.
class CampoTela extends StatelessWidget {
  const CampoTela({
    required this.situacao,
    required this.cabecalho,
    required this.corpo,
    this.passos,
    this.rodape,
    this.naFila = 1,
    this.rotuloCarregando = 'Carregando a OS',
    this.textoErro =
        'Confira a internet e tente de novo. O que você já fez nesta OS continua guardado no aparelho.',
    this.tituloErro = 'Não foi possível carregar',
    this.textoSemAcesso =
        'Esta OS não está com você ou seu perfil não pode abrir esta tela. Fale com a central.',
    this.rotuloVoltarSemAcesso = 'Voltar para as OS',
    this.onTentarDeNovo,
    this.onVoltarSemAcesso,
    this.onVerFila,
    this.filaNoRodape = true,
    super.key,
  });

  final CampoSituacao situacao;
  final Widget cabecalho;
  final Widget? passos;
  final List<Widget> corpo;
  final Widget? rodape;
  final int naFila;
  final String rotuloCarregando;
  final String textoErro;
  final String tituloErro;
  final String textoSemAcesso;
  final String rotuloVoltarSemAcesso;
  final VoidCallback? onTentarDeNovo;
  final VoidCallback? onVoltarSemAcesso;
  final VoidCallback? onVerFila;

  /// Em fila/falha, o rodapé vira "Ver fila de envio".
  final bool filaNoRodape;

  @override
  Widget build(BuildContext context) {
    final c = context.psCores;
    List<Widget> conteudo;
    Widget? rodapeFinal = rodape;
    switch (situacao) {
      case CampoSituacao.carregando:
        conteudo = [CampoEsqueleto(rotulo: rotuloCarregando)];
        rodapeFinal = null;
      case CampoSituacao.erro:
        conteudo = [
          CampoVazio(
            icone: Icons.error_outline,
            titulo: tituloErro,
            descricao: textoErro,
            botao: CampoBotaoTentar(onPressed: onTentarDeNovo ?? () {}),
          ),
        ];
        rodapeFinal = null;
      case CampoSituacao.semAcesso:
        conteudo = [
          CampoVazio(
            icone: Icons.lock_outline,
            titulo: 'Acesso não permitido',
            descricao: textoSemAcesso,
          ),
        ];
        rodapeFinal = CampoRodape(
          botao: CampoBotaoPrincipal(
            rotulo: rotuloVoltarSemAcesso,
            secundario: true,
            onPressed:
                onVoltarSemAcesso ?? () => Navigator.of(context).maybePop(),
          ),
        );
      default:
        conteudo = corpo;
        if (filaNoRodape && situacao.mostraFila) {
          rodapeFinal = CampoRodapeFila(onVerFila: onVerFila);
        }
    }
    final mostraPassos =
        passos != null &&
        situacao != CampoSituacao.erro &&
        situacao != CampoSituacao.semAcesso;
    return Scaffold(
      backgroundColor: c.superficie,
      body: Column(
        children: [
          if (situacao == CampoSituacao.offline)
            CampoFaixaSemConexao(naFila: naFila),
          cabecalho,
          if (mostraPassos) passos!,
          Expanded(
            // k01: quando a carga termina, o conteúdo sobe de leve até o
            // lugar em vez de aparecer de uma vez.
            child: PsEntrada(
              gatilho: situacao == CampoSituacao.carregando,
              child: ListView(
                padding: const EdgeInsets.fromLTRB(16, 16, 16, 24),
                children: conteudo,
              ),
            ),
          ),
        ],
      ),
      bottomNavigationBar: rodapeFinal,
    );
  }
}
