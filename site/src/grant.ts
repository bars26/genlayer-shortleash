// "Give your agent a leash": the maintainer's flow with MetaMask.
//   1. connect (Base Sepolia)  2. the MetaMask smart account (deploy it if new)  3. open the mandate on CourtLeash
//   4. register the plain-language terms with LeashCourt on GenLayer Studio (same address)  5. sign the delegation

import { createWalletClient, custom, encodeAbiParameters, keccak256, parseUnits, toHex, type Hex } from "viem";
import { baseSepolia } from "viem/chains";
import { Implementation, ScopeType, createDelegation, getSmartAccountsEnvironment, toMetaMaskSmartAccount } from "@metamask/smart-accounts-kit";
import { createClient } from "genlayer-js";
import { studionet } from "genlayer-js/chains";
import abi from "./courtLeashAbi.json";
import { base } from "./chain";
import { COURT_LEASH, LEASH_COURT, STUDIO_RPC, USDC } from "./config";

declare global { interface Window { ethereum?: any } }

const env = getSmartAccountsEnvironment(baseSepolia.id);
const BASE_HEX = "0x14a34"; // 84532
const STUDIO_HEX = "0xf22f"; // 61999

export type Grant = {
  owner?: Hex;
  account?: any; // MetaMaskSmartAccount
  mandateId?: Hex;
  salt?: Hex;
  delegation?: any;
};

async function onChain(hex: string, add: any) {
  try {
    await window.ethereum.request({ method: "wallet_switchEthereumChain", params: [{ chainId: hex }] });
  } catch (e: any) {
    if (e?.code !== 4902) throw e;
    await window.ethereum.request({ method: "wallet_addEthereumChain", params: [add] });
  }
}
export const toBase = () => onChain(BASE_HEX, {
  chainId: BASE_HEX, chainName: "Base Sepolia", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: ["https://sepolia.base.org"], blockExplorerUrls: ["https://sepolia.basescan.org"] });
export const toStudio = () => onChain(STUDIO_HEX, {
  chainId: STUDIO_HEX, chainName: "GenLayer Studio", nativeCurrency: { name: "GEN", symbol: "GEN", decimals: 18 },
  rpcUrls: [STUDIO_RPC], blockExplorerUrls: ["https://explorer-studio.genlayer.com"] });

const wallet = (owner: Hex) => createWalletClient({ account: owner, chain: baseSepolia, transport: custom(window.ethereum) });

export async function connect(g: Grant): Promise<void> {
  if (!window.ethereum) throw new Error("MetaMask is not installed in this browser.");
  const [owner] = await window.ethereum.request({ method: "eth_requestAccounts" });
  await toBase();
  g.owner = owner;
  g.account = await toMetaMaskSmartAccount({
    client: base as any, implementation: Implementation.Hybrid,
    deployParams: [owner, [], [], []], deploySalt: "0x",
    signer: { walletClient: wallet(owner) as any },
  });
}

export async function isDeployed(g: Grant) {
  return !!(await base.getCode({ address: g.account.address }));
}

export async function deployAccount(g: Grant) {
  await toBase();
  const { factory, factoryData } = await g.account.getFactoryArgs();
  const hash = await wallet(g.owner!).sendTransaction({ to: factory, data: factoryData });
  const r = await base.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error("the deployment reverted");
  return hash;
}

export async function openOnBase(g: Grant, relayer: Hex, maxAhead: number) {
  await toBase();
  g.salt = keccak256(toHex(`shortleash-${g.owner}-${Date.now()}`));
  const hash = await wallet(g.owner!).writeContract({ address: COURT_LEASH, abi, functionName: "openMandate", args: [g.salt, g.account.address, relayer, maxAhead] });
  const r = await base.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error("openMandate reverted");
  g.mandateId = (await base.readContract({ address: COURT_LEASH, abi, functionName: "mandateIdOf", args: [g.owner!, g.salt] })) as Hex;
  return hash;
}

export async function fundStudio(owner: string) {
  // GenLayer Studio's public test faucet: fees for the one write below.
  await fetch(STUDIO_RPC, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "sim_fundAccount", params: [owner, 2e18] }) });
}

export async function openInCourt(g: Grant, agent: string, maxUsdc: string, repo: string, terms: string, onStatus: (s: string) => void) {
  await toStudio();
  await fundStudio(g.owner!);
  const c = createClient({ chain: studionet, account: g.owner as any });
  const est = await c.estimateTransactionFees({ leaderTimeunitsAllocation: 300n, validatorTimeunitsAllocation: 300n });
  onStatus("Approve the GenLayer transaction in MetaMask…");
  const hash = await c.writeContract({ address: LEASH_COURT, functionName: "open_mandate",
    args: [g.mandateId!, agent.toLowerCase(), USDC, parseUnits(maxUsdc, 6), repo.toLowerCase(), terms], value: 0n,
    fees: { distribution: est.distribution, feeValue: est.feeValue } } as any);
  onStatus("Validators are reading CourtLeash on Base Sepolia to confirm you own the mandate…");
  const rc: any = await c.waitForTransactionReceipt({ hash: hash as any, status: "ACCEPTED" as any, retries: 200, interval: 5000 });
  const lr = rc?.consensus_data?.leader_receipt;
  const first = Array.isArray(lr) ? lr[0] : lr;
  if (first?.execution_result !== "SUCCESS") {
    throw new Error("LeashCourt refused: " + (typeof first?.result?.payload === "string" ? first.result.payload : "see the transaction"));
  }
  await toBase();
  return hash as string;
}

export async function signDelegation(g: Grant, agent: Hex, totalUsdc: string) {
  await toBase();
  const delegation = createDelegation({
    environment: env, from: g.account.address, to: agent,
    scope: { type: ScopeType.Erc20TransferAmount, tokenAddress: USDC, maxAmount: parseUnits(totalUsdc, 6) },
    caveats: [{ enforcer: COURT_LEASH, terms: encodeAbiParameters([{ type: "bytes32" }], [g.mandateId!]), args: "0x" }],
  });
  const signature = await g.account.signDelegation({ delegation });
  g.delegation = JSON.parse(JSON.stringify({ ...delegation, signature }, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
  return g.delegation;
}

export async function emergencyRevoke(owner: Hex, mandateId: Hex) {
  await toBase();
  const hash = await wallet(owner).writeContract({ address: COURT_LEASH, abi, functionName: "emergencyRevoke", args: [mandateId] });
  await base.waitForTransactionReceipt({ hash });
  return hash;
}
