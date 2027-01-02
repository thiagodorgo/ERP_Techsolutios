// F23 — o edital nasce completo na tela e o preparo mostra o que falta, com o caminho para completar ali.
import assert from "node:assert/strict";
import test from "node:test";

import type { AuctionView, EdictInput } from "../src/modules/patios/auction/auction.types";
import { elements, installMiniDom, propsOf, text, type MiniDomNode } from "./helpers/mini-dom";

installMiniDom();

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { EditalModal } = await import("../src/modules/patios/auction/components/EditalModal");
const { AuctionStatePanel, publicationPendencies } = await import("../src/modules/patios/auction/components/AuctionStatePanel");
const { auctionActionErrorMessage } = await import("../src/modules/patios/auction/auction.adapter");

const h = React.createElement;
const act = (React as unknown as { act: (callback: () => Promise<void> | void) => Promise<void> }).act;

async function mount(element: React.ReactElement) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => root.render(element));
  return { container: container as unknown as MiniDomNode, unmount: () => act(async () => root.unmount()) };
}

const inputsOf = (container: MiniDomNode) => elements(container, (el) => el.localName === "input");
const change = (node: MiniDomNode, value: string) =>
  act(async () => {
    (node as unknown as { value: string }).value = value;
    (propsOf(node).onChange as (event: unknown) => void)({ target: node, currentTarget: node });
  });
const submit = (container: MiniDomNode) =>
  act(async () => (propsOf(elements(container, (el) => el.localName === "form")[0]!).onSubmit as (event: unknown) => void)({ preventDefault() {} }));

const modal = (props: Partial<Parameters<typeof EditalModal>[0]> = {}, sent: EdictInput[] = []) =>
  h(EditalModal, { defaultRound: 1, busy: false, error: null, onClose() {}, onSubmit: (input: EdictInput) => sent.push(input), ...props });

test("edital: sem classificação, referência, publicação e prazo de 15 dias nada é enviado", async () => {
  const sent: EdictInput[] = [];
  const screen = await mount(modal({}, sent));
  const [round, reference, published, days] = inputsOf(screen.container);
  assert.equal(propsOf(days!).min, 15, "o prazo parte de 15 dias úteis");
  await change(days!, "14");
  await submit(screen.container);
  const seen = text(screen.container);
  assert.equal(sent.length, 0);
  assert.match(seen, /Informe a classificação do veículo/);
  assert.match(seen, /Informe a referência do edital/);
  assert.match(seen, /Informe a data de publicação do edital/);
  assert.match(seen, /pelo menos 15 dias úteis/);

  assert.equal(propsOf(round!).readOnly, true, "rodada do servidor não pode ser digitada");
  await change(reference!, "Edital 12/2026");
  await change(published!, "2026-12-01");
  await change(days!, "15");
  await change(elements(screen.container, (el) => el.localName === "select")[0]!, "CONSERVED");
  await submit(screen.container);
  assert.deepEqual([sent.length, sent[0]?.publishedAt, sent[0]?.businessDays], [1, "2026-12-01", 15]);
  await screen.unmount();
});

test("edital: rodada que já tem edital não é reenviada, e a recusa do servidor aparece no campo", async () => {
  const screen = await mount(modal({ defaultRound: 3, usedRounds: [1, 2], error: auctionActionErrorMessage("edict_period_too_short", 422), errorReason: "edict_period_too_short" }));
  const [round] = inputsOf(screen.container);
  assert.equal(propsOf(round!).value, "3", "a tela já pede a próxima rodada");
  const days = inputsOf(screen.container)[3]!;
  assert.equal(propsOf(days)["aria-invalid"], true);
  assert.match(text(screen.container), /pelo menos 15 dias úteis/);
  assert.doesNotMatch(text(screen.container), /Não foi possível registrar|edict|business_days/);
  assert.equal(propsOf(round!).readOnly, true);
  await screen.unmount();
  const sent: EdictInput[] = [];
  const stale = await mount(modal({ defaultRound: 2, usedRounds: [1, 2] }, sent));
  await submit(stale.container);
  assert.match(text(stale.container), /2ª rodada já tem edital registrado/);
  assert.deepEqual(sent, []);
  await stale.unmount();
});

const baseEdict = {
  id: "ed-1", processId: "p-1", roundNumber: 1, classification: null, classificationLabel: null, edictReference: "ED-1", edictPlatform: null,
  publishedAt: null, auctioneerRef: null, pncpUrl: null, businessDays: null, canSeeAppraisal: true, appraisalAmount: null, minBidAmount: null,
  status: "DESIGNATED" as const, statusLabel: "Designado", notes: null, createdAt: "", updatedAt: "",
};
const auction = (edicts: AuctionView["edicts"]): AuctionView => ({
  strikeCount: 0, maxAttempts: 2, strikesRemaining: 2, status: "AUCTION_ELIGIBLE", resalePending: false, custodySeq: 1, closeBlockedReason: null, attempts: [], edicts,
});

test("preparo: lista o que falta e não inventa falta de valor sigiloso", () => {
  const view = auction([baseEdict]);
  assert.deepEqual(publicationPendencies(view, "AUCTION_ELIGIBLE", 1).map((item) => [item.key, item.action]), [
    ["classification", "edict"], ["published_at", "edict"], ["business_days", "edict"], ["appraisal", "appraisal"], ["min_bid", "appraisal"],
  ]);
  assert.deepEqual(publicationPendencies(auction([{ ...baseEdict, canSeeAppraisal: false }]), "AUCTION_ELIGIBLE", 1).map((item) => item.key), [
    "classification", "published_at", "business_days",
  ]);
  assert.deepEqual(publicationPendencies(view, "AUCTION_ELIGIBLE", 2).map((item) => item.key), ["edict"]);
  assert.equal(publicationPendencies(view, "AUCTION_PREP", 1)[0]?.action, null, "no preparo o edital não se regrava");
  const complete = { ...baseEdict, classification: "CONSERVED" as const, publishedAt: "2026-12-01", businessDays: 15, appraisalAmount: "100.00", minBidAmount: "50.00" };
  assert.deepEqual(publicationPendencies(auction([complete]), "AUCTION_ELIGIBLE", 1), []);
});

test("preparo: a seção leva ao preenchimento no próprio lugar", async () => {
  const calls: unknown[] = [];
  const screen = await mount(
    h(AuctionStatePanel, {
      view: auction([baseEdict]), status: "AUCTION_ELIGIBLE", statusLabel: "Apto a leilão", canAppraise: true,
      publication: { round: 1, canRegisterEdict: true, busy: false, onRegisterEdict: () => calls.push("edital"), onAppraise: (round: number) => calls.push(round) },
    }),
  );
  const buttons = elements(screen.container, (el) => el.localName === "button");
  const press = (label: string) => act(async () => (propsOf(buttons.find((el) => text(el).trim() === label)!).onClick as () => void)());
  await press("Registrar nova rodada");
  await press("Informar avaliação");
  await press("Informar lance mínimo");
  assert.deepEqual(calls, ["edital", 1, 1]);
  assert.match(text(screen.container), /Falta para publicar/);
  await screen.unmount();
});
