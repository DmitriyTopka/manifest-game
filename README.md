# Manifest

**0 cargo values made public in a full 6-round match on Sepolia**
([match 5, final tx](https://sepolia.etherscan.io/tx/0x21ae216ff464971e41bb14204d409bfafa23ffa8ed739231ff1adc4d1b5107b1)).

Play: [https://dmitriytopka.github.io/manifest-game/](https://dmitriytopka.github.io/manifest-game/), press **Play now,
no wallet** for a real match on Sepolia from a throwaway wallet, gas included · Verify a finished match without a
wallet: [replay of match 5](https://dmitriytopka.github.io/manifest-game/?replay=5) · Judges:
[JUDGE_QUICKSTART.md](JUDGE_QUICKSTART.md) · Video: [2:28 on YouTube](https://youtu.be/sNQ5-q9Tc7M) · Contract, source
verified on Blockscout and Sourcify:
[`0x9AD4...e49E`](https://eth-sepolia.blockscout.com/address/0x9AD4F05e9Bc53829FE6b74d4A2A3a552e3c0e49E?tab=contract)

> This project is not audited, endorsed or operated by Zama. Use at your own risk.

Manifest is a two-player smuggling game where your cargo is encrypted onchain. Customs can stop you and search the ship.
If they wave you through, nobody ever learns what you carried. Not your opponent, not the block explorer, not us. Solo
and the duel against the house bot run from the browser alone: no wallet to install, no tokens to find, a throwaway key
funded with test gas in a few seconds. Your own wallet comes in when you play a friend or stake cUSDT.

You can play a friend over a day, one move at a time, or play solo against a customs bot whose decisions are themselves
computed under encryption. **Duel the house bot, no wallet** puts you in the other chair too: roles swap every round,
the house bot smuggles every other round, and you decide whether to search a ship whose crates neither you nor the page
can see. The bot opens its own crates with its own throwaway key through Zama's relayer, like any player
([web/src/house.ts](web/src/house.ts)).

How you win: six rounds. In a duel the roles swap every round; solo, you smuggle all six rounds and the bot is customs.
Every unit you declare costs one chip of duty, so you want to declare less than you carry. If customs searches you and
you lied, the cargo burns and you pay a 6-chip fine. If you told the truth, customs pays you 4. After six rounds, chips
plus the cargo you got through decide the match.

## The six judging criteria, with something to check for each

| Criterion              | The number                                                                                                                                                     | Check it here                                                                                                                                                                             |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Gameplay and UX        | no simple strategy wins more than 53% of 10,000 simulated matches; a solo match takes 7 minutes, no wallet needed                                              | [sim/README.md](sim/README.md), `python3 sim/balance.py`; [docs/runs/sepolia-3.json](docs/runs/sepolia-3.json)                                                                            |
| Confidentiality design | 0 cargo values made public in a full match; a passed ship is never opened                                                                                      | [What is encrypted](#what-is-encrypted-and-what-is-public), [replay of match 5](https://dmitriytopka.github.io/manifest-game/?replay=5)                                                   |
| Fairness               | crates drawn with `FHE.randEuint8(4)` in the tx that starts the round; every outcome re-checkable                                                              | [Check a round yourself](#fairness-check-a-round-yourself), **Verify** button on the replay page                                                                                          |
| Functionality          | full matches on Sepolia: solo match 5 played from the no-wallet mode, solo match 3, a staked duel (100 cUSDT each, 800 -> 900), match 18 against the house bot | [final tx of match 5](https://sepolia.etherscan.io/tx/0x21ae216ff464971e41bb14204d409bfafa23ffa8ed739231ff1adc4d1b5107b1), [docs/runs/sepolia-duel-1.json](docs/runs/sepolia-duel-1.json) |
| Demo quality           | 3-minute video in the author's own voice, a full match played on Sepolia                                                                                       | [2:28 video on YouTube](https://youtu.be/sNQ5-q9Tc7M)                                                                                                                                     |
| Code quality           | 34 tests, 98.5% of statements and 100% of functions covered, CI on every push; heaviest game move 2.2% of the HCU limit                                        | [test/Manifest.ts](test/Manifest.ts), `npm test`, `npm run coverage`; [Numbers](#numbers)                                                                                                 |

## What breaks if the state were public

If the crates were readable, customs would inspect only the liars and wave everyone else through. Lying would never pay,
so nobody would lie, and the game would turn into arithmetic.

Commit-reveal does not save it either. A commit always ends with a reveal, and the whole point here is that a ship that
passes is never opened. In Manifest a passed cargo goes into an encrypted score and stays there. Even at the end only
one bit is published: who won.

Some games open hidden hands at the end of a round, or open everything after the match for an audit. Manifest never does
that. The score is compared under encryption, so a cargo that got through stays unknown after the match too.

What a search does reveal: one fact, honest or caught. A catch tells everyone the ship carried more than it declared. It
never tells anyone how much. That bit is the whole point of an inspection, and it is the only cargo information that
ever leaves the ciphertext.

## A round

1. The contract fills four crates with 0 to 3 units each using `FHE.randEuint8(4)` inside the transaction that starts
   the round. Only the smuggler is allowed to decrypt them.
2. The smuggler declares a number from 0 to 12 and pays that much duty to customs, in public chips.
3. Customs waves the ship through or inspects it.
4. **Waved through:** the cargo is added to the smuggler's encrypted score. Nothing is decrypted.
5. **Inspected:** the contract compares the encrypted sum with the declaration and publishes one code. Honest means
   customs pays 4 chips for the delay. Lying means the cargo is confiscated and the smuggler pays a 6-chip fine.
6. In a duel the roles swap every round. After 6 rounds, chips plus hidden cargo decide the match. The two totals are
   compared under encryption and only the result is decrypted.

Solo mode: customs is a bot. It inspects when `FHE.randEuint8(16) < k[D]`, where `k` depends only on the public
declaration `D`. The coin is encrypted, so the smuggler cannot see the decision coming, and the bot never reads anyone's
crates. The odds are public and the game shows them before you sign: a declaration of 0 is searched 75% of the time, a
declaration of 7 only 6%. Declaring low is cheap and risky, and that is the choice you make every round.

## What is encrypted and what is public

| Data                                 | Who can read it                         | Ever made public                           |
| ------------------------------------ | --------------------------------------- | ------------------------------------------ |
| The four crates of a round           | the smuggler of that round              | never                                      |
| Cargo that got through, per player   | that player only                        | never                                      |
| The bot's inspection coin            | nobody                                  | only as part of the round code             |
| Round code: passed / honest / caught | everyone, after a KMS-signed decryption | yes, one per bot round or human inspection |
| Final result: who won                | everyone                                | yes, once                                  |
| Declarations, duty, fines, chips     | everyone                                | public by design                           |

Read access is per handle. A player's access to round 1 crates gives nothing on round 2, which belongs to the other
player. There is a test for exactly that.

## Fairness: check a round yourself

1. Open `/?replay=<match>` on the demo site. No wallet needed. It rebuilds the match from contract events.
2. Press **Verify** on any round. The page asks Zama's relayer to decrypt that round's public handle again and checks
   the value against the outcome the contract recorded.
3. Follow the transaction links. The crates were drawn with `FHE.randEuint8` in the transaction that started the round,
   before the smuggler could act. The outcome was accepted only after `FHE.checkSignatures` verified the KMS signatures.

A proof cannot be replayed. The pending handle is tied to one game and one phase, and the phase moves on as soon as the
proof is used. Tests cover a second submission, a proof from an older round, a proof from another game and a forged
cleartext.

## Zama Protocol pieces used

| Piece                                                 | Where                                  | Why                                                   |
| ----------------------------------------------------- | -------------------------------------- | ----------------------------------------------------- |
| `FHE.randEuint8(4)`                                   | `_startRound`                          | crates that nobody can predict or reroll              |
| `FHE.randEuint8(16)` + `FHE.lt`                       | `declare` in solo mode                 | the bot's hidden coin                                 |
| `FHE.gt`, `FHE.and`, `FHE.select`, `FHE.add`          | `_inspect`, `_requestFinal`            | settle a round and the match without decrypting cargo |
| `FHE.allow`, `FHE.allowThis`                          | every new handle                       | only the smuggler reads the crates                    |
| User decryption (EIP-712)                             | web client, `@zama-fhe/sdk`            | the player opens their own crates in the browser      |
| `FHE.makePubliclyDecryptable` + `FHE.checkSignatures` | `_inspect`, `resolveRound`, `finalize` | one signed fact per inspection, verified onchain      |
| ERC-7984 (`confidentialTransferFrom`, cUSDT mock)     | `createStakedGame`, `joinGame`         | duel stakes whose escrow amounts stay encrypted       |
| `FHE.min`, `FHE.sub` on `euint64`                     | `_settleStakes`                        | pay out only the matched part of the two escrows      |

## Numbers

- Full solo match on Sepolia: 6 rounds and final in 160 s, run log in
  [docs/runs/sepolia-3.json](docs/runs/sepolia-3.json).
- Opening your crates (user decryption): about 5 to 6 s. Opening a seal (public decryption): about 4 s (3.7 to 3.9 s
  measured with the Verify button). Final comparison: about 8.5 s.
- Full staked duel between two players on Sepolia: 6 rounds, 100 cUSDT each, the winner went from 800 to 900 and the
  loser from 200 to 100. Every event of the match with its tx in
  [docs/runs/sepolia-duel-1.json](docs/runs/sepolia-duel-1.json).
- Heaviest game move: 444,096 HCU, 2.2% of the 20M per-transaction limit. Heaviest transaction overall is the stake
  payout on a timeout claim: 1,715,064 HCU, 8.6%.
- 34 tests on the FHEVM mock, CI on every push.
- Balance: fines and bonus were tuned with a counterfactual-regret solver (20,000 iterations) and 10,000 simulated
  matches. Against the equilibrium, no simple strategy (always honest, always lie, always inspect, never inspect) wins
  more than 53% of matches. The bot's odds come from the same solver.

## Architecture

```
browser (Vite, ethers, @zama-fhe/sdk)
  ├─ declare / customs / resolve  ──>  Manifest.sol on Sepolia
  ├─ user decrypt (own crates)    ──>  Zama relayer  ──>  KMS
  └─ public decrypt + signatures  ──>  Zama relayer  ──>  KMS  ──>  resolveRound(proof)

Manifest.sol
  createGame / joinGame -> _startRound (randEuint8 x4, allow smuggler)
  declare -> (solo) encrypted coin -> _inspect -> makePubliclyDecryptable(code)
  customs -> pass: cargo += load under encryption | inspect: _inspect
  resolveRound(cleartexts, proof) -> checkSignatures -> chips -> next round
  after round 6: _requestFinal (encrypted totals compared) -> finalize(proof)
```

## Run it

```bash
npm ci
npx hardhat test            # 34 tests on the FHEVM mock
cd web && npm ci && npm run dev
```

Sepolia: put a test mnemonic in a local file, then `MANIFEST_SECRETS=path ./scripts/sep.sh deploy` and
`./scripts/sep.sh manifest:solo`. The script never prints the key. A staked duel between accounts 0 and 1 of the same
seed: `./scripts/sep.sh manifest:duel --stake 100` (it mints test USDT, wraps it into cUSDT and plays; after a network
error, rerun with `--game <id>` to continue the same match).

## Stakes

A duel can carry a stake in the confidential cUSDT mock from Zama's testnet token registry. Each player makes the game
contract an ERC-7984 operator, and the stake is pulled when the duel is created and joined.

An ERC-7984 transfer does not revert on a short balance, it moves 0. So the contract keeps the encrypted amount that
actually arrived for each player and pays out from that: the winner gets their own escrow plus `min(escrow0, escrow1)`,
the loser gets back whatever they put in above that. A player who locked nothing cannot win the other's stake. A tie
refunds both, and the creator can cancel a duel nobody joined.

In the web client: "Get 200 test cUSDT" mints the public USDT mock, approves (resetting a non-zero allowance to 0 first,
as real USDT requires) and wraps it. Before a staked challenge or join, the client decrypts the player's own balance and
refuses a stake the player cannot cover, so nobody locks 0 by accident, then grants the operator role for 7 days. A
waiting creator can call the duel off and get the stake back, and if a player misses the move deadline, the opponent can
claim the match with both stakes.

## Known limitations

- The stake amount itself is public, only the escrow balances are encrypted.
- The bot only plays customs. A bot smuggler is not built.
- A player's chips can go below zero. The final comparison still works, but it looks odd and the numbers may change
  after more playtests.
- Public Sepolia RPCs lag. The client pins reads to the block of its last transaction and retries, so a move can take a
  few extra seconds.
- Not audited. Testnet only.

## How this was built

Game design and every decision about what to build are mine (Dima, solo). The code, tests and balance simulation were
written with Claude, an AI coding agent, and checked by me in the browser and on Sepolia. The simulation is in
[sim/](sim/).

## License

BSD-3-Clause-Clear, from the FHEVM Hardhat template.
