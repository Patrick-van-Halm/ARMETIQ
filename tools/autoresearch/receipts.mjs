import { randomUUID } from "node:crypto";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";

// One host writer per trial. A durable reservation without a receipt stays held,
// including a crash between the reservation and the actual HTTP send.
export function createJournal(path) {
  writeFileSync(path, "", { flag: "wx", mode: 0o600 });
  let failed = false;
  function append(record) {
    if (failed) throw new Error("Receipt journal unavailable.");
    failed = true;
    appendFileSync(path, `${JSON.stringify(record)}\n`, { flush: true });
    failed = false;
  }
  return (slot, ceilingUsd, outputLimit) => {
    const id = randomUUID();
    append({ type: "reserve", id, slot, ceilingUsd, outputLimit });
    return (usage, status, reason) => {
      if (usage) {
        const { input, output, cacheRead, cacheWrite } = usage;
        append({ type: "receipt", id, status, input, output, cacheRead, cacheWrite, costUsd: usage.cost.total });
      } else append({ type: "uncertain", id, status, reason });
    };
  };
}

export function reconcileJournal(path) {
  const entries = new Map();
  let costUsd = 0;
  let heldCents = 0;
  const invalid = () => { throw new Error("Invalid receipt journal. Preserve the batch reservation."); };
  const data = readFileSync(path, "utf8");
  if (!data.endsWith("\n")) invalid();
  for (const line of data.slice(0, -1).split("\n")) {
    let row;
    try { row = JSON.parse(line); } catch { invalid(); }
    if (typeof row?.id !== "string" || !row.id) invalid();
    if (row.type === "reserve") {
      const cents = Math.round(row.ceilingUsd * 100);
      if (entries.has(row.id) || !Number.isSafeInteger(cents) || cents <= 0 || cents / 100 !== row.ceilingUsd) invalid();
      if (!Number.isSafeInteger(row.slot) || row.slot < 0 || !Number.isSafeInteger(row.outputLimit) || row.outputLimit < 16) invalid();
      entries.set(row.id, { cents, outputLimit: row.outputLimit });
      heldCents += cents;
      continue;
    }
    const held = entries.get(row.id);
    if (!held) invalid();
    entries.set(row.id, 0);
    if (row.type === "uncertain") continue;
    const counts = [row.input, row.output, row.cacheRead, row.cacheWrite];
    if (row.type !== "receipt" || !Number.isFinite(row.costUsd) || row.costUsd <= 0 || row.costUsd > held.cents / 100
      || counts.some(n => !Number.isSafeInteger(n) || n < 0) || !counts.some(Boolean) || row.output > held.outputLimit) invalid();
    heldCents -= held.cents;
    costUsd += row.costUsd;
  }
  return { requests: entries.size, costUsd, heldUsd: heldCents / 100 };
}
