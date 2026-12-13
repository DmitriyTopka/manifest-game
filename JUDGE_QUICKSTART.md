# Judge quickstart: Manifest in 5 minutes

Everything below works on Sepolia. None of the steps need a wallet.

## 1. See a finished match (1 minute, no wallet)

Open [https://dmitriytopka.github.io/manifest-game/?replay=5](https://dmitriytopka.github.io/manifest-game/?replay=5).

You will see a 6-round match against the customs bot, rebuilt from contract events: four ships waved through, one
caught. Three numbers on top:

- **0** cargo values ever made public
- **7** public decryptions, each one a round code (passed, honest, caught) or the winner
- **5** ships waved through and never opened

## 2. Check a round yourself (1 minute, no wallet)

On the same page press **Verify** on any round. The page asks Zama's relayer to decrypt that round's public handle again
and compares the value with the outcome the contract stored. You should see `Matches` and the time it took, usually 3 to
5 seconds.

Want to go deeper? Each row links to the declaration transaction on Etherscan. The `RevealRequested` event in that
transaction carries the handle you just verified.

## 3. Play a round (3 minutes, no wallet)

1. Open the site and press **Play now, no wallet**. The page makes a throwaway key in your browser and tops it up with a
   little Sepolia test ETH from a drip wallet (a match costs about 0.00002 ETH). It is a real match on the same
   contract, the same transactions as with MetaMask. Prefer your own wallet? Use the link under the button. Solo, you
   smuggle all six rounds and the bot is customs.
2. Press **Open my crates**. The wallet signs once. Nothing is sent onchain, and only your wallet can read the four
   numbers.
3. Move the slider. Declare the truth, or declare less and hope customs waves you through. The page shows the duty and
   how much you are hiding.
4. Press **Sign the manifest**. The bot decides with an encrypted coin, the seal is opened and a stamp appears: WAVED
   THROUGH, HONEST or CAUGHT. About 40 seconds in total, most of it waiting for blocks and for the KMS signature.

Want to sit at customs? Press **Duel the house bot, no wallet** instead. Roles swap every round. When the house bot
smuggles, you see its declaration and the duty it paid, and nothing else. Wave it through or inspect. A duel takes about
5 minutes, because both seats move onchain ([match 18](https://dmitriytopka.github.io/manifest-game/?replay=18) was
played this way).

Things worth checking while you play:

- Open the game contract on Etherscan after a waved-through round. You will find your declaration and a round code of 0.
  You will not find your cargo anywhere.
- The bot cannot cheat with your crates: its decision is computed from `FHE.randEuint8(16)` and your public declaration
  only (`declare` in `contracts/Manifest.sol`).
- After the last round the totals are compared under encryption. Only the winner is decrypted.

## 4. Code (optional)

```bash
npm ci && npx hardhat test   # 34 tests, about 5 seconds
```

The tests that matter most for confidentiality and fairness:

- `read access from round 0 does not carry over to the opponent's round 1 crates`
- `a waved-through round makes nothing publicly decryptable`
- `an old round's proof is rejected in a later round`
- `a forged cleartext with a real proof is rejected`
- `duel: roles alternate, 6 rounds, the final compares hidden totals correctly`
- `a player with a short balance locks 0 and cannot win the other's stake`

Contract used by the web client and by match 5:
[`0x9AD4F05e9Bc53829FE6b74d4A2A3a552e3c0e49E`](https://sepolia.etherscan.io/address/0x9AD4F05e9Bc53829FE6b74d4A2A3a552e3c0e49E),
source verified on
[Blockscout](https://eth-sepolia.blockscout.com/address/0x9AD4F05e9Bc53829FE6b74d4A2A3a552e3c0e49E?tab=contract) and
Sourcify on Sepolia, with staked duels; a full duel log is in
[docs/runs/sepolia-duel-1.json](docs/runs/sepolia-duel-1.json). The first deployment,
[`0xe6408a6860Ef8E93691ab323276389B01e1f79F7`](https://sepolia.etherscan.io/address/0xe6408a6860Ef8E93691ab323276389B01e1f79F7),
holds solo match 3 (open its replay with `?replay=3&v1`).

This project is not audited, endorsed or operated by Zama. Use at your own risk.
