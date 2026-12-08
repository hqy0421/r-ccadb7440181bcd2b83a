import { plainEdition, readManuscript } from "../editor/manuscript.js";
import { analyseCapture } from "../attribution/report.js";
import { readPolicy } from "./policy.js";
import { evaluateBudget, explainReason } from "./gate.js";

function revisionTrail(run, document) {
  let revision = run.firstRevision;
  for (const op of run.operations) {
    if (op.before !== revision || op.after !== revision + 1) {
      throw new Error("The recording has a broken revision trail");
    }
    revision = op.after;
  }
  if (revision !== document.revision || revision !== run.lastRevision) {
    throw new Error("The recording does not end at this manuscript");
  }
}

export async function digestText(text) {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), octet => octet.toString(16).padStart(2, "0")).join("");
}

export async function issueEdition(current, sealed, input) {
  const document = readManuscript(current);
  const policy = readPolicy(input);
  const report = sealed ? analyseCapture(sealed) : null;
  const decision = evaluateBudget(report, policy, document);
  if (decision.status !== "pass") {
    throw new Error(decision.reasons.map(explainReason).join("\n"));
  }
  revisionTrail(sealed, document);
  const body = plainEdition(document);
  const [contentDigest, evidenceDigest, policyDigest] = await Promise.all([
    digestText(JSON.stringify(document)),
    digestText(JSON.stringify(sealed)),
    digestText(JSON.stringify(policy))
  ]);
  return {
    format: "inputspan/edition-v1",
    id: crypto.randomUUID(),
    issuedAt: new Date().toISOString(),
    document,
    body,
    measurement: {
      runId: report.id,
      startedAt: sealed.origin + sealed.start,
      lasted: sealed.end - sealed.start,
      totals: report.totals,
      owners: report.owners
    },
    approval: {
      policy,
      decision,
      contentDigest,
      evidenceDigest,
      policyDigest
    }
  };
}

export function editionFilename(edition) {
  const date = edition.issuedAt.slice(0, 10);
  return [
    edition.document.id,
    "r" + edition.document.revision,
    date,
    edition.id.slice(0, 8)
  ].join("-") + ".json";
}
