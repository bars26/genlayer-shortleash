// The relayer: brings LeashCourt's rulings (GenLayer Studio) to CourtLeash (Base Sepolia), in order.
//
//   node scripts/relay.mjs <mandateId>            relay every ruling that is ready, then exit
//   node scripts/relay.mjs <mandateId> --watch    keep relaying every 30 s
//
// Trust: this is the Internet Court connector pattern B (trusted watcher). The relayer key is the only key CourtLeash
// accepts rulings from for the mandate; it cannot move funds, and rulings land in order, once each.

import fs from "node:fs";
import { createPublicClient, createWalletClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";
import { createAccount } from "genlayer-js";
import { client, setContract, read } from "./studio.mjs";

const dep = JSON.parse(fs.readFileSync(new URL("../deployments.json", import.meta.url), "utf8"));
const art = JSON.parse(fs.readFileSync(new URL("../evm/out/CourtLeash.sol/CourtLeash.json", import.meta.url), "utf8"));
const transport = http("https://sepolia.base.org");
export const base = createPublicClient({ chain: baseSepolia, transport });

export function relayer(key) {
  return createWalletClient({ chain: baseSepolia, transport, account: privateKeyToAccount(key) });
}

export async function onChain(mandateId) {
  const [owner, account, relayerAddr, maxAhead, paid, reviewed, state] = await base.readContract({
    address: dep.courtLeash, abi: art.abi, functionName: "mandates", args: [mandateId] });
  return { owner, account, relayer: relayerAddr, maxAhead, paid: Number(paid), reviewed: Number(reviewed), state };
}

/** Relays every ruling LeashCourt has that CourtLeash has not seen yet. Returns the relay transactions. */
export async function relayOnce(wallet, mandateId, genlayerTx = {}) {
  setContract(dep.leashCourt);
  const gl = client(createAccount());
  const done = [];
  for (;;) {
    const m = await onChain(mandateId);
    const seq = m.reviewed + 1;
    if (seq > m.paid) break;
    const r = JSON.parse(await read(gl, "ruling_for_relay", [mandateId, BigInt(seq)]));
    if (!r) break; // not ruled yet
    const hash = await wallet.writeContract({
      address: dep.courtLeash, abi: art.abi, functionName: "applyRuling",
      args: [mandateId, BigInt(seq), r.ruling, r.evidence_sha256, genlayerTx[seq] ?? `LeashCourt ${dep.leashCourt} payment ${seq}`] });
    const rc = await base.waitForTransactionReceipt({ hash });
    if (rc.status !== "success") throw new Error("applyRuling reverted " + hash);
    console.log(`relayed payment ${seq}: ${r.ruling === 1 ? "Continue" : "Revoke"} (${r.reason}) ${hash}`);
    done.push({ seq, ruling: r.ruling === 1 ? "Continue" : "Revoke", reason: r.reason, evidence: r.evidence_sha256, tx: hash });
  }
  return done;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [mandateId, flag] = process.argv.slice(2);
  if (!/^0x[0-9a-fA-F]{64}$/.test(mandateId ?? "")) {
    console.error("usage: node scripts/relay.mjs <mandateId> [--watch]");
    process.exit(1);
  }
  const key = process.env.RELAYER_KEY
    ?? JSON.parse(fs.readFileSync(`${process.env.HOME}/.config/genlayer-demos/shortleash-keys.json`, "utf8")).relayer.key;
  const w = relayer(key);
  do {
    await relayOnce(w, mandateId);
    if (flag === "--watch") await new Promise((r) => setTimeout(r, 30000));
  } while (flag === "--watch");
}
