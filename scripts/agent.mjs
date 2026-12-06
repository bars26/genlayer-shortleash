// The agent's side of ShortLeash: pay a bounty through the maintainer's delegation, then report it to the court.
//
//   AGENT_KEY=0x… node scripts/agent.mjs pay <delegation.json> <recipient> <usdc> <pull request url>
//   AGENT_KEY=0x… node scripts/agent.mjs status <mandateId>
//   node scripts/agent.mjs rule <mandateId> <seq>          (anyone: ask the court to rule)
//
// `pay` simulates the redemption first. If MetaMask's DelegationManager would refuse it (the cap, or CourtLeash:
// awaiting-court / mandate-revoked) nothing is sent and the reason is printed. After a payment, the agent reports which
// pull request it paid for, with the same key on GenLayer Studio.

import fs from "node:fs";
import { createWalletClient, decodeEventLog, encodeFunctionData, http, parseUnits } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";
import { createExecution, ExecutionMode, getSmartAccountsEnvironment } from "@metamask/smart-accounts-kit";
import { DelegationManager } from "@metamask/smart-accounts-kit/contracts";
import { createAccount, generatePrivateKey } from "genlayer-js";
import { client, setContract, write, read, fund } from "./studio.mjs";
import { base, onChain } from "./relay.mjs";

const USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
const dep = JSON.parse(fs.readFileSync(new URL("../deployments.json", import.meta.url), "utf8"));
const abi = JSON.parse(fs.readFileSync(new URL("../site/src/courtLeashAbi.json", import.meta.url), "utf8"));
const env = getSmartAccountsEnvironment(baseSepolia.id);
const transfer = [{ type: "function", name: "transfer", stateMutability: "nonpayable", inputs: [{ type: "address" }, { type: "uint256" }], outputs: [{ type: "bool" }] }];
setContract(dep.leashCourt);

const [cmd, ...args] = process.argv.slice(2);
const key = process.env.AGENT_KEY;
const big = (k, v) => (typeof v === "bigint" ? v.toString() : v);

if (cmd === "pay") {
  const [file, to, usdc, prUrl] = args;
  if (!key || !file || !to || !usdc || !/^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+$/.test(prUrl ?? "")) {
    console.error("usage: AGENT_KEY=0x… node scripts/agent.mjs pay <delegation.json> <recipient> <usdc> <pull request url>");
    process.exit(1);
  }
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  const delegation = { ...raw, salt: BigInt(raw.salt) };
  const mandateId = "0x" + delegation.caveats.find((c) => c.enforcer.toLowerCase() === dep.courtLeash.toLowerCase()).terms.slice(-64);
  const data = DelegationManager.encode.redeemDelegations({
    delegations: [[delegation]], modes: [ExecutionMode.SingleDefault],
    executions: [[createExecution({ target: USDC, value: 0n, callData: encodeFunctionData({ abi: transfer, functionName: "transfer", args: [to, parseUnits(usdc, 6)] }) })]],
  });
  const account = privateKeyToAccount(key);
  try {
    await base.call({ account: account.address, to: env.DelegationManager, data });
  } catch (e) {
    console.log("refused, nothing sent:", /reason: ([^\n]+)/.exec(e.shortMessage || e.message)?.[1] ?? (e.shortMessage || e.message));
    process.exit(2);
  }
  const wallet = createWalletClient({ chain: baseSepolia, transport: http("https://sepolia.base.org"), account });
  const hash = await wallet.sendTransaction({ to: env.DelegationManager, data });
  const rc = await base.waitForTransactionReceipt({ hash });
  const ev = rc.logs.filter((l) => l.address.toLowerCase() === dep.courtLeash.toLowerCase())
    .map((l) => { try { return decodeEventLog({ abi, data: l.data, topics: l.topics }); } catch { return null; } })
    .find((d) => d?.eventName === "PaymentMade");
  const seq = ev.args.seq;
  console.log(`paid ${usdc} USDC to ${to}: payment ${seq} of mandate ${mandateId} (${hash})`);
  await fund(account.address, 1n);
  const r = await write(client(createAccount(key)), "agent", "report", [mandateId, seq, hash, prUrl]);
  console.log(`reported to LeashCourt (${r.hash}). Anyone can now ask the court to rule: node scripts/agent.mjs rule ${mandateId} ${seq}`);
} else if (cmd === "rule") {
  const [mandateId, seq] = args;
  const k = generatePrivateKey();
  await fund(createAccount(k).address, 1n);
  const r = await write(client(createAccount(k)), "anyone", "rule", [mandateId, BigInt(seq)]);
  console.log(JSON.stringify(r.returned, big, 1));
} else if (cmd === "status") {
  const [mandateId] = args;
  console.log(JSON.stringify({ courtLeash: await onChain(mandateId), court: JSON.parse(await read(client(createAccount()), "get_mandate", [mandateId])) }, big, 1));
} else {
  console.error("commands: pay | rule | status (see the top of this file)");
  process.exit(1);
}
