// SPDX-License-Identifier: MIT
pragma solidity 0.8.23;

import {Test} from "forge-std/Test.sol";
import {CourtLeash} from "../src/CourtLeash.sol";

contract CourtLeashTest is Test {
    CourtLeash leash;
    address dm = address(0xD1);
    address owner = address(0xA1);
    address account = address(0xAC);
    address relayer = address(0xB1);
    address agent = address(0xC1);
    address usdc = address(0x036CbD53842c5426634e7929541eC2318f3dCF7e);
    address alice = address(0xA11CE);
    bytes32 id;
    bytes terms;
    bytes32 constant SINGLE = bytes32(0);

    event PaymentMade(
        bytes32 indexed mandateId, uint64 indexed seq, address token, address to, uint256 amount, address delegator
    );

    function setUp() public {
        leash = new CourtLeash(dm);
        vm.prank(owner);
        id = leash.openMandate(bytes32("m1"), account, relayer, 2);
        terms = abi.encode(id);
    }

    function _transfer(address to, uint256 amount) internal view returns (bytes memory) {
        return abi.encodePacked(usdc, uint256(0), abi.encodeWithSelector(0xa9059cbb, to, amount));
    }

    /// One redemption as the DelegationManager runs it: beforeHook, the execution, afterHook.
    function _pay(address to, uint256 amount) internal {
        bytes memory exec = _transfer(to, amount);
        vm.startPrank(dm);
        leash.beforeHook(terms, "", SINGLE, exec, bytes32(0), account, agent);
        leash.afterHook(terms, "", SINGLE, exec, bytes32(0), account, agent);
        vm.stopPrank();
    }

    function _rule(uint64 seq, CourtLeash.Ruling r) internal {
        vm.prank(relayer);
        leash.applyRuling(id, seq, r, keccak256("evidence"), "0xgl");
    }

    function test_idDependsOnCaller() public {
        assertEq(id, leash.mandateIdOf(owner, bytes32("m1")));
        vm.prank(alice);
        bytes32 other = leash.openMandate(bytes32("m1"), account, relayer, 2);
        assertTrue(other != id);
        vm.prank(owner);
        vm.expectRevert("CourtLeash:exists");
        leash.openMandate(bytes32("m1"), account, relayer, 2);
    }

    function test_openChecksInputs() public {
        vm.startPrank(owner);
        vm.expectRevert("CourtLeash:zero-address");
        leash.openMandate(bytes32("x"), address(0), relayer, 2);
        vm.expectRevert("CourtLeash:zero-address");
        leash.openMandate(bytes32("x"), account, address(0), 2);
        vm.expectRevert("CourtLeash:bad-max-ahead");
        leash.openMandate(bytes32("x"), account, relayer, 0);
        vm.expectRevert("CourtLeash:bad-max-ahead");
        leash.openMandate(bytes32("x"), account, relayer, 11);
        vm.stopPrank();
    }

    function test_paymentIsLoggedWithWhatItPaid() public {
        bytes memory exec = _transfer(alice, 5e6);
        vm.startPrank(dm);
        leash.beforeHook(terms, "", SINGLE, exec, bytes32(0), account, agent);
        vm.expectEmit(true, true, false, true);
        emit PaymentMade(id, 1, usdc, alice, 5e6, account);
        leash.afterHook(terms, "", SINGLE, exec, bytes32(0), account, agent);
        vm.stopPrank();
        (,,,, uint64 paid,,) = leash.mandates(id);
        assertEq(paid, 1);
    }

    function test_nativePaymentIsLogged() public {
        bytes memory exec = abi.encodePacked(alice, uint256(1 ether), "");
        vm.prank(dm);
        vm.expectEmit(true, true, false, true);
        emit PaymentMade(id, 1, address(0), alice, 1 ether, account);
        leash.afterHook(terms, "", SINGLE, exec, bytes32(0), account, agent);
    }

    function test_agentCannotRunAheadOfTheCourt() public {
        _pay(alice, 1e6);
        _pay(alice, 1e6);
        bytes memory exec = _transfer(alice, 1e6);
        vm.prank(dm);
        vm.expectRevert("CourtLeash:awaiting-court");
        leash.beforeHook(terms, "", SINGLE, exec, bytes32(0), account, agent);
        _rule(1, CourtLeash.Ruling.Continue);
        _pay(alice, 1e6); // one ruling frees one place
    }

    function test_revokeBlocksEveryLaterPayment() public {
        _pay(alice, 1e6);
        _rule(1, CourtLeash.Ruling.Revoke);
        assertTrue(leash.isRevoked(id));
        bytes memory exec = _transfer(alice, 1e6);
        vm.prank(dm);
        vm.expectRevert("CourtLeash:mandate-revoked");
        leash.beforeHook(terms, "", SINGLE, exec, bytes32(0), account, agent);
    }

    function test_rulingsComeInOrderOnceEach() public {
        _pay(alice, 1e6);
        _pay(alice, 1e6);
        vm.startPrank(relayer);
        vm.expectRevert("CourtLeash:out-of-order");
        leash.applyRuling(id, 2, CourtLeash.Ruling.Continue, bytes32(0), "");
        leash.applyRuling(id, 1, CourtLeash.Ruling.Continue, bytes32(0), "");
        vm.expectRevert("CourtLeash:out-of-order");
        leash.applyRuling(id, 1, CourtLeash.Ruling.Revoke, bytes32(0), ""); // a replay cannot change a ruling
        vm.expectRevert("CourtLeash:bad-ruling");
        leash.applyRuling(id, 2, CourtLeash.Ruling.None, bytes32(0), "");
        leash.applyRuling(id, 2, CourtLeash.Ruling.Continue, bytes32(0), "");
        vm.expectRevert("CourtLeash:no-such-payment");
        leash.applyRuling(id, 3, CourtLeash.Ruling.Continue, bytes32(0), "");
        vm.stopPrank();
    }

    function test_onlyTheRelayerRules() public {
        _pay(alice, 1e6);
        vm.prank(agent);
        vm.expectRevert("CourtLeash:not-relayer");
        leash.applyRuling(id, 1, CourtLeash.Ruling.Continue, bytes32(0), "");
        vm.prank(owner);
        vm.expectRevert("CourtLeash:not-relayer");
        leash.applyRuling(id, 1, CourtLeash.Ruling.Continue, bytes32(0), "");
    }

    function test_onlyTheDelegationManagerCallsHooks() public {
        bytes memory exec = _transfer(alice, 1e6);
        vm.prank(agent);
        vm.expectRevert("CourtLeash:only-delegation-manager");
        leash.afterHook(terms, "", SINGLE, exec, bytes32(0), account, agent);
        vm.prank(agent);
        vm.expectRevert("CourtLeash:only-delegation-manager");
        leash.beforeHook(terms, "", SINGLE, exec, bytes32(0), account, agent);
    }

    function test_anotherAccountCannotUseThisMandate() public {
        // someone signs their own delegation naming this mandate, to fill it with fake payments
        bytes memory exec = _transfer(alice, 1e6);
        vm.startPrank(dm);
        vm.expectRevert("CourtLeash:wrong-account");
        leash.beforeHook(terms, "", SINGLE, exec, bytes32(0), alice, agent);
        vm.expectRevert("CourtLeash:wrong-account");
        leash.afterHook(terms, "", SINGLE, exec, bytes32(0), alice, agent);
        vm.stopPrank();
    }

    function test_unknownMandateAndBatchModeAreRefused() public {
        bytes memory exec = _transfer(alice, 1e6);
        vm.startPrank(dm);
        vm.expectRevert("CourtLeash:no-mandate");
        leash.beforeHook(abi.encode(bytes32("nope")), "", SINGLE, exec, bytes32(0), account, agent);
        vm.expectRevert("CourtLeash:single-call-only");
        leash.beforeHook(terms, "", bytes32(bytes1(0x01)), exec, bytes32(0), account, agent);
        vm.stopPrank();
    }

    function test_ownerRevokesAndReinstates() public {
        vm.prank(agent);
        vm.expectRevert("CourtLeash:not-owner");
        leash.emergencyRevoke(id);
        vm.prank(owner);
        leash.emergencyRevoke(id);
        assertTrue(leash.isRevoked(id));
        vm.prank(owner);
        vm.expectRevert("CourtLeash:not-active");
        leash.emergencyRevoke(id);
        vm.prank(agent);
        vm.expectRevert("CourtLeash:not-owner");
        leash.reinstate(id);
        vm.prank(owner);
        leash.reinstate(id);
        assertFalse(leash.isRevoked(id));
        _pay(alice, 1e6);
    }

    function test_rulingsStillLandAfterRevocation() public {
        _pay(alice, 1e6);
        _pay(alice, 1e6);
        _rule(1, CourtLeash.Ruling.Revoke);
        _rule(2, CourtLeash.Ruling.Continue); // the court still rules on the rest; the mandate stays revoked
        assertTrue(leash.isRevoked(id));
        (,,,,, uint64 reviewed,) = leash.mandates(id);
        assertEq(reviewed, 2);
    }
}
