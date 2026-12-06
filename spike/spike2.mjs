// Spike 2: CourtLeash as a caveat on a real MetaMask delegation (USDC cap + court leash) on Base Sepolia.
// Pays twice, hits "awaiting-court", relays a Continue, pays again, relays a Revoke, and is refused.
import fs from "node:fs";
import {
  createPublicClient, createWalletClient, http, parseUnits, encodeAbiParameters, encodeFunctionData, keccak256, toHex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";
import {
  Implementation, toMetaMaskSmartAccount, getSmartAccountsEnvironment, createDelegation, createExecution,
  ExecutionMode, ScopeType,
} from "@metamask/smart-accounts-kit";
import { DelegationManager } from "@metamask/smart-accounts-kit/contracts";

const USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
const erc20 = [
  { type: "function", name: "transfer", stateMutability: "nonpayable", inputs: [{ type: "address" }, { type: "uint256" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ type: "address" }], outputs: [{ type: "uint256" }] },
];
const keys = JSON.parse(fs.readFileSync(`${process.env.HOME}/.config/genlayer-demos/shortleash-keys.json`, "utf8"));
const art = JSON.parse(fs.readFileSync("evm/out/CourtLeash.sol/CourtLeash.json", "utf8"));
const transport = http("https://sepolia.base.org");
const pub = createPublicClient({ chain: baseSepolia, transport });
const wallet = (k) => createWalletClient({ chain: baseSepolia, transport, account: privateKeyToAccount(k) });
const ops = wallet(keys.ops.key), maint = wallet(keys.maintainer.key), agent = wallet(keys.agent.key), relayer = wallet(keys.relayer.key);
const env = getSmartAccountsEnvironment(baseSepolia.id);
const wait = async (hash) => { const r = await pub.waitForTransactionReceipt({ hash }); if (r.status !== "success") throw new Error("reverted " + hash); return r; };

// deploy CourtLeash
const dh = await ops.deployContract({ abi: art.abi, bytecode: art.bytecode.object, args: [env.DelegationManager] });
const leash = (await wait(dh)).contractAddress;
console.log("CourtLeash", leash, dh);

const account = await toMetaMaskSmartAccount({
  client: pub, implementation: Implementation.Hybrid, deployParams: [keys.maintainer.address, [], [], []], deploySalt: "0x",
  signer: { account: privateKeyToAccount(keys.maintainer.key) },
});
// USDC into the maintainer's smart account
await wait(await ops.writeContract({ address: USDC, abi: erc20, functionName: "transfer", args: [account.address, parseUnits("10", 6)] }));

// open the mandate (maxAhead 2)
const salt = keccak256(toHex("spike2-" + Date.now()));
await wait(await maint.writeContract({ address: leash, abi: art.abi, functionName: "openMandate", args: [salt, account.address, keys.relayer.address, 2] }));
const mandateId = await pub.readContract({ address: leash, abi: art.abi, functionName: "mandateIdOf", args: [keys.maintainer.address, salt] });
console.log("mandate", mandateId);

const delegation = createDelegation({
  environment: env, from: account.address, to: keys.agent.address,
  scope: { type: ScopeType.Erc20TransferAmount, tokenAddress: USDC, maxAmount: parseUnits("6", 6) },
  caveats: [{ enforcer: leash, terms: encodeAbiParameters([{ type: "bytes32" }], [mandateId]), args: "0x" }],
});
const signed = { ...delegation, signature: await account.signDelegation({ delegation }) };

const pay = (to, usdc) => DelegationManager.encode.redeemDelegations({
  delegations: [[signed]], modes: [ExecutionMode.SingleDefault],
  executions: [[createExecution({ target: USDC, value: 0n, callData: encodeFunctionData({ abi: erc20, functionName: "transfer", args: [to, parseUnits(usdc, 6)] }) })]],
});
const tryPay = async (label, to, usdc) => {
  try {
    await pub.call({ account: keys.agent.address, to: env.DelegationManager, data: pay(to, usdc) });
  } catch (e) {
    console.log(label, "REFUSED:", (e.shortMessage || e.message).split("\n")[0]);
    return null;
  }
  const h = await agent.sendTransaction({ to: env.DelegationManager, data: pay(to, usdc) });
  await wait(h);
  console.log(label, "paid", usdc, "USDC", h);
  return h;
};
const rule = async (seq, ruling) => {
  const h = await relayer.writeContract({ address: leash, abi: art.abi, functionName: "applyRuling", args: [mandateId, seq, ruling, keccak256(toHex("evidence")), "spike"] });
  await wait(h);
  console.log("ruling", seq, ruling === 1 ? "Continue" : "Revoke", h);
};

const bob = "0x000000000000000000000000000000000000b0b0";
const txs = {};
txs.p1 = await tryPay("payment 1", bob, "1");
txs.p2 = await tryPay("payment 2", bob, "1");
txs.p3 = await tryPay("payment 3 (court is 2 behind)", bob, "1");
await rule(1n, 1);
txs.p3b = await tryPay("payment 3 after Continue", bob, "1");
await rule(2n, 2);
txs.p4 = await tryPay("payment 4 after Revoke", bob, "1");
txs.over = null;
console.log("bob USDC", await pub.readContract({ address: USDC, abi: erc20, functionName: "balanceOf", args: [bob] }));
fs.writeFileSync("spike/spike2.json", JSON.stringify({ leash, mandateId, account: account.address, txs }, null, 1));
