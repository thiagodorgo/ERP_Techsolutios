#!/usr/bin/env node
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const testsDir = path.join(repoRoot, "tests");
const routingDir = path.join(testsDir, "fixtures/ci-routing");
const baseFile = path.join(testsDir, "fixtures/census-contracts/ci-selection-base.json");

function normalizeTestPath(value) {
  const normalized = String(value).replace(/\\/g, "/");
  if (!/^tests\/[A-Za-z0-9_.-]+\.test\.ts$/.test(normalized)) throw new Error(`caminho de suíte inválido: ${value}`);
  return normalized;
}

function loadRouting() {
  const result = new Map();
  if (!existsSync(routingDir)) return result;
  for (const name of readdirSync(routingDir).filter((item) => item.endsWith(".json")).sort()) {
    const entry = JSON.parse(readFileSync(path.join(routingDir, name), "utf8"));
    const suite = normalizeTestPath(entry.suite);
    if (!['backend', 'postgres', 'postgres-serial'].includes(entry.destination)) throw new Error(`${name}: destino desconhecido ${entry.destination}`);
    if (result.has(suite)) throw new Error(`${name}: rota duplicada ${suite}`);
    if (typeof entry.reason !== "string" || entry.reason.trim() === "") throw new Error(`${name}: motivo ausente`);
    result.set(suite, { suite, destination: entry.destination, reason: entry.reason, source: name });
  }
  return result;
}

export function discoverPostgresSuites() {
  const base = JSON.parse(readFileSync(baseFile, "utf8"));
  const routing = loadRouting();
  const physical = new Set(readdirSync(testsDir).filter((name) => name.endsWith(".test.ts")).map((name) => `tests/${name}`));
  const dbSuites = [...physical].filter((name) => name.endsWith("-db.test.ts")).sort();
  const selected = [];
  for (const suite of dbSuites) selected.push(routing.get(suite) ?? { suite, destination: "postgres", reason: "convenção -db", source: "discovery" });
  for (const route of routing.values()) if (!route.suite.endsWith("-db.test.ts")) selected.push(route);
  for (const route of selected) if (!physical.has(route.suite)) throw new Error(`${route.source}: arquivo ausente ${route.suite}`);
  const seen = new Set();
  for (const route of selected) {
    if (seen.has(route.suite)) throw new Error(`suíte selecionada mais de uma vez: ${route.suite}`);
    seen.add(route.suite);
  }
  const byDestination = {
    backend: selected.filter(({ destination }) => destination === "backend").map(({ suite }) => suite).sort(),
    postgres: selected.filter(({ destination }) => destination === "postgres").map(({ suite }) => suite).sort(),
    "postgres-serial": selected.filter(({ destination }) => destination === "postgres-serial").map(({ suite }) => suite).sort(),
  };
  const lost = base.postgres.filter((suite) => !byDestination.postgres.includes(suite));
  const lostSerial = base.postgresSerial.filter((suite) => !byDestination["postgres-serial"].includes(suite));
  if (lost.length || lostSerial.length) throw new Error(`seleção-base perdida: postgres=${JSON.stringify(lost)} serial=${JSON.stringify(lostSerial)}`);
  return { sha: process.env.GITHUB_SHA ?? "local", selected: selected.sort((a, b) => a.suite.localeCompare(b.suite)), byDestination, basePreserved: true };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = discoverPostgresSuites();
  if (process.argv.includes("--json")) console.log(JSON.stringify(result));
  else {
    console.log(`postgres=${result.byDestination.postgres.length} backend=${result.byDestination.backend.length} postgres-serial=${result.byDestination['postgres-serial'].length}`);
    for (const route of result.selected) console.log(`${route.destination}\t${route.suite}\t${route.source}`);
  }
}
