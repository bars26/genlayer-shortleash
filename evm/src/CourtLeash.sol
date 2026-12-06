// SPDX-License-Identifier: MIT
pragma solidity 0.8.23;

/// @title CourtLeash
/// @notice A caveat enforcer for the MetaMask Delegation Framework that keeps an agent's delegated spending on a short
/// leash held by a GenLayer court.
///
/// A maintainer opens a mandate here and names a relayer. They then sign an ERC-7710 delegation to their agent with
/// this contract as one of its caveats (terms = abi.encode(mandateId)), next to MetaMask's own ERC20TransferAmount
/// caveat that caps the total. Every payment the agent makes through the delegation is counted and logged here. A
/// GenLayer Intelligent Contract reviews each payment against the mandate's plain-language terms; the relayer brings
/// each ruling here, in order.
///
///  - The agent can never be more than `maxAhead` payments ahead of the court: the next redemption reverts until the
///    court has ruled on the earlier ones.
///  - A REVOKE ruling ends the mandate: every later redemption reverts.
///  - The owner can always revoke at once, and can reinstate after a revocation (a human appeal).
///
/// Trust: the relayer is trusted to relay GenLayer's finalized rulings faithfully (Internet Court connector pattern B,
/// trusted watcher). It cannot spend anything: the worst it can do is revoke, or let a mandate stall.
contract CourtLeash {
    enum State {
        None,
        Active,
        Revoked
    }

    enum Ruling {
        None,
        Continue,
        Revoke
    }

    struct Mandate {
        address owner;
        address account;
        address relayer;
        uint32 maxAhead;
        uint64 paid;
        uint64 reviewed;
        State state;
    }

    address public immutable delegationManager;
    mapping(bytes32 => Mandate) public mandates;

    event MandateOpened(
        bytes32 indexed mandateId, address indexed owner, address indexed account, address relayer, uint32 maxAhead
    );
    event PaymentMade(
        bytes32 indexed mandateId, uint64 indexed seq, address token, address to, uint256 amount, address delegator
    );
    event RulingApplied(
        bytes32 indexed mandateId, uint64 indexed seq, Ruling ruling, bytes32 evidenceHash, string genlayerTx
    );
    event MandateRevoked(bytes32 indexed mandateId, uint64 seq, string by);
    event MandateReinstated(bytes32 indexed mandateId);

    constructor(address _delegationManager) {
        delegationManager = _delegationManager;
    }

    // ------------------------------------------------------------------ mandates

    function mandateIdOf(address owner, bytes32 salt) public pure returns (bytes32) {
        return keccak256(abi.encode(owner, salt));
    }

    /// @notice Opens a mandate owned by the caller, for delegations signed by `account` (the caller's smart account).
    /// The id depends on the caller, so nobody can take it first.
    function openMandate(bytes32 salt, address account, address relayer, uint32 maxAhead)
        external
        returns (bytes32 id)
    {
        require(account != address(0) && relayer != address(0), "CourtLeash:zero-address");
        require(maxAhead >= 1 && maxAhead <= 10, "CourtLeash:bad-max-ahead");
        id = mandateIdOf(msg.sender, salt);
        require(mandates[id].state == State.None, "CourtLeash:exists");
        mandates[id] = Mandate(msg.sender, account, relayer, maxAhead, 0, 0, State.Active);
        emit MandateOpened(id, msg.sender, account, relayer, maxAhead);
    }

    /// @notice The relayer brings GenLayer's ruling on payment `seq`. Rulings come in order, once each.
    function applyRuling(bytes32 id, uint64 seq, Ruling ruling, bytes32 evidenceHash, string calldata genlayerTx)
        external
    {
        Mandate storage m = mandates[id];
        require(m.state != State.None, "CourtLeash:no-mandate");
        require(msg.sender == m.relayer, "CourtLeash:not-relayer");
        require(seq == m.reviewed + 1, "CourtLeash:out-of-order");
        require(seq <= m.paid, "CourtLeash:no-such-payment");
        require(ruling == Ruling.Continue || ruling == Ruling.Revoke, "CourtLeash:bad-ruling");
        m.reviewed = seq;
        emit RulingApplied(id, seq, ruling, evidenceHash, genlayerTx);
        if (ruling == Ruling.Revoke && m.state == State.Active) {
            m.state = State.Revoked;
            emit MandateRevoked(id, seq, "court");
        }
    }

    function emergencyRevoke(bytes32 id) external {
        Mandate storage m = mandates[id];
        require(msg.sender == m.owner, "CourtLeash:not-owner");
        require(m.state == State.Active, "CourtLeash:not-active");
        m.state = State.Revoked;
        emit MandateRevoked(id, m.reviewed, "owner");
    }

    /// @notice A human appeal: the owner can give the authority back after a revocation.
    function reinstate(bytes32 id) external {
        Mandate storage m = mandates[id];
        require(msg.sender == m.owner, "CourtLeash:not-owner");
        require(m.state == State.Revoked, "CourtLeash:not-revoked");
        m.state = State.Active;
        emit MandateReinstated(id);
    }

    function isRevoked(bytes32 id) external view returns (bool) {
        return mandates[id].state == State.Revoked;
    }

    // ------------------------------------------------------------------ caveat enforcer hooks

    modifier onlyDelegationManager() {
        require(msg.sender == delegationManager, "CourtLeash:only-delegation-manager");
        _;
    }

    function beforeAllHook(bytes calldata, bytes calldata, bytes32, bytes calldata, bytes32, address, address)
        external {}

    /// @dev Runs before the agent's execution: the mandate must be active and the court must be close enough behind.
    function beforeHook(
        bytes calldata terms,
        bytes calldata,
        bytes32 mode,
        bytes calldata,
        bytes32,
        address delegator,
        address
    ) external view onlyDelegationManager {
        require(bytes1(mode) == 0x00, "CourtLeash:single-call-only");
        Mandate storage m = mandates[abi.decode(terms, (bytes32))];
        require(m.state != State.None, "CourtLeash:no-mandate");
        require(delegator == m.account, "CourtLeash:wrong-account");
        require(m.state == State.Active, "CourtLeash:mandate-revoked");
        require(m.paid - m.reviewed < m.maxAhead, "CourtLeash:awaiting-court");
    }

    /// @dev Runs after the execution: counts the payment and logs what it was, for the court to review.
    function afterHook(
        bytes calldata terms,
        bytes calldata,
        bytes32,
        bytes calldata executionCalldata,
        bytes32,
        address delegator,
        address
    ) external onlyDelegationManager {
        bytes32 id = abi.decode(terms, (bytes32));
        Mandate storage m = mandates[id];
        require(delegator == m.account, "CourtLeash:wrong-account");
        (address token, address to, uint256 amount) = _payment(executionCalldata);
        m.paid += 1;
        emit PaymentMade(id, m.paid, token, to, amount, delegator);
    }

    /// @dev What an ERC-7579 single execution (target | value | calldata) pays: a native transfer, an ERC-20
    /// transfer(address,uint256), or some other call (then `to` is zero and the court sees it as such).
    function _payment(bytes calldata exec) internal pure returns (address token, address to, uint256 amount) {
        address target = address(bytes20(exec[0:20]));
        uint256 value = uint256(bytes32(exec[20:52]));
        bytes calldata data = exec[52:];
        if (data.length == 0) return (address(0), target, value);
        if (data.length == 68 && bytes4(data[0:4]) == 0xa9059cbb) {
            (to, amount) = abi.decode(data[4:], (address, uint256));
            return (target, to, amount);
        }
        return (target, address(0), value);
    }

    function afterAllHook(bytes calldata, bytes calldata, bytes32, bytes calldata, bytes32, address, address)
        external {}
}
