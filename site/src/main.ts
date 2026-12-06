import "./style.css";
import { formatUnits, isAddress, type Hex } from "viem";
import { courtCases, courtMandate, courtMandates, leashEvents, leashState, type LeashEvent } from "./chain";
import { BASESCAN, COURT_LEASH, DEMO_MANDATE, LEASH_COURT, STUDIO_EXPLORER } from "./config";
import { connect, deployAccount, emergencyRevoke, isDeployed, openInCourt, openOnBase, signDelegation, type Grant } from "./grant";

const $ = (s: string) => document.querySelector(s) as HTMLElement;
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const short = (s: string, n = 6) => (s && s.length > 2 * n + 2 ? `${s.slice(0, n + 2)}…${s.slice(-n)}` : s);
const baseTx = (h: string) => `<a href="${BASESCAN}/tx/${h}" target="_blank" rel="noopener">${short(h)}</a>`;
const baseAddr = (a: string) => `<a href="${BASESCAN}/address/${a}" target="_blank" rel="noopener">${short(a, 4)}</a>`;
const glTx = (h: string) => `<a href="${STUDIO_EXPLORER}/tx/${h}" target="_blank" rel="noopener">${short(h)}</a>`;
const when = (t: number | string) => new Date(t).toLocaleString("en-GB", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

$("#addrs").innerHTML = `CourtLeash ${baseAddr(COURT_LEASH)} · LeashCourt <a href="${STUDIO_EXPLORER}/address/${LEASH_COURT}" target="_blank" rel="noopener">${short(LEASH_COURT, 4)}</a>`;

// ------------------------------------------------------------------ case file

async function loadPicker() {
  const sel = $("#mandate-pick") as HTMLSelectElement;
  let list: any[] = [];
  try {
    list = (await courtMandates()).mandates;
  } catch { /* Studio busy: the demo mandate still shows */ }
  const ids = [DEMO_MANDATE, ...list.map((m) => m.id).filter((id: string) => id !== DEMO_MANDATE)];
  sel.innerHTML = ids.map((id) => {
    const m = list.find((x) => x.id === id);
    const label = id === DEMO_MANDATE ? "Demo: bars26/shortleash-demo" : `${m?.repo ?? "mandate"} · ${short(id, 4)}`;
    return `<option value="${id}">${esc(label)}${m ? ` (${m.status.toLowerCase()})` : ""}</option>`;
  }).join("");
  const fromHash = new URLSearchParams(location.search).get("mandate");
  if (fromHash && /^0x[0-9a-fA-F]{64}$/.test(fromHash)) {
    if (!ids.includes(fromHash)) sel.insertAdjacentHTML("afterbegin", `<option value="${fromHash}">${short(fromHash, 4)}</option>`);
    sel.value = fromHash;
  }
  sel.onchange = () => renderCase(sel.value);
  renderCase(sel.value);
}

async function renderCase(id: string) {
  const body = $("#case-body");
  body.innerHTML = `<p class="muted">Reading both chains…</p>`;
  const [m, cases, onChain, events] = await Promise.all([
    courtMandate(id).catch(() => null), courtCases(id).catch(() => ({ cases: [] })), leashState(id).catch(() => null), leashEvents(id).catch(() => []),
  ]);
  if (!m && !onChain?.owner) {
    body.innerHTML = `<p class="muted">No such mandate.</p>`;
    return;
  }
  const byName = (n: string) => events.filter((e) => e.name === n);
  const payments = new Map(byName("PaymentMade").map((e) => [Number(e.args.seq), e]));
  const rulings = new Map(byName("RulingApplied").map((e) => [Number(e.args.seq), e]));
  const revoked = byName("MandateRevoked").at(-1);
  const opened = byName("MandateOpened")[0];
  const caseOf = new Map<number, any>((cases.cases ?? []).map((c: any) => [Number(c.seq), c]));
  const n = Math.max(onChain?.paid ?? 0, ...caseOf.keys());
  const state = onChain?.state ?? "None";

  let rows = "";
  for (let s = 1; s <= n; s++) rows += row(s, payments.get(s), caseOf.get(s), rulings.get(s));

  body.innerHTML = `
    <div class="mandate">
      <div class="terms">
        <p class="label">The mandate, in the maintainer's words</p>
        <blockquote>${esc(m?.terms ?? "(not registered with the court yet)")}</blockquote>
        <p class="meta">Repository <a href="https://github.com/${esc(m?.repo)}" target="_blank" rel="noopener">${esc(m?.repo ?? "—")}</a>
          · up to ${m ? formatUnits(BigInt(m.max_amount), 6) : "—"} USDC a payment
          · agent ${m ? baseAddr(m.agent) : "—"} · smart account ${onChain ? baseAddr(onChain.account) : "—"}</p>
      </div>
      <div class="leash ${state.toLowerCase()}">
        <p class="label">On Base Sepolia</p>
        <p class="state">${state === "Revoked" ? "Authority revoked" : state === "Active" ? "Authority active" : "—"}</p>
        <p class="meta">${onChain?.paid ?? 0} paid · ${onChain?.reviewed ?? 0} ruled · max ${onChain?.maxAhead ?? "—"} ahead of the court</p>
        ${opened ? `<p class="meta">opened ${when(opened.time)} ${baseTx(opened.tx)}</p>` : ""}
        ${revoked ? `<p class="meta">revoked by the ${esc(revoked.args.by)} ${baseTx(revoked.tx)}</p>` : ""}
      </div>
    </div>
    <ol class="timeline">${rows || `<li class="muted">No payments yet.</li>`}</ol>
    ${state === "Revoked" ? `<p class="after">Every later payment under this delegation reverts in MetaMask's DelegationManager with <code>CourtLeash:mandate-revoked</code>.</p>` : ""}`;
}

function row(seq: number, pay?: LeashEvent, c?: any, rel?: LeashEvent) {
  const outcome = c?.outcome || "";
  const cls = outcome === "CONTINUE" ? "ok" : outcome === "REVOKE" ? "bad" : "wait";
  const pr = c?.detail?.pr;
  const paid = pay ? `${formatUnits(pay.args.amount, 6)} USDC → ${baseAddr(pay.args.to)} ${baseTx(pay.tx)}` : "—";
  return `<li class="step ${cls}">
    <div class="seq">#${seq}</div>
    <div class="cells">
      <div><p class="label">Payment (MetaMask delegation)</p><p>${paid}</p>${pay ? `<p class="meta">${when(pay.time)}</p>` : ""}</div>
      <div><p class="label">Agent's report</p>${c?.pr_url ? `<p><a href="${esc(c.pr_url)}" target="_blank" rel="noopener">${esc(pr?.title || c.pr_url.replace("https://github.com/", ""))}</a></p>
        ${pr ? `<p class="meta">${pr.merged ? "merged" : "not merged"} · ${esc((pr.labels || []).join(", ") || "no labels")}</p>` : ""}` : `<p class="muted">not reported yet</p>`}</div>
      <div><p class="label">Internet Court on GenLayer</p>${outcome ? `<p class="verdict">${outcome}</p><p class="meta">${esc(c.reason)}</p>
        ${c.answer ? `<p class="meta">model: ${esc(c.answer)}</p>` : ""}<p class="meta mono">evidence ${short(c.evidence_sha256 || "", 5)}</p>` : `<p class="muted">${c?.pr_url ? "awaiting a ruling" : "—"}</p>`}</div>
      <div><p class="label">Relayed to CourtLeash</p>${rel ? `<p>${rel.args.ruling === 1 ? "Continue" : "Revoke"} ${baseTx(rel.tx)}</p>${/^0x[0-9a-f]{64}$/i.test(rel.args.genlayerTx) ? `<p class="meta">GenLayer ${glTx(rel.args.genlayerTx)}</p>` : ""}` : `<p class="muted">${outcome ? "relay pending" : "—"}</p>`}</div>
    </div>
  </li>`;
}

// ------------------------------------------------------------------ give a leash

const g: Grant = {};
const grant = $("#grant-body");

function renderGrant(status = "", error = "") {
  const has = (k: keyof Grant) => !!g[k];
  grant.innerHTML = `
    <ol class="steps">
      <li class="${has("owner") ? "done" : "now"}">
        <h3>Connect MetaMask</h3>
        ${has("owner") ? `<p>${baseAddr(g.owner!)} · smart account ${baseAddr(g.account.address)} <span id="deployed"></span></p>` : `<button id="b-connect">Connect MetaMask</button>`}
      </li>
      <li class="${has("mandateId") ? "done" : has("owner") ? "now" : ""}">
        <h3>Write the mandate</h3>
        <div class="form">
          <label>Agent address<input id="f-agent" placeholder="0x… the agent's own key" /></label>
          <label>Repository<input id="f-repo" placeholder="owner/name" /></label>
          <label>Per payment (USDC)<input id="f-max" value="3" /></label>
          <label>Total cap (USDC)<input id="f-total" value="10" /></label>
          <label>Relayer<input id="f-relayer" value="0xC5DCe57C84D2C9B70f3a017e05Da35Fa6F0f7D56" /></label>
          <label>Payments ahead of the court<input id="f-ahead" value="1" /></label>
          <label class="wide">Mandate, in plain words<textarea id="f-terms" rows="3">Pay bounties of up to 3 USDC each for merged pull requests that fix bugs or improve the documentation. Never pay for dependency bumps, formatting-only changes, or work by the agent itself.</textarea></label>
        </div>
        ${has("mandateId") ? `<p>Mandate <span class="mono">${short(g.mandateId!, 6)}</span> is open on Base and registered with the court.</p>` : has("owner") ? `<button id="b-open">Open it on Base, then register it with the court</button>` : ""}
      </li>
      <li class="${has("delegation") ? "done" : has("mandateId") ? "now" : ""}">
        <h3>Sign the delegation</h3>
        ${has("delegation") ? `<p>Signed. Give this to your agent (it is useless without its key, and capped by MetaMask and the court):</p>
          <textarea class="mono out" rows="6" readonly>${esc(JSON.stringify(g.delegation, null, 1))}</textarea>
          <p class="meta">Put USDC into your smart account ${baseAddr(g.account.address)} for the agent to pay from. <a href="?mandate=${g.mandateId}#case">Open its case file</a> · <button id="b-revoke" class="ghost">Revoke now</button></p>`
          : has("mandateId") ? `<button id="b-sign">Sign with MetaMask</button>` : ""}
      </li>
    </ol>
    ${status ? `<p class="status">${esc(status)}</p>` : ""}${error ? `<p class="error">${esc(error)}</p>` : ""}`;
  const on = (id: string, fn: () => Promise<void>) => {
    const b = document.getElementById(id);
    if (b) b.onclick = () => fn().catch((e) => renderGrant("", e?.shortMessage || e?.message || String(e)));
  };
  if (has("owner")) isDeployed(g).then((d) => { const el = document.getElementById("deployed"); if (el) el.innerHTML = d ? "(deployed)" : `<button id="b-deploy" class="ghost">Deploy it</button>`; on("b-deploy", async () => { renderGrant("Approve the deployment in MetaMask…"); await deployAccount(g); renderGrant("Smart account deployed."); }); });
  on("b-connect", async () => { await connect(g); renderGrant(); });
  on("b-open", async () => {
    const v = (id: string) => (document.getElementById(id) as HTMLInputElement).value.trim();
    const agent = v("f-agent"), repo = v("f-repo"), relayer = v("f-relayer");
    if (!isAddress(agent)) throw new Error("The agent address is not a 0x address.");
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error("The repository must be owner/name.");
    if (!isAddress(relayer)) throw new Error("The relayer is not a 0x address.");
    if (!(await isDeployed(g))) throw new Error("Deploy your smart account first (step 1).");
    renderGrant("Approve openMandate on Base Sepolia in MetaMask…");
    await openOnBase(g, relayer as Hex, Number(v("f-ahead")) || 1);
    renderGrant("Open on Base. Now registering the mandate with the court on GenLayer Studio…");
    await openInCourt(g, agent, v("f-max"), repo, v("f-terms"), (s) => renderGrant(s));
    (g as any).agent = agent;
    (g as any).total = v("f-total");
    renderGrant("Registered with the court.");
  });
  on("b-sign", async () => { renderGrant("Sign the delegation in MetaMask…"); await signDelegation(g, (g as any).agent, (g as any).total); renderGrant(); });
  on("b-revoke", async () => { renderGrant("Approve the revocation in MetaMask…"); await emergencyRevoke(g.owner!, g.mandateId!); renderGrant("Revoked: every later payment under this delegation reverts."); });
}

renderGrant();
loadPicker();
