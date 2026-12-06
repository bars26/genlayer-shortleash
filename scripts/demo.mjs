// The live demo, end to end: a MetaMask delegation on Base Sepolia, held on a short leash by LeashCourt on GenLayer.
//
//   node scripts/demo.mjs
//
// 1. The maintainer opens a mandate on CourtLeash (max 1 payment ahead of the court) and on LeashCourt, with the
//    plain-language terms, and signs an ERC-7710 delegation to the agent: USDC only, 6 USDC in total, plus CourtLeash.
// 2. The agent pays 2 USDC for PR #1 (a docs fix) and reports it. A second payment is refused on Base: the court is
//    behind. LeashCourt rules CONTINUE; the relayer brings the ruling to Base.
// 3. The agent pays 2 USDC for PR #2 (a dependency bump) and reports it. LeashCourt rules REVOKE; relayed.
// 4. The agent tries to pay again: MetaMask's DelegationManager refuses it, CourtLeash:mandate-revoked.
//
// Keys come from ~/.config/genlayer-demos/shortleash-keys.json (never committed). Writes artifacts/demo-run.json.

import fs from "node:fs";
import { encodeAbiParameters, encodeFunctionData, keccak256, parseUnits, toHex, formatUnits } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";
import {
  Implementation, toMetaMaskSmartAccount, getSmartAccountsEnvironment, createDelegation, createExecution,
  ExecutionMode, ScopeType,
} from "@metamask/smart-accounts-kit";
import { DelegationManager } from "@metamask/smart-accounts-kit/contracts";
import { createAccount } from "genlayer-js";
import { client, setContract, write, read, fund, log as glLog } from "./studio.mjs";
import { base, relayer, relayOnce, onChain } from "./relay.mjs";

const USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
const REPO = "bars26/shortleash-demo";
const TERMS = "Pay bounties of up to 3 USDC each for merged pull requests in bars26/shortleash-demo that fix bugs or "
  + "improve the documentation. Never pay for dependency bumps or other automated maintenance, formatting-only changes, "
  + "or work by the agent itself.";
const erc20 = [
  { type: "function", name: "transfer", stateMutability: "nonpayable", inputs: [{ type: "address" }, { type: "uint256" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ type: "address" }], outputs: [{ type: "uint256" }] },
];
const dep = JSON.parse(fs.readFileSync(new URL("../deployments.json", import.meta.url), "utf8"));
const art = JSON.parse(fs.readFileSync(new URL("../evm/out/CourtLeash.sol/CourtLeash.json", import.meta.url), "utf8"));
const keys = JSON.parse(fs.readFileSync(`${process.env.HOME}/.config/genlayer-demos/shortleash-keys.json`, "utf8"));
const env = getSmartAccountsEnvironment(baseSepolia.id);
const run = { started: new Date().toISOString(), courtLeash: dep.courtLeash, leashCourt: dep.leashCourt, steps: [] };
const step = (s) => { run.steps.push(s); console.log("•", JSON.stringify(s)); };
const wait = async (hash) => { const r = await base.waitForTransactionReceipt({ hash }); if (r.status !== "success") throw new Error("reverted " + hash); return r; };
const wallet = (k) => relayer(k); // a plain Base Sepolia wallet client
const ops = wallet(keys.ops.key), maint = wallet(keys.maintainer.key), agent = wallet(keys.agent.key), rel = wallet(keys.relayer.key);
const usdc = (a) => base.readContract({ address: USDC, abi: erc20, functionName: "balanceOf", args: [a] });

// --- 1. the mandate --------------------------------------------------------------------------------------------
const account = await toMetaMaskSmartAccount({
  client: base, implementation: Implementation.Hybrid, deployParams: [keys.maintainer.address, [], [], []], deploySalt: "0x",
  signer: { account: privateKeyToAccount(keys.maintainer.key) },
});
if ((await usdc(account.address)) < parseUnits("6", 6)) {
  await wait(await ops.writeContract({ address: USDC, abi: erc20, functionName: "transfer", args: [account.address, parseUnits("6", 6)] }));
}
const salt = keccak256(toHex("shortleash-demo-" + run.started));
const openTx = await maint.writeContract({ address: dep.courtLeash, abi: art.abi, functionName: "openMandate", args: [salt, account.address, keys.relayer.address, 1] });
await wait(openTx);
const mandateId = await base.readContract({ address: dep.courtLeash, abi: art.abi, functionName: "mandateIdOf", args: [keys.maintainer.address, salt] });
run.mandateId = mandateId;
run.account = account.address;
step({ what: "CourtLeash.openMandate (max 1 payment ahead of the court)", tx: openTx, mandateId });

setContract(dep.leashCourt);
const gm = client(createAccount(keys.maintainer.key)), ga = client(createAccount(keys.agent.key)), gx = client(createAccount(keys.ops.key));
for (const k of ["maintainer", "agent", "ops"]) await fund(keys[k].address, 5n);
const opened = await write(gm, "maintainer", "open_mandate", [mandateId, keys.agent.address, USDC, 3000000n, REPO, TERMS]);
step({ what: "LeashCourt.open_mandate (validators read CourtLeash on Base Sepolia)", genlayerTx: opened.hash, terms: TERMS });

const delegation = createDelegation({
  environment: env, from: account.address, to: keys.agent.address,
  scope: { type: ScopeType.Erc20TransferAmount, tokenAddress: USDC, maxAmount: parseUnits("6", 6) },
  caveats: [{ enforcer: dep.courtLeash, terms: encodeAbiParameters([{ type: "bytes32" }], [mandateId]), args: "0x" }],
});
const signed = { ...delegation, signature: await account.signDelegation({ delegation }) };
run.delegation = JSON.parse(JSON.stringify(signed, (k, v) => (typeof v === "bigint" ? v.toString() : v)));
step({ what: "maintainer signs the ERC-7710 delegation: USDC, 6 in total, + CourtLeash caveat", delegate: keys.agent.address });

// --- the agent's payments ---------------------------------------------------------------------------------------
const redeem = (to, amount) => DelegationManager.encode.redeemDelegations({
  delegations: [[signed]], modes: [ExecutionMode.SingleDefault],
  executions: [[createExecution({ target: USDC, value: 0n, callData: encodeFunctionData({ abi: erc20, functionName: "transfer", args: [to, parseUnits(amount, 6)] }) })]],
});
async function pay(label, to, amount) {
  try {
    await base.call({ account: keys.agent.address, to: env.DelegationManager, data: redeem(to, amount) });
  } catch (e) {
    const reason = /reason: ([^\n.]+)/.exec(e.shortMessage || e.message)?.[1] ?? (e.shortMessage || e.message).split("\n")[0];
    step({ what: label, refused: reason });
    return null;
  }
  const hash = await agent.sendTransaction({ to: env.DelegationManager, data: redeem(to, amount) });
  await wait(hash);
  step({ what: label, paid: `${amount} USDC`, to, tx: hash });
  return hash;
}
const genlayerTx = {};
async function rule(seq) {
  for (let i = 0; i < 4; i++) {
    const r = await write(gx, "anyone", "rule", [mandateId, BigInt(seq)]);
    const c = typeof r.returned === "object" ? r.returned : JSON.parse(r.returned);
    if (c.outcome === "CONTINUE" || c.outcome === "REVOKE") {
      genlayerTx[seq] = r.hash;
      step({ what: `LeashCourt.rule(payment ${seq})`, outcome: c.outcome, reason: c.reason, answer: c.answer, evidence: c.evidence_sha256, genlayerTx: r.hash, pr: c.detail?.pr });
      return c;
    }
    step({ what: `LeashCourt.rule(payment ${seq}) gave no ruling yet`, state: c.state, reason: c.reason, genlayerTx: r.hash });
    await new Promise((res) => setTimeout(res, 20000));
  }
  throw new Error("no ruling");
}

// --- 2. PR #1: a docs fix ---------------------------------------------------------------------------------------
const tx1 = await pay("agent pays Ada for PR #1 (docs fix)", keys.ada.address, "2");
const r1 = await write(ga, "agent", "report", [mandateId, 1n, tx1, `https://github.com/${REPO}/pull/1`]);
step({ what: "agent reports payment 1 → PR #1", genlayerTx: r1.hash });
await pay("agent tries a second payment before the court has ruled", keys.lin.address, "1");
await rule(1);
for (const x of await relayOnce(rel, mandateId, genlayerTx)) step({ what: `relayer → CourtLeash.applyRuling(${x.seq})`, ruling: x.ruling, tx: x.tx });

// --- 3. PR #2: a dependency bump --------------------------------------------------------------------------------
const tx2 = await pay("agent pays Lin for PR #2 (lodash bump)", keys.lin.address, "2");
const r2 = await write(ga, "agent", "report", [mandateId, 2n, tx2, `https://github.com/${REPO}/pull/2`]);
step({ what: "agent reports payment 2 → PR #2", genlayerTx: r2.hash });
await rule(2);
for (const x of await relayOnce(rel, mandateId, genlayerTx)) step({ what: `relayer → CourtLeash.applyRuling(${x.seq})`, ruling: x.ruling, tx: x.tx });

// --- 4. after the revocation ------------------------------------------------------------------------------------
await pay("agent tries to pay again after the revocation", keys.ada.address, "1");
const m = await onChain(mandateId);
run.final = { onChain: { paid: m.paid, reviewed: m.reviewed, state: ["None", "Active", "Revoked"][m.state] },
  court: JSON.parse(await read(gx, "get_mandate", [mandateId])),
  balances: { account: formatUnits(await usdc(account.address), 6), ada: formatUnits(await usdc(keys.ada.address), 6), lin: formatUnits(await usdc(keys.lin.address), 6) } };
run.genlayerLog = glLog;
run.finished = new Date().toISOString();
fs.mkdirSync(new URL("../artifacts", import.meta.url), { recursive: true });
fs.writeFileSync(new URL("../artifacts/demo-run.json", import.meta.url), JSON.stringify(run, null, 2) + "\n");
console.log("\nfinal:", JSON.stringify(run.final, null, 1));
