import '../../../shared/ui/campo_kit.dart';

/// B-LEG-M10-07 — o que as telas do guincho mostram de uma OS. A tela não
/// busca dado: quem a abre monta este objeto a partir da OS do aparelho
/// (`GET /api/v1/work-orders/:id`, já guardada no banco local).
class CampoOs {
  const CampoOs({
    required this.codigo,
    required this.servico,
    required this.cliente,
    required this.veiculo,
    required this.endereco,
    required this.janela,
    this.solicitante = 'Solicitante do atendimento',
    this.prioridade,
    this.distancia,
    this.sla,
    this.contatoNome,
    this.contatoPapel,
    this.contatoTelefone,
  });

  final String codigo;
  final String servico;
  final String cliente;
  final String solicitante;
  final CampoVeiculo veiculo;
  final String endereco;

  /// Janela de atendimento já formatada ("13/06 · 10:00–12:00"). Hoje sai de
  /// `scheduledAt` e `slaDueAt` (o backend não tem início e fim da janela).
  final String janela;

  /// "Prioridade Alta"; nulo esconde o selo.
  final String? prioridade;

  /// "1,2 km · 4 min". O backend não calcula rota: nulo mostra só
  /// "Abrir no GPS", que abre o app de navegação do aparelho.
  final String? distancia;

  /// "Janela até 12:00 · 1h48 restante"; nulo esconde a faixa de SLA.
  final String? sla;

  final String? contatoNome;
  final String? contatoPapel;
  final String? contatoTelefone;
}
