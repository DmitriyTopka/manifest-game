# Judge quickstart: Manifest in 5 minutes

Everything below works on Sepolia. Steps 1 and 2 need no wallet.

## 1. See a finished match (1 minute, no wallet)

Open
[https://dmitriytopka.github.io/manifest-game/?replay=3&v1](https://dmitriytopka.github.io/manifest-game/?replay=3&v1)
(`&v1` selects the first deployment, where that match was played).

You will see a 6-round match against the customs bot, rebuilt from contract events. Three numbers on top:

- **0** cargo values ever made public
- **7** public decryptions, each one a round code (passed, honest, caught) or the winner
- **5** ships waved through and never opened

## 2. Check a round yourself (1 minute, no wallet)

On the same page press **Verify** on any round. The page asks Zama's relayer to decrypt that round's public handle again
and compares the value with the outcome the contract stored. You should see `Matches` and the time it took, usually 3 to
5 seconds.

Want to go deeper? Each row links to the declaration transaction on Etherscan. The `RevealRequested` event in that
transaction carries the handle you just verified.

## 3. Play a round (3 minutes, wallet on Sepolia)

You need a wallet on Sepolia with a little test ETH. Gas on Sepolia is a few wei, so 0.001 ETH covers many matches.

1. Open the site and press **Play against customs**. One transaction.
2. Press **Open my crates**. Your wallet asks for one signature. Nothing is sent onchain, and only your wallet can read
   the four numbers.
3. Move the slider. Declare the truth, or declare less and hope customs waves you through. The page shows the duty and
   how much you are hiding.
4. Press **Sign the manifest**. The bot decides with an encrypted coin, the seal is opened and a stamp appears: WAVED
   THROUGH, HONEST or CAUGHT. About 40 seconds in total, most of it waiting for blocks and for the KMS signature.

Things worth checking while you play:

- Open the game contract on Etherscan after a waved-through round. You will find your declaration and a round code of 0.
  You will not find your cargo anywhere.
- The bot cannot cheat with your crates: its decision is computed from `FHE.randEuint8(16)` and your public declaration
  only (`declare` in `contracts/Manifest.sol`).
- After the last round the totals are compared under encryption. Only the winner is decrypted.

## 4. Code (optional)

```bash
npm ci && npx hardhat test   # 28 tests, about 5 seconds
```

The tests that matter most for confidentiality and fairness:

- `read access from round 0 does not carry over to the opponent's round 1 crates`
- `a waved-through round makes nothing publicly decryptable`
- `an old round's proof is rejected in a later round`
- `a forged cleartext with a real proof is rejected`
- `duel: roles alternate, 6 rounds, the final compares hidden totals correctly`
- `a player with a short balance locks 0 and cannot win the other's stake`

Contract:
[`0xe6408a6860Ef8E93691ab323276389B01e1f79F7`](https://sepolia.etherscan.io/address/0xe6408a6860Ef8E93691ab323276389B01e1f79F7)
on Sepolia (solo match 3, opened with `&v1`). Current contract with staked duels, also used by the web client:
[`0x9AD4F05e9Bc53829FE6b74d4A2A3a552e3c0e49E`](https://sepolia.etherscan.io/address/0x9AD4F05e9Bc53829FE6b74d4A2A3a552e3c0e49E),
full match log in [docs/runs/sepolia-duel-1.json](docs/runs/sepolia-duel-1.json).

This project is not audited, endorsed or operated by Zama. Use at your own risk.
