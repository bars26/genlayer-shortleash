// Reads: CourtLeash on Base Sepolia (state + event history) and LeashCourt on GenLayer Studio.

import { createPublicClient, decodeEventLog, http, type Hex } from "viem";
import { baseSepolia } from "viem/chains";
import { createClient } from "genlayer-js";
import { studionet } from "genlayer-js/chains";
import abi from "./courtLeashAbi.json";
import { BASE_RPC, BLOCKSCOUT_API, COURT_LEASH, LEASH_COURT, STUDIO_RPC } from "./config";

export const base = createPublicClient({ chain: baseSepolia, transport: http(BASE_RPC) });
const studio = createClient({ chain: studionet, endpoint: STUDIO_RPC });

export type OnChain = { owner: string; account: string; relayer: string; maxAhead: number; paid: number; reviewed: number; state: "None" | "Active" | "Revoked" };

export async function leashState(id: string): Promise<OnChain> {
  const r = (await base.readContract({ address: COURT_LEASH, abi, functionName: "mandates", args: [id as Hex] })) as any[];
  return { owner: r[0], account: r[1], relayer: r[2], maxAhead: Number(r[3]), paid: Number(r[4]), reviewed: Number(r[5]), state: (["None", "Active", "Revoked"] as const)[Number(r[6])] };
}

export type LeashEvent = { name: string; args: any; tx: string; time: number };

/** CourtLeash's events for one mandate, oldest first (Blockscout's log API: any block range). */
export async function leashEvents(id: string): Promise<LeashEvent[]> {
  const url = `${BLOCKSCOUT_API}?module=logs&action=getLogs&fromBlock=0&toBlock=latest&address=${COURT_LEASH}&topic1=${id}`;
  const res = await fetch(url);
  const body = await res.json();
  const out: LeashEvent[] = [];
  for (const l of body.result ?? []) {
    try {
      const d = decodeEventLog({ abi, data: l.data, topics: l.topics.filter(Boolean) }) as any;
      out.push({ name: d.eventName, args: d.args, tx: l.transactionHash, time: parseInt(l.timeStamp, 16) * 1000 });
    } catch { /* another event shape */ }
  }
  return out.sort((a, b) => a.time - b.time);
}

async function view(functionName: string, args: unknown[]): Promise<any> {
  for (let i = 0; ; i++) {
    try {
      const raw = await studio.readContract({ address: LEASH_COURT, functionName, args: args as any });
      return JSON.parse(String(raw));
    } catch (e) {
      if (i >= 3) throw e;
      await new Promise((r) => setTimeout(r, 2500 * (i + 1)));
    }
  }
}

export const courtMandate = (id: string) => view("get_mandate", [id]);
export const courtCases = (id: string) => view("list_cases", [id, 0n, 25n]);
export const courtMandates = () => view("list_mandates", [0n, 25n]);
