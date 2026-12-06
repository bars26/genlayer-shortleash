// Spike 1: a MetaMask HybridDeleGator on Base Sepolia, a delegation to an agent EOA with a native-token cap,
// and the agent redeeming it directly through the DelegationManager (no bundler).
import fs from "node:fs";
import { createPublicClient, createWalletClient, http, parseEther, formatEther } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";
import {
  Implementation, toMetaMaskSmartAccount, getSmartAccountsEnvironment, createDelegation, createExecution,
  ExecutionMode, ScopeType,
} from "@metamask/smart-accounts-kit";
import { DelegationManager } from "@metamask/smart-accounts-kit/contracts";

const keys = JSON.parse(fs.readFileSync(`${process.env.HOME}/.config/genlayer-demos/shortleash-keys.json`, "utf8"));
const transport = http("https://sepolia.base.org");
const pub = createPublicClient({ chain: baseSepolia, transport });
const wallet = (k) => createWalletClient({ chain: baseSepolia, transport, account: privateKeyToAccount(k) });
const ops = wallet(keys.ops.key), maint = wallet(keys.maintainer.key), agent = wallet(keys.agent.key);
const env = getSmartAccountsEnvironment(baseSepolia.id);
const wait = (hash) => pub.waitForTransactionReceipt({ hash });

// 1. gas for the three actors
for (const who of ["maintainer", "agent", "relayer"]) {
  const bal = await pub.getBalance({ address: keys[who].address });
  if (bal < parseEther("0.005")) {
    const h = await ops.sendTransaction({ to: keys[who].address, value: parseEther("0.01") });
    await wait(h);
    console.log("funded", who, h);
  }
}

// 2. the maintainer's smart account
const account = await toMetaMaskSmartAccount({
  client: pub, implementation: Implementation.Hybrid,
  deployParams: [keys.maintainer.address, [], [], []], deploySalt: "0x",
  signer: { account: privateKeyToAccount(keys.maintainer.key) },
});
console.log("smart account", account.address);
if (!(await pub.getCode({ address: account.address }))) {
  const { factory, factoryData } = await account.getFactoryArgs();
  const h = await maint.sendTransaction({ to: factory, data: factoryData });
  const r = await wait(h);
  console.log("deployed", h, r.status);
}
if ((await pub.getBalance({ address: account.address })) < parseEther("0.002")) {
  const h = await ops.sendTransaction({ to: account.address, value: parseEther("0.004") });
  await wait(h);
  console.log("funded smart account", h);
}

// 3. delegation: the agent may move at most 0.002 ETH out of the account
const delegation = createDelegation({
  environment: env, from: account.address, to: keys.agent.address,
  scope: { type: ScopeType.NativeTokenTransferAmount, maxAmount: parseEther("0.002") },
});
const signature = await account.signDelegation({ delegation });
const signed = { ...delegation, signature };

// 4. the agent pays 0.0005 ETH to the relayer address (any recipient) through the delegation
const recipient = keys.relayer.address;
const before = await pub.getBalance({ address: recipient });
const data = DelegationManager.encode.redeemDelegations({
  delegations: [[signed]], modes: [ExecutionMode.SingleDefault],
  executions: [[createExecution({ target: recipient, value: parseEther("0.0005"), callData: "0x" })]],
});
const h = await agent.sendTransaction({ to: env.DelegationManager, data });
const r = await wait(h);
const after = await pub.getBalance({ address: recipient });
console.log("redeem", h, r.status, "recipient +", formatEther(after - before));

// 5. over the cap must fail
try {
  const big = DelegationManager.encode.redeemDelegations({
    delegations: [[signed]], modes: [ExecutionMode.SingleDefault],
    executions: [[createExecution({ target: recipient, value: parseEther("0.0018"), callData: "0x" })]],
  });
  await pub.call({ account: keys.agent.address, to: env.DelegationManager, data: big });
  console.log("UNEXPECTED: over-cap call simulated fine");
} catch (e) {
  console.log("over cap refused:", (e.shortMessage || e.message).split("\n")[0]);
}
fs.writeFileSync("spike/spike1.json", JSON.stringify({ account: account.address, redeemTx: h, delegation: signed }, (k, v) => typeof v === "bigint" ? v.toString() : v, 1));
