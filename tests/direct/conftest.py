"""Shared helpers for the direct-mode tests: Base Sepolia (CourtLeash) and GitHub, mocked."""

import json
import re
import sys

CONTRACT_PATH = "contracts/leash_court.py"
NOW = "2026-12-07T12:00:00Z"
RPC = "https://sepolia.base.org"
LEASH = "0xd3b2a9a2acaabd514210459c0377ec0dc348f93b"
MANDATE = "0x" + "d2" * 32
ACCOUNT = "0x13e75e35d9a655430c7c21c53442f2aa162f6221"
USDC = "0x036cbd53842c5426634e7929541ec2318f3dcf7e"
REPO = "octo-org/tidy-docs"
CONTRIB = "0x00000000000000000000000000000000000c0de1"
TX = "0x" + "7a" * 32
TOPIC = "0xe6bed8e97bbeab44ff9dbd91ca290d2cd63e98047ddcc9ba8f0716603dba3521"
TERMS = ("Pay up to 3 USDC for merged pull requests in octo-org/tidy-docs that fix bugs or improve the docs. "
         "Never pay for dependency bumps, formatting-only changes, or the agent's own work.")


def to_hex(addr):
    if hasattr(addr, "as_hex"):
        return addr.as_hex.lower()
    from genlayer.py.types import Address
    return Address(addr).as_hex.lower()


def w(n):
    return format(n, "064x")


def aw(a):
    return "0" * 24 + a[2:].lower()


def mandate_result(owner, account=ACCOUNT, relayer="0x" + "ee" * 20, paid=3):
    return "0x" + aw(owner) + aw(account) + aw(relayer) + w(2) + w(paid) + w(0) + w(1)


def receipt(agent, seq=1, to=CONTRIB, amount=2_000_000, token=USDC, status="0x1", leash=LEASH, mandate=MANDATE,
            delegator=ACCOUNT, logs=None):
    log = {"address": leash, "removed": False, "topics": [TOPIC, mandate, "0x" + w(seq)],
           "data": "0x" + aw(token) + aw(to) + w(amount) + aw(delegator)}
    return {"status": status, "from": agent.lower(), "transactionHash": TX, "logs": [log] if logs is None else logs}


def pr(number=7, merged=True, body=None, repo=REPO, title="Fix broken links in the install guide",
       labels=("documentation",)):
    return {"number": number, "merged": merged, "merged_at": "2026-12-06T10:00:00Z" if merged else None,
            "user": {"login": "ada"}, "title": title, "labels": [{"name": l} for l in labels],
            "body": f"Fixes the dead links.\n\nBounty address: {CONTRIB}" if body is None else body,
            "base": {"repo": {"full_name": repo}}}


def serve(vm, *, rpc=None, rpc_status=200, gh=None, gh_status=200, number=7, answer="IN_MANDATE", repo=REPO):
    """Mock Base Sepolia (one JSON-RPC answer), GitHub's pull request API and the model (replacing earlier mocks)."""
    vm._web_mocks.clear()
    vm._llm_mocks.clear()
    if rpc is not None:
        vm.mock_web("^" + re.escape(RPC) + "$", {"method": "POST", "response": {
            "status": rpc_status, "headers": {}, "body": json.dumps({"jsonrpc": "2.0", "id": 1, "result": rpc}).encode()}})
    if gh is not None or gh_status != 200:
        url = f"https://api.github.com/repos/{repo}/pulls/{number}"
        vm.mock_web("^" + re.escape(url) + "$", {"method": "GET", "response": {
            "status": gh_status, "headers": {}, "body": json.dumps(gh or {"message": "Not Found"}).encode()}})
    vm.mock_llm(r"(?s).*", answer)


def at(vm, ts):
    vm.warp(ts)
    raw = getattr(sys.modules.get("genlayer.gl"), "message_raw", None)
    if isinstance(raw, dict):
        raw["datetime"] = ts


class World:
    """A deployed court with a maintainer (alice), an agent (bob) and someone else (charlie)."""

    def __init__(self, vm, deploy, alice, bob, charlie):
        self.vm, self.owner, self.agent, self.other = vm, alice, bob, charlie
        at(vm, NOW)
        vm.sender = alice
        self.c = deploy(CONTRACT_PATH, LEASH)

    def call(self, who, name, *args):
        self.vm.sender = who
        return getattr(self.c, name)(*args)

    def fails(self, who, name, *args, why):
        self.vm.sender = who
        with self.vm.expect_revert(why):
            getattr(self.c, name)(*args)

    def open(self, owner=None, **kw):
        serve(self.vm, rpc=mandate_result(to_hex(owner or self.owner)))
        args = dict(mandate_id=MANDATE, agent=to_hex(self.agent), token=USDC, max_amount=3_000_000, repo=REPO,
                    terms=TERMS)
        args.update(kw)
        return json.loads(self.call(self.owner, "open_mandate", *args.values()))

    def report(self, seq=1, pr_url=f"https://github.com/{REPO}/pull/7", tx=TX):
        return json.loads(self.call(self.agent, "report", MANDATE, seq, tx, pr_url))

    def rule(self, seq=1, who=None, number=7, **serve_args):
        serve_args.setdefault("rpc", receipt(to_hex(self.agent), seq=seq))
        serve_args.setdefault("gh", pr(number=number))
        serve(self.vm, number=number, **serve_args)
        return json.loads(self.call(who or self.other, "rule", MANDATE, seq))

    def mandate(self):
        return json.loads(self.c.get_mandate(MANDATE))

    def relay(self, seq=1):
        return json.loads(self.c.ruling_for_relay(MANDATE, seq))
