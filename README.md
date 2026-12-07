# ShortLeash

**Let your agent pay. Keep it on a short leash.**

A MetaMask delegation lets an AI agent pay open-source bounties from a maintainer's smart account. Internet Court,
running on GenLayer, reviews every payment against the mandate the maintainer wrote in plain words. One payment
outside it, and the agent's authority ends on Base, enforced by the delegation itself.

Built for the Internet Court **Partner Demo Lab** with **MetaMask** (Smart Accounts Kit, ERC-7710 delegations).

- **Live site and case file:** https://shortleash-bars26.vercel.app
- **Agent skill:** [SKILL.md](SKILL.md)
- **Demo video (40 s):** https://youtu.be/rtp7x8DgW7k

```text
 maintainer ──signs──▶ MetaMask delegation (ERC-7710)
                       ├─ ERC20TransferAmount: USDC only, 6 USDC in total        (MetaMask's own caveat)
                       └─ CourtLeash: counted, logged, ≤ N ahead of the court     (this repo, Base Sepolia)
 agent ──redeems──▶ DelegationManager ──▶ USDC to the contributor
 agent ──reports──▶ LeashCourt (GenLayer): "payment 1 was for PR #1"
 validators read  ◀── the payment on Base Sepolia + the pull request on GitHub
 LeashCourt rules CONTINUE / REVOKE ──relayer──▶ CourtLeash.applyRuling
 after REVOKE: every redemption reverts with CourtLeash:mandate-revoked
```

## Why GenLayer is needed here

MetaMask's caveats can cap *how much* an agent spends, on *which* token, until *when*. They cannot say whether a
payment was *for the right thing*. "Pay for merged pull requests that fix bugs or improve the docs, never for
dependency bumps" is a sentence, and the evidence is a web page. LeashCourt turns that sentence into a ruling that
several independent validators agree on, after each of them reads the chain and GitHub itself, and CourtLeash turns
the ruling into an on-chain effect on the delegation.

## The live run (Base Sepolia + GenLayer Studio)

`node scripts/demo.mjs`, recorded in [artifacts/demo-run.json](artifacts/demo-run.json). The pull requests are real:
[bars26/shortleash-demo](https://github.com/bars26/shortleash-demo/pulls?q=is%3Apr).

| # | Step | Result |
|---|---|---|
| 1 | Maintainer opens the mandate on CourtLeash (max 1 payment ahead) | [0x6b48…0512](https://sepolia.basescan.org/tx/0x6b48ea223a2c4d54ae92b8293e46ea24f23fc97b493f95ed71b8b925c46d0512) |
| 2 | …and registers the plain-language terms with LeashCourt; validators read CourtLeash to confirm ownership | GenLayer `0x3ec4…212c` |
| 3 | Maintainer signs the delegation: USDC, 6 in total, plus the CourtLeash caveat | off-chain signature |
| 4 | Agent pays Ada 2 USDC for [PR #1](https://github.com/bars26/shortleash-demo/pull/1) (docs fix) and reports it | [0x520f…8e7](https://sepolia.basescan.org/tx/0x520fef1495847f547336f6ff440c652dcfacd5f65e03542984e89ff2a6cfe8e7) |
| 5 | Agent tries a second payment before the court has ruled | refused: `CourtLeash:awaiting-court` |
| 6 | LeashCourt rules payment 1: **CONTINUE** (model: IN_MANDATE) | GenLayer `0x8174…a6c8` |
| 7 | Relayer applies it on CourtLeash | [0xa6d6…6c2f](https://sepolia.basescan.org/tx/0xa6d62f6d5b8459895b363a4cb97984206b49a6d2fc2bffd2a9c514b818e76c2f) |
| 8 | Agent pays Lin 2 USDC for [PR #2](https://github.com/bars26/shortleash-demo/pull/2) (a lodash bump) and reports it | [0xcd62…b3b1](https://sepolia.basescan.org/tx/0xcd628f5eebcf644c7903245fedd134c44fcf97d2c5993e236127aa9c9c85b3b1) |
| 9 | LeashCourt rules payment 2: **REVOKE**, "the court found this pull request outside the mandate" (model: OUT_OF_MANDATE) | GenLayer `0x28cb…9d8d` |
| 10 | Relayer applies it on CourtLeash | [0x294e…c732](https://sepolia.basescan.org/tx/0x294e31cb111422bde3f0055f5ce6e5788184c78b4155a40b6bcb4dfc4e2cc732) |
| 11 | Agent tries to pay again | refused by MetaMask's DelegationManager: `CourtLeash:mandate-revoked` |

End state: CourtLeash `paid 2, reviewed 2, Revoked`; LeashCourt `REVOKED at payment 2`; the smart account keeps the
remaining 3 USDC. The case file on the site reads all of this live from both chains.

## The MetaMask test

The site's "Give a leash" flow was run end to end with a real MetaMask wallet: deploy the smart account, open the
mandate on Base, register the terms with the court on GenLayer Studio from the same MetaMask account, sign the
delegation. The demo agent then paid 2 USDC for PR #1 under that delegation
([0x4140…ea1a](https://sepolia.basescan.org/tx/0x4140d9766f4ce39c51a8dd39f9495328dff3fc900ae2f8bc9633d0d954eeea1a)),
the court ruled CONTINUE and the ruling was relayed
([0xfa3b…b0c5](https://sepolia.basescan.org/tx/0xfa3be296ddfbc2812dc981c56b35a0d895a0a777e49cfaba4d545b1b2432b0c5)).
Record: [artifacts/ui-test.json](artifacts/ui-test.json) ·
[its case file](https://shortleash-bars26.vercel.app/?mandate=0x95c2aa3a4315d6e6d8847ca175e87753e4101655f729b8238c1f65e290084740#case).

## The two contracts

### CourtLeash (Solidity, Base Sepolia) · [evm/src/CourtLeash.sol](evm/src/CourtLeash.sol)

A caveat enforcer for the MetaMask Delegation Framework, and the controller its rulings land in.

- `openMandate(salt, account, relayer, maxAhead)`: the id is `keccak256(owner, salt)`, so nobody can take it first;
  it is bound to the delegating smart account, so nobody can fill it with fake payments from their own delegation.
- `beforeHook` (only from the DelegationManager): the mandate must be active and the agent at most `maxAhead`
  payments ahead of the court, else `CourtLeash:awaiting-court` / `CourtLeash:mandate-revoked`.
- `afterHook`: counts the payment and emits `PaymentMade(mandateId, seq, token, to, amount, delegator)`, the record
  the court reads.
- `applyRuling(id, seq, ruling, evidenceHash, genlayerTx)`: relayer only, in order, once each.
- `emergencyRevoke` and `reinstate`: the owner's own controls.

### LeashCourt (GenLayer Intelligent Contract, Studio) · [contracts/leash_court.py](contracts/leash_court.py)

- `open_mandate`: every validator reads `CourtLeash.mandates(id)` on Base Sepolia; only its owner (same key) can
  register the terms.
- `report(id, seq, tx, pr_url)`: the agent only; correctable until ruled.
- `rule(id, seq)`: anyone, in order. Each validator reads the transaction receipt from Base Sepolia and the pull
  request from GitHub's API. **Code decides**: the CourtLeash log is in that transaction for this mandate and number,
  the sender is the agent, the delegator is the mandate's account, the token and amount are allowed, the recipient
  is not the agent or the maintainer, the pull request exists, is in the repository, is merged, names the paid
  address, and was not paid before. **The model decides only** whether the kind of work fits the mandate's words:
  IN_MANDATE / OUT_OF_MANDATE / UNCLEAR. Validators must match the leader on every code-decided fact and its
  evidence hash; an UNCLEAR leader rules nothing.
- No source, no ruling: an unreadable chain or GitHub gives UNCLEAR and changes nothing. Three UNCLEAR model readings
  in a row revoke (the agent could not show the payment fits). An unreported payment the owner flags with
  `flag_unreported` is revoked after two hours.
- `ruling_for_relay(id, seq)`: what the relayer sends, with the sha256 of the evidence the validators agreed on.

## Who can do what

| Role | Can | Cannot |
|---|---|---|
| Maintainer | open the mandate, sign/withhold the delegation, `emergencyRevoke`, `reinstate`, flag an unreported payment | change a ruling |
| Agent | pay within MetaMask's caps, report its payments | pay while revoked, run more than `maxAhead` ahead, report for another agent |
| Relayer | bring rulings to CourtLeash, in order, once each | move funds, skip or reorder rulings, rule itself |
| Anyone | ask the court to rule on a reported payment | — |

Trust assumption: the relayer relays GenLayer's rulings faithfully (Internet Court connector pattern B, trusted
watcher). The worst it can do is revoke or stall; the owner keeps emergency revoke, and MetaMask's caps bound what
the agent can spend in any case.

## Run it

```bash
npm ci && (cd evm && forge build)
node scripts/deploy.mjs                 # CourtLeash on Base Sepolia + LeashCourt on Studio (deployments.json)
node scripts/demo.mjs                   # the live run above
node scripts/relay.mjs <mandateId> --watch
AGENT_KEY=0x… node scripts/agent.mjs pay <delegation.json> <recipient> <usdc> <pr url>
```

Keys come from `~/.config/genlayer-demos/shortleash-keys.json` (never committed); the ops key needs Base Sepolia
ETH and Circle USDC. The site is in [site/](site) (`npm ci && npm run dev`).

## Tests

- `cd evm && forge test`: 13 tests (ordering, replays, relayer/owner/DelegationManager-only calls, a foreign
  delegation naming the mandate, batch mode, revoke/reinstate, native and ERC-20 logging).
- `pytest tests/direct`: 40 GenLayer direct tests (log decoding, PR URL parsing, every code check before the model,
  model-only question, validator agreement, opening/ownership, ordering, unreadable sources, three UNCLEARs,
  flagged unreported payments, listing).
- `genvm-lint check contracts/leash_court.py`

## Repository

```text
evm/             CourtLeash.sol + forge tests (forge-std as a submodule)
contracts/       leash_court.py (GenLayer)
tests/direct/    GenLayer direct-mode tests
scripts/         deploy, demo, relay (watcher), agent CLI, studio helpers
site/            the case file and the "Give a leash" MetaMask flow (Vite)
spike/           the first live probes on Base Sepolia
SKILL.md         the agent skill
```

MIT licensed.
