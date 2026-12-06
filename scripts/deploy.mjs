// Deploys CourtLeash to Base Sepolia (unless deployments.json has one) and LeashCourt to GenLayer Studio.
//
//   node scripts/deploy.mjs [--court-only]
//
// Base Sepolia gas comes from the ops key in ~/.config/genlayer-demos/shortleash-keys.json (never committed).

import fs from "node:fs";
import { createPublicClient, createWalletClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";
import { getSmartAccountsEnvironment } from "@metamask/smart-accounts-kit";
import { createClient, createAccount, generatePrivateKey } from "genlayer-js";
import { studionet } from "genlayer-js/chains";
import { sentHash, RPC as STUDIO } from "./studio.mjs";

const OUT = new URL("../deployments.json", import.meta.url);
const dep = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, "utf8")) : {};
const keys = JSON.parse(fs.readFileSync(`${process.env.HOME}/.config/genlayer-demos/shortleash-keys.json`, "utf8"));

if (!dep.courtLeash) {
  const art = JSON.parse(fs.readFileSync(new URL("../evm/out/CourtLeash.sol/CourtLeash.json", import.meta.url), "utf8"));
  const transport = http("https://sepolia.base.org");
  const pub = createPublicClient({ chain: baseSepolia, transport });
  const ops = createWalletClient({ chain: baseSepolia, transport, account: privateKeyToAccount(keys.ops.key) });
  const dm = getSmartAccountsEnvironment(baseSepolia.id).DelegationManager;
  const hash = await ops.deployContract({ abi: art.abi, bytecode: art.bytecode.object, args: [dm] });
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error("CourtLeash deploy reverted");
  Object.assign(dep, { courtLeash: r.contractAddress, courtLeashTx: hash, delegationManager: dm, chainId: 84532 });
  console.log("CourtLeash", r.contractAddress, hash);
}

const account = createAccount(generatePrivateKey());
const client = createClient({ chain: studionet, endpoint: STUDIO, account });
const code = fs.readFileSync(new URL("../contracts/leash_court.py", import.meta.url), "utf8");
await fetch(STUDIO, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "sim_fundAccount", params: [account.address, 10 * 1e18] }) });
await new Promise((r) => setTimeout(r, 3000));
const est = await client.estimateTransactionFees({ leaderTimeunitsAllocation: 300n, validatorTimeunitsAllocation: 300n });
const hash = await client
  .deployContract({ code, args: [dep.courtLeash], leaderOnly: false, fees: { distribution: est.distribution, feeValue: est.feeValue } })
  .catch((err) => { const sent = sentHash(err); if (!sent) throw err; return sent; });
console.log("LeashCourt deploy tx", hash);
const receipt = await client.waitForTransactionReceipt({ hash, status: "ACCEPTED", retries: 1440, interval: 5000 });
const lr = receipt?.consensus_data?.leader_receipt;
const first = Array.isArray(lr) ? lr[0] : lr;
if (first?.execution_result !== "SUCCESS") {
  console.error("deploy executed with", first?.execution_result, JSON.stringify(first?.result ?? {}).slice(0, 300));
  process.exit(1);
}
dep.leashCourt = receipt.data?.contract_address ?? receipt.to_address ?? receipt.recipient;
dep.leashCourtTx = hash;
fs.writeFileSync(OUT, JSON.stringify(dep, null, 2) + "\n");
console.log("LeashCourt", dep.leashCourt);
