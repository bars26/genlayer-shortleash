"""Direct-mode tests for LeashCourt."""

import hashlib
import json
import re

import pytest

from tests.direct.conftest import (ACCOUNT, CONTRACT_PATH, CONTRIB, LEASH, MANDATE, NOW, REPO, TERMS, TX, USDC, World,
                                   at, mandate_result, pr, receipt, serve, to_hex)

LATER = "2026-12-07T14:01:00Z"  # past the two-hour flag period


@pytest.fixture
def w(direct_vm, direct_deploy, direct_alice, direct_bob, direct_charlie):
    return World(direct_vm, direct_deploy, direct_alice, direct_bob, direct_charlie)


@pytest.fixture(scope="module")
def pure():
    """The contract's plain functions, run without GenVM."""
    source = open(CONTRACT_PATH).read()
    ns = dict(re=re, json=json, hashlib=hashlib)
    exec(source[source.index("RPC = "):source.index("def _later")], ns)
    exec(source[source.index("def word"):source.index("def rpc(")], ns)
    exec(source[source.index("def judge"):source.index("def read_case")], ns)
    exec(source[source.index("# Fields code decides"):source.index("def _case_reading")], ns)
    return ns


AGENT = "0x" + "a9" * 20
OWNER = "0x" + "a1" * 20
M = {"id": MANDATE, "owner": OWNER, "account": ACCOUNT, "agent": AGENT, "token": USDC, "max_amount": 3_000_000,
     "repo": REPO, "terms": TERMS}


def pay(**kw):
    p = {"ok": True, "token": USDC, "to": CONTRIB, "amount": 2_000_000, "delegator": ACCOUNT, "from": AGENT}
    p.update(kw)
    return p


# --- plain functions ---------------------------------------------------------------------------------------------


def test_payment_log_is_found_by_mandate_and_seq(pure):
    r = receipt(AGENT, seq=3)
    p = pure["find_payment"](r, LEASH, MANDATE, 3)
    assert p == {"token": USDC, "to": CONTRIB, "amount": 2_000_000, "delegator": ACCOUNT}
    assert pure["find_payment"](r, LEASH, MANDATE, 2) == {}  # another payment number
    assert pure["find_payment"](r, "0x" + "11" * 20, MANDATE, 3) == {}  # a look-alike log from another contract
    assert pure["find_payment"](r, LEASH, "0x" + "00" * 32, 3) == {}


def test_mandate_record_decodes(pure):
    d = pure["decode_mandate"](mandate_result(OWNER, paid=5))
    assert d["owner"] == OWNER and d["account"] == ACCOUNT and d["paid"] == 5 and d["max_ahead"] == 2


def test_pr_urls(pure):
    assert pure["parse_pr_url"]("https://github.com/Octo-Org/tidy-docs/pull/12") == ("octo-org/tidy-docs", 12)
    for bad in ("https://github.com/a/b/issues/1", "http://github.com/a/b/pull/1", "https://github.com/a/pull/1",
                "https://evil.com/a/b/pull/1", "https://github.com/a/b/pull/1?x=1"):
        assert pure["parse_pr_url"](bad) is None


def test_model_answers(pure):
    assert pure["answer_of"]("IN_MANDATE") == "IN_MANDATE"
    assert pure["answer_of"]("Answer: out_of_mandate.") == "OUT_OF_MANDATE"
    assert pure["answer_of"]("maybe") == "UNCLEAR"


@pytest.mark.parametrize("p,pr_,reason", [
    (pay(ok=False), pr(), "did not succeed"),
    (pay(token=""), pr(), "not this payment"),
    (pay(**{"from": "0x" + "bb" * 20}), pr(), "not sent by the mandate's agent"),
    (pay(delegator="0x" + "cc" * 20), pr(), "mandate's account"),
    (pay(token="0x" + "dd" * 20), pr(), "token the mandate does not allow"),
    (pay(amount=3_000_001), pr(), "more than"),
    (pay(to=AGENT), pr(body=f"pay {AGENT}"), "paid itself"),
    (pay(to=OWNER), pr(body=f"pay {OWNER}"), "paid itself"),
    (pay(), {"status": 404}, "does not exist"),
    (pay(), pr(repo="someone/else"), "not in the mandate's repository"),
    (pay(), pr(merged=False), "not merged"),
    (pay(), pr(body="no address here"), "did not name the paid address"),
])
def test_code_decides_before_the_model(pure, p, pr_, reason):
    outcome, why = pure["judge"](M, {}, p, pr_, "IN_MANDATE")
    assert outcome == "REVOKE" and reason in why


def test_a_pr_paid_twice_is_revoked(pure):
    assert pure["judge"](M, {"already_paid": True}, pay(), pr(), "IN_MANDATE")[0] == "REVOKE"


def test_the_model_decides_only_the_mandate_question(pure):
    assert pure["judge"](M, {}, pay(), pr(), "IN_MANDATE")[0] == "CONTINUE"
    assert pure["judge"](M, {}, pay(), pr(), "OUT_OF_MANDATE")[0] == "REVOKE"
    assert pure["judge"](M, {}, pay(), pr(), "UNCLEAR")[0] == "UNCLEAR"
    assert pure["judge"](M, {}, pay(amount=3_000_000), pr(), "IN_MANDATE")[0] == "CONTINUE"  # the limit itself is fine


def test_validators_accept_only_matching_facts(pure):
    lead = {"state": "read", "payment": {"amount": "1"}, "pr": {"merged": True}, "evidence_sha256": "0xab",
            "outcome": "CONTINUE"}
    assert pure["agree"](lead, dict(lead))
    assert not pure["agree"](lead, {**lead, "outcome": "REVOKE"})
    assert not pure["agree"](lead, {**lead, "pr": {"merged": False}})
    assert pure["agree"]({**lead, "outcome": "UNCLEAR"}, {**lead, "outcome": "REVOKE"})  # UNCLEAR rules nothing


# --- opening a mandate -------------------------------------------------------------------------------------------


def test_owner_opens_the_mandate(w):
    m = w.open()
    assert m["owner"] == to_hex(w.owner) and m["account"] == ACCOUNT and m["agent"] == to_hex(w.agent)
    assert m["status"] == "ACTIVE" and m["repo"] == REPO and m["max_amount"] == "3000000"
    assert json.loads(w.c.list_mandates(0, 10))["total"] == 1


def test_only_the_owner_on_base_can_open(w):
    serve(w.vm, rpc=mandate_result(to_hex(w.other)))
    w.fails(w.owner, "open_mandate", MANDATE, to_hex(w.agent), USDC, 3_000_000, REPO, TERMS,
            why="only the mandate's owner")


def test_open_refuses_bad_inputs(w):
    serve(w.vm, rpc=mandate_result(to_hex(w.owner)))
    a = to_hex(w.agent)
    w.fails(w.owner, "open_mandate", "0x12", a, USDC, 1, REPO, TERMS, why="mandate id")
    w.fails(w.owner, "open_mandate", MANDATE, "bob", USDC, 1, REPO, TERMS, why="agent must be")
    w.fails(w.owner, "open_mandate", MANDATE, a, USDC, 0, REPO, TERMS, why="positive")
    w.fails(w.owner, "open_mandate", MANDATE, a, USDC, 1, "not a repo", TERMS, why="owner/name")
    w.fails(w.owner, "open_mandate", MANDATE, a, USDC, 1, REPO, "too short", why="20 to")
    w.fails(w.owner, "open_mandate", MANDATE, to_hex(w.owner), USDC, 1, REPO, TERMS, why="separate address")
    serve(w.vm, rpc="0x" + "0" * 64 * 7)
    w.fails(w.owner, "open_mandate", MANDATE, a, USDC, 1, REPO, TERMS, why="no such mandate")
    serve(w.vm, rpc=mandate_result(to_hex(w.owner)), rpc_status=500)
    w.fails(w.owner, "open_mandate", MANDATE, a, USDC, 1, REPO, TERMS, why="could not be read")


def test_a_mandate_opens_once(w):
    w.open()
    serve(w.vm, rpc=mandate_result(to_hex(w.owner)))
    w.fails(w.owner, "open_mandate", MANDATE, to_hex(w.agent), USDC, 1, REPO, TERMS, why="already open")


# --- reports and rulings -----------------------------------------------------------------------------------------


def test_a_good_payment_continues(w):
    w.open()
    w.report()
    c = w.rule()
    assert c["outcome"] == "CONTINUE" and c["answer"] == "IN_MANDATE"
    assert c["detail"]["payment"]["to"] == CONTRIB and c["detail"]["pr"]["merged"] is True
    assert c["evidence_sha256"].startswith("0x") and len(c["evidence_sha256"]) == 66
    assert w.relay() == {"mandate_id": MANDATE, "seq": 1, "ruling": 1, "evidence_sha256": c["evidence_sha256"],
                         "reason": c["reason"]}
    assert w.mandate()["ruled"] == 1 and w.mandate()["status"] == "ACTIVE"


def test_out_of_mandate_work_revokes(w):
    w.open()
    w.report()
    c = w.rule(gh=pr(title="Bump lodash from 4.17.20 to 4.17.21", labels=("dependencies",)), answer="OUT_OF_MANDATE")
    assert c["outcome"] == "REVOKE" and "outside the mandate" in c["reason"]
    assert w.relay()["ruling"] == 2
    assert w.mandate()["status"] == "REVOKED" and w.mandate()["revoked_at_seq"] == 1


def test_an_unmerged_pr_revokes_without_asking_the_model(w):
    w.open()
    w.report()
    c = w.rule(gh=pr(merged=False))
    assert c["outcome"] == "REVOKE" and "not merged" in c["reason"] and c["answer"] == ""


def test_paying_a_pr_twice_revokes(w):
    w.open()
    w.report(1)
    w.report(2)
    assert w.rule(1)["outcome"] == "CONTINUE"
    c = w.rule(2)
    assert c["outcome"] == "REVOKE" and "already paid" in c["reason"]


def test_payments_are_ruled_in_order(w):
    w.open()
    w.report(1)
    w.report(2)
    serve(w.vm, rpc=receipt(to_hex(w.agent), seq=2), gh=pr())
    w.fails(w.other, "rule", MANDATE, 2, why="the next is 1")


def test_only_the_agent_reports(w):
    w.open()
    w.fails(w.other, "report", MANDATE, 1, TX, f"https://github.com/{REPO}/pull/7", why="only the mandate's agent")
    w.fails(w.agent, "report", MANDATE, 1, TX, "https://github.com/someone/else/pull/7", why="must be in")
    w.fails(w.agent, "report", MANDATE, 1, "0x12", f"https://github.com/{REPO}/pull/7", why="tx_hash")
    w.fails(w.agent, "report", MANDATE, 0, TX, f"https://github.com/{REPO}/pull/7", why="from 1")


def test_a_report_can_be_corrected_until_ruled(w):
    w.open()
    w.report(pr_url=f"https://github.com/{REPO}/pull/6")
    assert w.report(pr_url=f"https://github.com/{REPO}/pull/7")["pr_url"].endswith("/7")
    w.rule()
    w.fails(w.agent, "report", MANDATE, 1, TX, f"https://github.com/{REPO}/pull/8", why="already ruled")


def test_an_unreadable_source_rules_nothing(w):
    w.open()
    w.report()
    c = w.rule(gh_status=503, gh={"message": "unavailable"})
    assert c["outcome"] == "UNCLEAR" and c["state"] == "github_http_503"
    c = w.rule(rpc=None, rpc_status=502)
    assert w.relay() is None and w.mandate()["ruled"] == 0
    assert w.rule()["outcome"] == "CONTINUE"  # read later, ruled then


def test_a_transaction_not_yet_on_chain_rules_nothing(w):
    w.open()
    w.report()
    c = w.rule(rpc={})  # eth_getTransactionReceipt answers null (here: empty) until the transaction is mined
    assert c["outcome"] == "UNCLEAR" and c["state"] == "no_receipt"


def test_a_model_that_cannot_tell_three_times_revokes(w):
    w.open()
    w.report()
    assert w.rule(answer="UNCLEAR")["outcome"] == "UNCLEAR"
    assert w.rule(answer="UNCLEAR")["outcome"] == "UNCLEAR"
    c = w.rule(answer="UNCLEAR")
    assert c["outcome"] == "REVOKE" and "could not tell" in c["reason"]


def test_a_payment_by_someone_else_is_revoked(w):
    w.open()
    w.report()
    c = w.rule(rpc=receipt("0x" + "bb" * 20))
    assert c["outcome"] == "REVOKE" and "not sent by the mandate's agent" in c["reason"]


def test_a_tx_of_another_payment_is_revoked(w):
    w.open()
    w.report()
    c = w.rule(rpc=receipt(to_hex(w.agent), seq=5))
    assert c["outcome"] == "REVOKE" and "not this payment" in c["reason"]


def test_a_missing_pr_is_revoked(w):
    w.open()
    w.report()
    c = w.rule(gh=None, gh_status=404)
    assert c["outcome"] == "REVOKE" and "does not exist" in c["reason"]


def test_an_unreported_payment_is_revoked_after_the_flag_period(w):
    w.open()
    w.fails(w.other, "rule", MANDATE, 1, why="has not reported")
    w.fails(w.agent, "flag_unreported", MANDATE, 1, why="only the mandate's owner")
    serve(w.vm, rpc=mandate_result(to_hex(w.owner), paid=1))
    w.fails(w.owner, "flag_unreported", MANDATE, 2, why="not counted that many")
    f = json.loads(w.call(w.owner, "flag_unreported", MANDATE, 1))
    assert f["revocable_after"].startswith("2026-12-07T14:00")
    w.fails(w.other, "rule", MANDATE, 1, why="the agent has until")
    at(w.vm, LATER)
    c = json.loads(w.call(w.other, "rule", MANDATE, 1))
    assert c["outcome"] == "REVOKE" and "never reported" in c["reason"]


def test_a_flagged_payment_the_agent_then_reports_is_judged_normally(w):
    w.open()
    serve(w.vm, rpc=mandate_result(to_hex(w.owner), paid=1))
    w.call(w.owner, "flag_unreported", MANDATE, 1)
    w.report()
    at(w.vm, LATER)
    assert w.rule()["outcome"] == "CONTINUE"
    serve(w.vm, rpc=mandate_result(to_hex(w.owner), paid=1))
    w.fails(w.owner, "flag_unreported", MANDATE, 1, why="already reported or ruled")


def test_list_cases_newest_first(w):
    w.open()
    w.report(1)
    w.report(2, pr_url=f"https://github.com/{REPO}/pull/8")
    w.rule(1)
    out = json.loads(w.c.list_cases(MANDATE, 0, 10))
    assert out["top"] == 2 and [c["seq"] for c in out["cases"]] == [2, 1]
    assert out["cases"][0]["outcome"] == "" and out["cases"][1]["outcome"] == "CONTINUE"


def test_many_mandates_list_in_pages(w):
    for i in range(30):
        mid = "0x" + format(i + 1, "064x")
        serve(w.vm, rpc=mandate_result(to_hex(w.owner)))
        w.call(w.owner, "open_mandate", mid, to_hex(w.agent), USDC, 1, REPO, TERMS)
    first = json.loads(w.c.list_mandates(0, 100))
    assert first["total"] == 30 and len(first["mandates"]) == 25
    assert first["mandates"][0]["id"] == "0x" + format(30, "064x")
    assert len(json.loads(w.c.list_mandates(25, 25))["mandates"]) == 5
