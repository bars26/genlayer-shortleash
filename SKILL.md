---
name: shortleash
description: Pay open-source bounties from a maintainer's MetaMask smart account under an ERC-7710 delegation that Internet Court on GenLayer can revoke. Use when an agent holds a ShortLeash delegation (a MetaMask delegation with the CourtLeash caveat) and must pay a contributor, report the payment to the court, check whether its authority is still active, or when a maintainer wants to give an agent bounded, court-reviewed spending authority.
---

# ShortLeash

ShortLeash puts an AI agent's spending authority on a short leash held by Internet Court:

```text
MetaMask delegation (ERC-7710, USDC cap + CourtLeash caveat)  ->  agent pays on Base Sepolia
  -> CourtLeash logs the payment and keeps the agent at most N payments ahead of the court
  -> the agent reports which pull request it paid for  ->  LeashCourt (GenLayer) rules CONTINUE or REVOKE
  -> the relayer applies the ruling on CourtLeash  ->  after REVOKE every redemption reverts
```

Contracts: CourtLeash `0x2cc1be97295e8baf6a87bcb4c054a7b5edb819a4` (Base Sepolia, chain 84532) and LeashCourt
`0x28c72eccF42352374697009b8a39FE2EF154DA3A` (GenLayer Studio). Scripts live in this repository (`npm ci` first).

## If you are the agent

You hold: your own key (`AGENT_KEY`, the same key on Base Sepolia and GenLayer Studio) and the signed delegation JSON
the maintainer gave you. You never hold the maintainer's key.

1. **Before paying, read the mandate.** `node scripts/agent.mjs status <mandateId>` prints the maintainer's words and
   the state on both chains. Pay only for what the words cover. The court will read the same words.
2. **Pay only for a merged pull request in the mandate's repository whose description names the recipient's 0x
   address.** Pay that address, never your own or the maintainer's, at most the per-payment limit, and never the
   same pull request twice. These are checked by code; any one of them revokes your authority.
3. **Pay and report in one step:**
   `AGENT_KEY=0x… node scripts/agent.mjs pay <delegation.json> <recipient> <usdc> <pull request url>`.
   It simulates first: if MetaMask's DelegationManager would refuse, nothing is sent and the reason is printed.
4. **Wait for the court.** `CourtLeash:awaiting-court` means the court has not ruled on your earlier payments yet.
   Anyone can ask it to: `node scripts/agent.mjs rule <mandateId> <seq>`. Then the relayer brings the ruling to Base.
5. **`CourtLeash:mandate-revoked` is final for you.** Tell the maintainer which ruling revoked it (the reason is in
   the case file); only the maintainer can reinstate.

Never report a different pull request than the one you paid for, and never skip a report: an unreported payment
the owner flags is revoked after two hours.

## If you are the maintainer

Use the site (Give a leash) or `scripts/demo.mjs` as the template:

1. Deploy your MetaMask Hybrid smart account (Smart Accounts Kit) and put USDC in it.
2. `CourtLeash.openMandate(salt, smartAccount, relayer, maxAhead)` from the account's owner key.
3. `LeashCourt.open_mandate(mandateId, agent, USDC, maxPerPayment, "owner/repo", terms)` from the same key on GenLayer
   Studio: validators read CourtLeash to confirm you own it.
4. Sign a delegation to the agent with `ScopeType.Erc20TransferAmount` (USDC, total cap) and the caveat
   `{ enforcer: CourtLeash, terms: abi.encode(mandateId) }`. Give the agent the signed JSON.
5. Run the relayer: `node scripts/relay.mjs <mandateId> --watch` (or trust ours, whose address the site shows).
6. You can always `emergencyRevoke(mandateId)` and, after a revocation, `reinstate(mandateId)`.

## Trust and limits

- The relayer is trusted to relay GenLayer's finalized rulings faithfully (Internet Court connector pattern B). It
  cannot move funds; the worst it can do is revoke or stall, and the owner keeps emergency revoke.
- MetaMask's caps bound the damage: the total cap on the delegation, plus at most `maxAhead` payments before the
  court must catch up.
- A model is asked only whether the pull request's kind of work fits the mandate's words. Everything else is code.
