import assert from "node:assert/strict";
import test from "node:test";

import {
  episodesFromEvents,
  parseLegacyCustodyInstant,
  pickLegacyCustodyEpisodeAt,
  type LegacyCustodyEpisode,
  type LegacyCustodyTimelineEvent,
} from "../src/modules/legacy-import/importers/legacy-custody-timeline.js";
import { planLegacyM02Media, type LegacyM02MediaPieceInput } from "../src/modules/legacy-import/importers/m02-media.js";

// B-GRV-VEICULO-CUSTODIA-VIRADA (B-GRV-M02-15) — testes PUROS da linha do tempo da custódia do legado.
// CA-05 (T-05): a vistoria/peça escolhe a passagem pela própria data — entrada inclusiva, saída exclusiva.
// CA-04 (parte pura): o episódio nasce da ordem cronológica dos eventos assinados (ENTRY abre, EXIT fecha).

const P1 = "11111111-1111-4111-8111-000000000001";
const P2 = "11111111-1111-4111-8111-000000000002";

function episode(key: string, processId: string, enteredAt: string, exitedAt: string | null): LegacyCustodyEpisode {
  return { episodeSourceKey: key, processId, enteredAt: new Date(enteredAt), exitedAt: exitedAt === null ? null : new Date(exitedAt) };
}

function event(key: string, processId: string, type: "ENTRY" | "EXIT", at: string): LegacyCustodyTimelineEvent {
  return { episodeSourceKey: key, vehicleSourceKey: "ve-9", processId, legacyEventType: type, occurredAt: new Date(at) };
}

test("B-GRV-M02-15 T-05: inspection picks the custody episode by its own date", () => {
  const episodes = [
    episode("P1", P1, "2018-01-10T00:00:00.000Z", "2018-02-01T00:00:00.000Z"),
    episode("P2", P2, "2019-06-01T00:00:00.000Z", null),
  ];
  const picked = pickLegacyCustodyEpisodeAt(episodes, new Date("2019-06-01T10:00:00.000Z"));
  assert.equal(picked.kind, "one", "a vistoria de 2019 cai só na 2ª passagem");
  assert.equal(picked.kind === "one" ? picked.episode.processId : null, P2);

  assert.deepEqual(pickLegacyCustodyEpisodeAt(episodes, new Date("2018-12-01T12:00:00.000Z")), { kind: "none" }, "fora das duas");

  const overlapping = [...episodes, episode("P3", P1, "2019-05-01T00:00:00.000Z", "2019-07-01T00:00:00.000Z")];
  assert.deepEqual(pickLegacyCustodyEpisodeAt(overlapping, new Date("2019-06-01T10:00:00.000Z")), { kind: "ambiguous" }, "duas cobrindo o instante");
});

test("B-GRV-M02-15 T-05 (bordas): entrada inclusiva, saída exclusiva, lista vazia", () => {
  const episodes = [episode("P1", P1, "2018-01-10T00:00:00.000Z", "2018-02-01T00:00:00.000Z")];
  assert.equal(pickLegacyCustodyEpisodeAt(episodes, new Date("2018-01-10T00:00:00.000Z")).kind, "one", "no instante da entrada pertence");
  assert.equal(pickLegacyCustodyEpisodeAt(episodes, new Date("2018-01-31T23:59:59.999Z")).kind, "one", "1 ms antes da saída pertence");
  assert.equal(pickLegacyCustodyEpisodeAt(episodes, new Date("2018-02-01T00:00:00.000Z")).kind, "none", "no instante da saída já não pertence");
  assert.equal(pickLegacyCustodyEpisodeAt(episodes, new Date("2018-01-09T23:59:59.999Z")).kind, "none", "antes da entrada não pertence");
  assert.equal(pickLegacyCustodyEpisodeAt([], new Date("2018-01-10T00:00:00.000Z")).kind, "none");
});

test("B-GRV-M02-15 T-04 (puro): episódio montado da ordem cronológica — ENTRY abre, EXIT fecha, EXIT sem ENTRY fica fora", () => {
  // Entregues fora de ordem de propósito: a montagem ordena pela cronologia.
  const events = [
    event("V1", P1, "EXIT", "2019-05-10T18:00:00.000Z"),
    event("V1", P1, "ENTRY", "2019-03-02T13:00:00.000Z"),
    event("V2", P2, "ENTRY", "2019-06-01T00:00:00.000Z"),
    event("V9", P2, "EXIT", "2019-01-01T00:00:00.000Z"),
  ];
  const episodes = episodesFromEvents(events);
  assert.deepEqual(
    episodes.map((item) => [item.episodeSourceKey, item.processId, item.enteredAt.toISOString(), item.exitedAt?.toISOString() ?? null]),
    [
      ["V1", P1, "2019-03-02T13:00:00.000Z", "2019-05-10T18:00:00.000Z"],
      ["V2", P2, "2019-06-01T00:00:00.000Z", null],
    ],
  );
  const photo = pickLegacyCustodyEpisodeAt(episodes, new Date("2019-03-02T13:05:00.000Z"));
  assert.equal(photo.kind === "one" ? photo.episode.processId : null, P1, "a foto de V1 fica com o processo de V1");
});

test("B-GRV-M02-15 T-05c: instante do legado — vazio ou inválido = sem data (null), ISO válido = Date", () => {
  assert.equal(parseLegacyCustodyInstant(null), null);
  assert.equal(parseLegacyCustodyInstant(undefined), null);
  assert.equal(parseLegacyCustodyInstant(""), null);
  assert.equal(parseLegacyCustodyInstant("  "), null);
  assert.equal(parseLegacyCustodyInstant("2019-02-30T10:00:00Z"), null, "data impossível");
  assert.equal(parseLegacyCustodyInstant("10/03/2019"), null, "fora do ISO UTC");
  assert.equal(parseLegacyCustodyInstant("2019-03-02T13:05:00.000Z")?.toISOString(), "2019-03-02T13:05:00.000Z");
});

test("B-GRV-M02-15 T-08 (puro): a peça exige o episódio; sem data não derruba o planejador (a retenção é do executor)", async () => {
  const copy = { readPiece: async () => Buffer.from("x") };
  const base: LegacyM02MediaPieceInput = {
    sourceRef: "folder:1:FRONT",
    sourceTable: "veiculos_fotos",
    sourceKey: "1",
    sourceColumn: "vef_nome_foto_adicional1",
    kind: "photo",
    stage: "ENTRY",
    position: "FRONT",
    custody: { kind: "open", processId: P1 },
    eventAt: null,
    episode: { sourceKey: "V1", vehicleSourceKey: "ve-1", enteredAt: null, exitedAt: null },
  };
  const plan = await planLegacyM02Media({ sourceSystem: "legacy", pieces: [base], copy });
  assert.equal(plan.pieces[0]!.eventAt, null, "sem data segue para o executor reter");

  await assert.rejects(
    planLegacyM02Media({ sourceSystem: "legacy", pieces: [{ ...base, episode: { ...base.episode, sourceKey: " " } }], copy }),
    /legacy_m02_media_episode_required/,
  );
  await assert.rejects(
    planLegacyM02Media({ sourceSystem: "legacy", pieces: [{ ...base, episode: { ...base.episode, vehicleSourceKey: "" } }], copy }),
    /legacy_m02_media_episode_required/,
  );
  await assert.rejects(
    planLegacyM02Media({
      sourceSystem: "legacy",
      pieces: [{ ...base, episode: { ...base.episode, enteredAt: "2019-05-10T18:00:00.000Z", exitedAt: "2019-03-02T13:00:00.000Z" } }],
      copy,
    }),
    /legacy_m02_media_episode_instant_invalid/,
    "saída antes da entrada",
  );
  await assert.rejects(
    planLegacyM02Media({ sourceSystem: "legacy", pieces: [{ ...base, episode: { ...base.episode, enteredAt: "ontem" } }], copy }),
    /legacy_m02_media_episode_instant_invalid/,
  );
});
