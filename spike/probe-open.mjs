// Probe: open a CourtLeash mandate on Base Sepolia and register it on LeashCourt (Studio validators read Base).
import fs from "node:fs";
import { createPublicClient, createWalletClient, http, keccak256, toHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";
import { createAccount } from "genlayer-js";
import { client, setContract, write, read, fund } from "../scripts/studio.mjs";

const dep = JSON.parse(fs.readFileSync("deployments.json", "utf8"));
const keys = JSON.parse(fs.readFileSync(`${process.env.HOME}/.config/genlayer-demos/shortleash-keys.json`, "utf8"));
const art = JSON.parse(fs.readFileSync("evm/out/CourtLeash.sol/CourtLeash.json", "utf8"));
const transport = http("https://sepolia.base.org");
const pub = createPublicClient({ chain: baseSepolia, transport });
const maint = createWalletClient({ chain: baseSepolia, transport, account: privateKeyToAccount(keys.maintainer.key) });

const salt = keccak256(toHex("probe-" + Date.now()));
const h = await maint.writeContract({ address: dep.courtLeash, abi: art.abi, functionName: "openMandate", args: [salt, "0x13E75E35D9A655430C7C21c53442f2aA162F6221", keys.relayer.address, 2] });
await pub.waitForTransactionReceipt({ hash: h });
const id = await pub.readContract({ address: dep.courtLeash, abi: art.abi, functionName: "mandateIdOf", args: [keys.maintainer.address, salt] });
console.log("mandate on Base", id, h);

setContract(dep.leashCourt);
const gm = client(createAccount(keys.maintainer.key));
await fund(keys.maintainer.address, 5n);
await write(gm, "maintainer", "open_mandate", [id, keys.agent.address, "0x036CbD53842c5426634e7929541eC2318f3dCF7e", 3000000n, "bars26/shortleash-demo", "Pay up to 3 USDC for merged pull requests that fix bugs or improve the docs. Never pay for dependency bumps."]);
console.log(await read(gm, "get_mandate", [id]));
