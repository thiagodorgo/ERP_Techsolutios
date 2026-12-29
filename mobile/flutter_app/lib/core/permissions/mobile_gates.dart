import '../bootstrap/bootstrap_session.dart';

// B-MOBILE-GATE-CHAVE (item 66 do portão) — a régua ÚNICA dos gates de tela e de botão do app.
//
// Cada regra é a cópia da rota do servidor que a tela usa: os módulos (semântica "qualquer um", a mesma do
// `module-gate.middleware.ts`, `.some`), as chaves do catálogo e o modo das chaves ("qualquer uma" ou "todas"). As
// telas e o roteador consultam só esta tabela (`MobileGates.<regra>.permite(sessão)`) e nunca escrevem chave literal.
// O `tests/mobile-gate-chave-catalogo.test.ts` (T4.1) confere cada regra contra os EXPORTS da própria rota, e o T3
// confere o veredito de cada regra contra o veredito medido no servidor, papel a papel. O servidor continua sendo a
// autoridade final (a UI só esconde).
//
// G5 (Diagnóstico) NÃO tem regra: não há rota de servidor a espelhar. Fora do modo de desenvolvimento a área fica
// indisponível para todo perfil (resposta 2.2 do dono, `D-DONO-1311-RECOMENDACOES`).

/// Modo de combinação de uma lista: `any` = qualquer uma; `all` = todas.
enum Modo { any, all }

class MobileGate {
  const MobileGate({
    required this.nome,
    required this.modulos,
    required this.modoModulo,
    required this.chaves,
    required this.modo,
  });

  final String nome;
  final List<String> modulos;
  final Modo modoModulo;
  final List<String> chaves;
  final Modo modo;

  /// `true` só quando a organização tem o módulo da rota e o perfil tem as chaves que ela confere. Sem sessão, nega.
  /// Lista vazia nunca vale "tudo" (J-561, C2B-02): regra sem módulo ou sem chave nega. O desenho não tem marca de
  /// núcleo (todo gate espelha uma rota de módulo), então não há exceção.
  bool permite(BootstrapSession? sessao) {
    if (sessao == null) return false;
    if (modulos.isEmpty || chaves.isEmpty) return false;
    final enabled = sessao.enabledModules.map((m) => m.id).toSet();
    final modules = modulos;
    if (modules.isNotEmpty) {
      final temModulo = modoModulo == Modo.any
          ? modules.any(enabled.contains)
          : modules.every(enabled.contains);
      if (!temModulo) return false;
    }
    final tem = sessao.permissions.contains;
    return modo == Modo.any ? chaves.any(tem) : chaves.every(tem);
  }
}

abstract final class MobileGates {
  // Formato fixo: UMA regra por linha (o T4.1 do servidor lê este formato). O `dart format` não reflui estas linhas.
  // O T4.1 também acha toda regra `MobileGate(` do lib/ pela propriedade, em qualquer forma e em qualquer arquivo
  // (J-561, C2B-01): regra nova fora desta tabela ou em várias linhas fica vermelha.
  // dart format off
  static const checklistsDaOs = MobileGate(nome: 'G1', modulos: ['tenant_checklist'], modoModulo: Modo.any, chaves: ['checklist_runs:read', 'checklist_runs:create'], modo: Modo.any);
  static const responderChecklist = MobileGate(nome: 'G1b', modulos: ['tenant_checklist'], modoModulo: Modo.any, chaves: ['checklist_runs:update'], modo: Modo.all);
  static const vistoriaPatio = MobileGate(nome: 'G6', modulos: ['patios'], modoModulo: Modo.any, chaves: ['impound:read'], modo: Modo.all);
  static const criarVistoriaPatio = MobileGate(nome: 'G7', modulos: ['tenant_checklist'], modoModulo: Modo.any, chaves: ['impound:yard_checklist_create'], modo: Modo.all);
  static const towIntake = MobileGate(nome: 'G8', modulos: ['work_orders'], modoModulo: Modo.any, chaves: ['mobile:tow:access', 'mobile:tow:intake'], modo: Modo.all);
  // B-J5-ITENS-ENTRADA F2: G8 já pertence à pré-entrada do guincho.
  // G9 replica, sem ampliar grants, os dois requirePermission da rota.
  static const itensCobrancaEntrada = MobileGate(nome: 'G9', modulos: ['patios'], modoModulo: Modo.any, chaves: ['charging:entry_items', 'screen:impound_charges'], modo: Modo.all);
  // dart format on
}

// B-PATIO-ETIQUETA-QR F3 (CA-QR-13) — quem consulta o veículo pela etiqueta.
// Cópia da porta `POST /work-orders/field-vehicle/resolve-qr`: módulo de OS,
// PAPEL de campo e as duas chaves. A tabela acima não tem papel, então esta
// regra é uma função à parte. O servidor continua sendo a autoridade final.
bool canReadFieldVehicleQr(BootstrapSession? session) {
  if (session == null) return false;
  final roles = {session.user.tenantRole, ...session.user.tenantRoles};
  return session.enabledModules.any((m) => m.id == 'work_orders') &&
      (roles.contains('technician') || roles.contains('field_technician')) &&
      session.permissions.contains('work_orders:read') &&
      session.permissions.contains('mobile:tow:access');
}

// B-FECHA-VISTORIA-FOTOS — G10: quem envia as fotos da entrada no pátio.
// Cópia da porta do servidor: a rota aceita a tela de fotos OU o registro da
// entrada, e a etapa de entrada ainda exige o registro da entrada OU a vistoria.
// É uma função porque a tabela acima não combina "E" com "OU". O servidor
// continua sendo a autoridade final.
bool canOpenYardEntryPhotos(BootstrapSession? session) {
  if (!MobileGates.vistoriaPatio.permite(session)) return false;
  final has = session!.permissions.contains;
  return has('impound:record_entry_inspection') ||
      (has('screen:patios:processo:fotos') && has('impound:inspect'));
}

// B-FECHA-RECEPCAO-TELA (F4) — quem preenche "Dados da recepção": lê a
// custódia e grava a vistoria (as duas portas do PUT). Concluir exige
// `impound:inspect`, conferido na própria tela.
bool canOpenYardReception(BootstrapSession? session) {
  if (!MobileGates.vistoriaPatio.permite(session)) return false;
  final has = session!.permissions.contains;
  return has('impound:inspect') || has('impound:record_entry_inspection');
}

// B-APP-AUTORIDADE-a (CA-02) — a porta de CAPACIDADE do principal autoridade.
// FONTE: as capacidades do bootstrap móvel (a rota repete a decisão, 403),
// NUNCA os módulos/chaves do catálogo do funcionário. Por isso NÃO é um
// `MobileGate(`: o T4.1 do servidor conta cada `MobileGate(` e precisa
// continuar achando só as 6 regras do empregado. Falta da capacidade =
// entrada oculta (fail-closed), nunca desabilitada.
class AuthorityMobileCapabilityGate {
  const AuthorityMobileCapabilityGate(this.capability);

  final String capability;

  bool permite(Set<String> capabilities) => capabilities.contains(capability);
}

abstract final class AuthorityMobileGates {
  static const pedirRemocao = AuthorityMobileCapabilityGate('request_removal');
  static const meusPedidos = AuthorityMobileCapabilityGate('my_requests');
  static const perfil = AuthorityMobileCapabilityGate('profile');
}
