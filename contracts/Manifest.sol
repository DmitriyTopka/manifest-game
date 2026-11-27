// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, ebool, euint8, euint16, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";

/// @title Manifest: a two-player smuggling game with encrypted cargo
/// @notice Each round the contract fills four crates with random cargo that only the smuggler can read.
/// The smuggler declares an amount and pays duty on it. Customs waves the ship through or inspects it.
/// A pass reveals nothing, ever. An inspection reveals one fact: honest or lying.
/// After 6 rounds one encrypted comparison decides the winner, and only the result is made public.
/// @dev Solo mode: customs is a bot whose decision is computed under encryption from onchain randomness,
/// so the smuggler cannot predict it and nobody can see it before the round is resolved.
contract Manifest is ZamaEthereumConfig {
    uint8 public constant ROUNDS = 6;
    uint8 public constant MAX_DECLARATION = 12;
    int32 public constant START_CHIPS = 30;
    int32 public constant FINE = 6;
    int32 public constant HONEST_BONUS = 4;

    /// @notice Round outcome codes, made public after an inspection (or every round in bot mode).
    uint8 public constant OUTCOME_PASSED = 0;
    uint8 public constant OUTCOME_HONEST = 1;
    uint8 public constant OUTCOME_CAUGHT = 2;

    /// @notice Final result codes.
    uint8 public constant RESULT_PLAYER1 = 0;
    uint8 public constant RESULT_PLAYER0 = 1;
    uint8 public constant RESULT_TIE = 2;

    enum Phase {
        None,
        Lobby,
        Declare,
        Customs,
        Reveal,
        FinalReveal,
        Over
    }

    struct Game {
        address[2] players; // players[1] == address(0) means the customs bot
        bool vsBot;
        uint8 round; // 0-based
        Phase phase;
        uint8 declared;
        int32[2] chips;
        euint16[2] cargo; // encrypted cargo that made it through, per player
        euint8[4] crates; // current round, readable by the smuggler only
        euint8 load; // sum of the current crates
        bytes32 pending; // handle waiting for public decryption
        uint64 moveTimeout;
        uint64 deadline;
        address winner;
        bool tie;
        uint64 stake; // public stake per player in stakeToken units, 0 = friendly match
        euint64[2] escrow; // what the token actually moved in for each player (0 if the balance was short)
    }

    /// @notice Bot inspection threshold k for each declaration D: the bot inspects when rand16 < k.
    /// Taken from the equilibrium solver in sim/balance.py (CFR, 20 000 iterations), rounded to 1/16.
    uint8[13] public botThreshold = [12, 10, 8, 7, 5, 4, 2, 1, 2, 2, 4, 7, 8];

    /// @notice Confidential ERC-7984 token used for duel stakes (cUSDTMock on Sepolia). Zero disables stakes.
    IERC7984 public immutable stakeToken;

    uint256 public gameCount;
    mapping(uint256 gameId => Game game) private _games;

    event GameCreated(uint256 indexed gameId, address indexed player0, address indexed player1, bool vsBot);
    event RoundStarted(uint256 indexed gameId, uint8 round, address smuggler);
    event Declared(uint256 indexed gameId, uint8 round, uint8 declared);
    event CustomsDecision(uint256 indexed gameId, uint8 round, bool inspect);
    event RevealRequested(uint256 indexed gameId, uint8 round, bytes32 handle);
    event RoundResolved(uint256 indexed gameId, uint8 round, uint8 outcome, int32 chips0, int32 chips1);
    event FinalRequested(uint256 indexed gameId, bytes32 handle);
    event GameOver(uint256 indexed gameId, address winner, bool tie, bool byTimeout);
    event StakeLocked(uint256 indexed gameId, address indexed player, uint64 stake);
    event StakesSettled(uint256 indexed gameId);

    error WrongPhase();
    error NotYourTurn();
    error BadDeclaration();
    error BadOpponent();
    error NotExpired();
    error UnexpectedCleartext();
    error StakesDisabled();

    constructor(IERC7984 token) {
        stakeToken = token;
    }

    // ------------------------------------------------------------------ setup

    /// @notice Create a match. Pass address(0) as opponent to play solo against the customs bot.
    function createGame(address opponent, uint64 moveTimeout) external returns (uint256 gameId) {
        if (opponent == msg.sender) revert BadOpponent();
        gameId = _create(opponent, moveTimeout, 0);
    }

    function _create(address opponent, uint64 moveTimeout, uint64 stake) private returns (uint256 gameId) {
        gameId = ++gameCount;
        Game storage g = _games[gameId];
        g.players[0] = msg.sender;
        g.stake = stake;
        g.players[1] = opponent;
        g.vsBot = opponent == address(0);
        g.moveTimeout = moveTimeout == 0 ? 1 days : moveTimeout;
        g.chips[0] = START_CHIPS;
        g.chips[1] = START_CHIPS;
        g.cargo[0] = FHE.asEuint16(0);
        g.cargo[1] = FHE.asEuint16(0);
        FHE.allowThis(g.cargo[0]);
        FHE.allowThis(g.cargo[1]);
        emit GameCreated(gameId, msg.sender, opponent, g.vsBot);

        if (g.vsBot) {
            _startRound(gameId, g);
        } else {
            g.phase = Phase.Lobby;
        }
    }

    /// @notice Create a duel where both players stake the same amount of the confidential token.
    /// The caller must first make this contract an operator: stakeToken.setOperator(manifest, until).
    /// @dev ERC-7984 never reverts on a short balance, it moves 0 instead. So the contract keeps the amount
    /// that really arrived and pays out from that, under encryption (see _settleStakes).
    function createStakedGame(address opponent, uint64 moveTimeout, uint64 stake) external returns (uint256 gameId) {
        if (address(stakeToken) == address(0) || stake == 0) revert StakesDisabled();
        if (opponent == address(0) || opponent == msg.sender) revert BadOpponent();
        gameId = _create(opponent, moveTimeout, stake);
        _lockStake(gameId, _games[gameId], 0);
    }

    /// @notice The invited opponent accepts the match (and locks the same stake if there is one).
    function joinGame(uint256 gameId) external {
        Game storage g = _games[gameId];
        if (g.phase != Phase.Lobby) revert WrongPhase();
        if (msg.sender != g.players[1]) revert NotYourTurn();
        if (g.stake > 0) _lockStake(gameId, g, 1);
        _startRound(gameId, g);
    }

    /// @notice The creator can call off a match nobody joined yet and take the stake back.
    function cancelGame(uint256 gameId) external {
        Game storage g = _games[gameId];
        if (g.phase != Phase.Lobby) revert WrongPhase();
        if (msg.sender != g.players[0]) revert NotYourTurn();
        g.phase = Phase.Over;
        g.tie = true;
        if (g.stake > 0) _pay(g.players[0], g.escrow[0]);
        emit GameOver(gameId, address(0), true, false);
    }

    // ------------------------------------------------------------------ moves

    /// @notice The smuggler declares the cargo and pays duty equal to the declaration.
    function declare(uint256 gameId, uint8 amount) external {
        Game storage g = _games[gameId];
        if (g.phase != Phase.Declare) revert WrongPhase();
        (uint8 s, uint8 c) = _roles(g);
        if (msg.sender != g.players[s]) revert NotYourTurn();
        if (amount > MAX_DECLARATION) revert BadDeclaration();

        g.declared = amount;
        g.chips[s] -= int32(uint32(amount));
        g.chips[c] += int32(uint32(amount));
        emit Declared(gameId, g.round, amount);

        if (g.vsBot) {
            // The bot decides under encryption: nobody, including the smuggler, sees the coin before the reveal.
            ebool inspect = FHE.lt(FHE.randEuint8(16), botThreshold[amount]);
            _inspect(gameId, g, s, inspect);
        } else {
            g.phase = Phase.Customs;
            g.deadline = uint64(block.timestamp) + g.moveTimeout;
        }
    }

    /// @notice Human customs: wave the ship through or inspect it.
    function customs(uint256 gameId, bool inspect) external {
        Game storage g = _games[gameId];
        if (g.phase != Phase.Customs) revert WrongPhase();
        (uint8 s, uint8 c) = _roles(g);
        if (msg.sender != g.players[c]) revert NotYourTurn();
        emit CustomsDecision(gameId, g.round, inspect);

        if (!inspect) {
            // Waved through: the cargo is added under encryption and never revealed.
            g.cargo[s] = FHE.add(g.cargo[s], FHE.asEuint16(g.load));
            _shareCargo(g, s);
            emit RoundResolved(gameId, g.round, OUTCOME_PASSED, g.chips[0], g.chips[1]);
            _advance(gameId, g);
        } else {
            _inspect(gameId, g, s, FHE.asEbool(true));
        }
    }

    /// @notice Anyone can submit the KMS-signed decryption of the round outcome.
    function resolveRound(uint256 gameId, bytes calldata cleartexts, bytes calldata proof) external {
        Game storage g = _games[gameId];
        if (g.phase != Phase.Reveal) revert WrongPhase();
        uint8 outcome = _checkedUint8(g.pending, cleartexts, proof);
        if (outcome > OUTCOME_CAUGHT) revert UnexpectedCleartext();

        (uint8 s, uint8 c) = _roles(g);
        if (outcome == OUTCOME_CAUGHT) {
            g.chips[s] -= FINE;
            g.chips[c] += FINE;
        } else if (outcome == OUTCOME_HONEST) {
            g.chips[c] -= HONEST_BONUS;
            g.chips[s] += HONEST_BONUS;
        }
        emit RoundResolved(gameId, g.round, outcome, g.chips[0], g.chips[1]);
        _advance(gameId, g);
    }

    /// @notice Anyone can submit the KMS-signed final result.
    function finalize(uint256 gameId, bytes calldata cleartexts, bytes calldata proof) external {
        Game storage g = _games[gameId];
        if (g.phase != Phase.FinalReveal) revert WrongPhase();
        uint8 result = _checkedUint8(g.pending, cleartexts, proof);
        if (result > RESULT_TIE) revert UnexpectedCleartext();

        g.phase = Phase.Over;
        g.pending = bytes32(0);
        if (result == RESULT_TIE) {
            g.tie = true;
        } else {
            g.winner = result == RESULT_PLAYER0 ? g.players[0] : g.players[1];
        }
        _settleStakes(gameId, g);
        emit GameOver(gameId, g.winner, g.tie, false);
    }

    /// @notice If the player to move lets the deadline pass, the opponent takes the match.
    function claimTimeout(uint256 gameId) external {
        Game storage g = _games[gameId];
        if (g.vsBot) revert WrongPhase();
        if (g.phase != Phase.Declare && g.phase != Phase.Customs) revert WrongPhase();
        if (block.timestamp <= g.deadline) revert NotExpired();
        (uint8 s, uint8 c) = _roles(g);
        uint8 late = g.phase == Phase.Declare ? s : c;
        uint8 claimant = 1 - late;
        if (msg.sender != g.players[claimant]) revert NotYourTurn();

        g.phase = Phase.Over;
        g.winner = g.players[claimant];
        _settleStakes(gameId, g);
        emit GameOver(gameId, g.winner, false, true);
    }

    // ------------------------------------------------------------------ views

    function getGame(
        uint256 gameId
    )
        external
        view
        returns (
            address player0,
            address player1,
            bool vsBot,
            uint8 round,
            Phase phase,
            uint8 declared,
            int32 chips0,
            int32 chips1,
            uint64 deadline,
            address winner,
            bool tie
        )
    {
        Game storage g = _games[gameId];
        return (
            g.players[0],
            g.players[1],
            g.vsBot,
            g.round,
            g.phase,
            g.declared,
            g.chips[0],
            g.chips[1],
            g.deadline,
            g.winner,
            g.tie
        );
    }

    /// @notice Encrypted handles of the current crates. Only the smuggler is allowed to decrypt them.
    function getCrates(uint256 gameId) external view returns (euint8[4] memory) {
        return _games[gameId].crates;
    }

    function getLoad(uint256 gameId) external view returns (euint8) {
        return _games[gameId].load;
    }

    /// @notice Encrypted cargo a player got through. Only that player can decrypt it.
    function getCargo(uint256 gameId, uint8 index) external view returns (euint16) {
        return _games[gameId].cargo[index];
    }

    /// @notice Public stake per player and the encrypted escrow handles (each player can decrypt their own).
    function getStake(uint256 gameId) external view returns (uint64 stake, euint64 escrow0, euint64 escrow1) {
        Game storage g = _games[gameId];
        return (g.stake, g.escrow[0], g.escrow[1]);
    }

    function getPending(uint256 gameId) external view returns (bytes32) {
        return _games[gameId].pending;
    }

    /// @notice Index of the current smuggler (0 or 1).
    function smugglerIndex(uint256 gameId) external view returns (uint8 s) {
        (s, ) = _roles(_games[gameId]);
    }

    // ------------------------------------------------------------------ internals

    function _roles(Game storage g) private view returns (uint8 s, uint8 c) {
        s = g.vsBot ? 0 : g.round % 2;
        c = 1 - s;
    }

    function _startRound(uint256 gameId, Game storage g) private {
        (uint8 s, ) = _roles(g);
        address smuggler = g.players[s];
        euint8 sum = FHE.asEuint8(0);
        for (uint256 i = 0; i < 4; ++i) {
            euint8 crate = FHE.randEuint8(4); // 0..3 units, generated inside this transaction
            FHE.allowThis(crate);
            FHE.allow(crate, smuggler);
            g.crates[i] = crate;
            sum = FHE.add(sum, crate);
        }
        FHE.allowThis(sum);
        FHE.allow(sum, smuggler);
        g.load = sum;
        g.declared = 0;
        g.pending = bytes32(0);
        g.phase = Phase.Declare;
        g.deadline = uint64(block.timestamp) + g.moveTimeout;
        emit RoundStarted(gameId, g.round, smuggler);
    }

    /// @dev One encrypted outcome code per inspection: 0 passed, 1 honest, 2 caught.
    /// The cargo counter is updated under encryption in the same step, so a caught liar keeps nothing.
    function _inspect(uint256 gameId, Game storage g, uint8 s, ebool inspect) private {
        ebool lying = FHE.gt(g.load, g.declared);
        ebool caught = FHE.and(inspect, lying);

        euint8 kept = FHE.select(caught, FHE.asEuint8(0), g.load);
        g.cargo[s] = FHE.add(g.cargo[s], FHE.asEuint16(kept));
        _shareCargo(g, s);

        euint8 outcome = FHE.select(
            caught,
            FHE.asEuint8(OUTCOME_CAUGHT),
            FHE.select(inspect, FHE.asEuint8(OUTCOME_HONEST), FHE.asEuint8(OUTCOME_PASSED))
        );
        FHE.allowThis(outcome);
        FHE.makePubliclyDecryptable(outcome);
        g.pending = FHE.toBytes32(outcome);
        g.phase = Phase.Reveal;
        emit RevealRequested(gameId, g.round, g.pending);
    }

    function _shareCargo(Game storage g, uint8 s) private {
        FHE.allowThis(g.cargo[s]);
        if (g.players[s] != address(0)) FHE.allow(g.cargo[s], g.players[s]);
    }

    function _advance(uint256 gameId, Game storage g) private {
        ++g.round;
        if (g.round < ROUNDS) {
            _startRound(gameId, g);
        } else {
            _requestFinal(gameId, g);
        }
    }

    /// @dev Score = chips (public) + cargo (encrypted). Only the chip difference is needed,
    /// so it is added to the side that is ahead and the two encrypted totals are compared once.
    function _requestFinal(uint256 gameId, Game storage g) private {
        int32 diff = g.chips[0] - g.chips[1];
        euint16 t0 = g.cargo[0];
        euint16 t1 = g.cargo[1];
        if (diff > 0) t0 = FHE.add(t0, uint16(uint32(diff)));
        if (diff < 0) t1 = FHE.add(t1, uint16(uint32(-diff)));

        euint8 result = FHE.select(
            FHE.eq(t0, t1),
            FHE.asEuint8(RESULT_TIE),
            FHE.select(FHE.gt(t0, t1), FHE.asEuint8(RESULT_PLAYER0), FHE.asEuint8(RESULT_PLAYER1))
        );
        FHE.allowThis(result);
        FHE.makePubliclyDecryptable(result);
        g.pending = FHE.toBytes32(result);
        g.phase = Phase.FinalReveal;
        emit FinalRequested(gameId, g.pending);
    }

    function _lockStake(uint256 gameId, Game storage g, uint8 i) private {
        euint64 amount = FHE.asEuint64(g.stake);
        FHE.allowTransient(amount, address(stakeToken));
        euint64 got = stakeToken.confidentialTransferFrom(g.players[i], address(this), amount);
        FHE.allowThis(got);
        FHE.allow(got, g.players[i]);
        g.escrow[i] = got;
        emit StakeLocked(gameId, g.players[i], g.stake);
    }

    /// @dev Only the matched part of the stakes is at risk: the winner gets their own escrow plus
    /// min(escrow0, escrow1), the loser gets back whatever they put in above that. A player whose
    /// transfer moved 0 therefore cannot win the other's stake. A tie refunds both.
    function _settleStakes(uint256 gameId, Game storage g) private {
        if (g.stake == 0) return;
        euint64 e0 = g.escrow[0];
        euint64 e1 = g.escrow[1];
        if (g.tie) {
            _pay(g.players[0], e0);
            _pay(g.players[1], e1);
        } else {
            uint8 w = g.winner == g.players[0] ? 0 : 1;
            euint64 matched = FHE.min(e0, e1);
            euint64 ew = w == 0 ? e0 : e1;
            euint64 el = w == 0 ? e1 : e0;
            _pay(g.players[w], FHE.add(ew, matched));
            _pay(g.players[1 - w], FHE.sub(el, matched));
        }
        emit StakesSettled(gameId);
    }

    function _pay(address to, euint64 amount) private {
        FHE.allowTransient(amount, address(stakeToken));
        stakeToken.confidentialTransfer(to, amount);
    }

    /// @dev Verifies the KMS signatures for the pending handle. The phase changes right after,
    /// so the same proof cannot be replayed on this game or reused for another round.
    function _checkedUint8(bytes32 handle, bytes calldata cleartexts, bytes calldata proof) private returns (uint8) {
        bytes32[] memory handles = new bytes32[](1);
        handles[0] = handle;
        FHE.checkSignatures(handles, cleartexts, proof);
        uint256 value = abi.decode(cleartexts, (uint256));
        return uint8(value);
    }
}
