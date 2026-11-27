/* eslint-disable @typescript-eslint/no-explicit-any */
import { FhevmType } from "@fhevm/hardhat-plugin";
import { task } from "hardhat/config";
import type { TaskArguments } from "hardhat/types";
import fs from "fs";
import path from "path";

/**
 * Plays a full 6-round duel between two accounts of the same test seed (index 0 and 1) with a stake
 * in the confidential cUSDT mock (ERC-7984), and writes every tx hash and both balances before and after
 * to docs/runs/<network>-duel-<gameId>.json. Test tokens come from the public mint of the underlying mock.
 *
 * Example: ./scripts/sep.sh manifest:duel --stake 100
 */
task("manifest:duel", "Play a full staked duel between two test accounts")
  .addOptionalParam("address", "Manifest contract address (defaults to hardhat-deploy record)")
  .addOptionalParam("stake", "Stake per player in whole cUSDT", "100")
  .addOptionalParam("game", "Resume this duel id instead of starting a new one")
  .setAction(async function (args: TaskArguments, hre) {
    const { ethers, deployments, fhevm, network } = hre;
    await fhevm.initializeCLIApi();

    const address: string = args.address ?? (await deployments.get("Manifest")).address;
    const [alice, bob] = await ethers.getSigners();
    const players = [alice, bob];
    // Load-balanced public RPCs can hand out a stale nonce right after a mined tx, so nonces are counted
    // locally. The plain signers are still used for EIP-712 user-decrypt signatures.
    const tx = [new ethers.NonceManager(alice), new ethers.NonceManager(bob)];
    const game = await ethers.getContractAt("Manifest", address);
    const tokenAddr = await game.stakeToken();
    const token = await ethers.getContractAt(
      [
        "function underlying() view returns (address)",
        "function wrap(address to, uint256 amount) returns (bytes32)",
        "function setOperator(address operator, uint48 until)",
        "function confidentialBalanceOf(address) view returns (bytes32)",
      ],
      tokenAddr,
    );
    const usdt = await ethers.getContractAt(
      [
        "function mint(address to, uint256 amount)",
        "function approve(address spender, uint256 amount) returns (bool)",
        "function allowance(address owner, address spender) view returns (uint256)",
      ],
      await token.underlying(),
    );
    const decimals = 6n;
    const stake = BigInt(args.stake) * 10n ** decimals;

    const log: Record<string, unknown>[] = [];
    async function retry<T>(fn: () => Promise<T>, label: string, tries = 20, waitMs = 3000): Promise<T> {
      for (let i = 1; ; i++) {
        try {
          return await fn();
        } catch (e) {
          if (i >= tries) throw e;
          console.log(`  ${label}: retry ${i} (${(e as Error).message.slice(0, 80)})`);
          await new Promise((r) => setTimeout(r, waitMs));
        }
      }
    }
    const t0 = Date.now();
    const stamp = () => ((Date.now() - t0) / 1000).toFixed(1);
    let at = 0;
    const pin = () => (at ? { blockTag: at } : {});
    // Gas estimation can land on a node that has not seen our last block yet and revert on a stale phase,
    // so a failed send is rebuilt from scratch, not re-awaited.
    const sent = async (make: () => Promise<{ wait: () => Promise<unknown>; hash: string }>) => {
      const tx = await retry(make, "send", 6, 5000);
      const rc = (await tx.wait()) as { blockNumber: number };
      at = Math.max(at, rc.blockNumber);
      return tx;
    };
    async function balance(who: (typeof players)[number]) {
      const h = await retry(() => token.confidentialBalanceOf(who.address, pin()), "read");
      if (h === ethers.ZeroHash) return 0n;
      return BigInt(await retry(() => fhevm.userDecryptEuint(FhevmType.euint64, h, tokenAddr, who), "user decrypt"));
    }
    const fmt = (v: bigint) => `${Number(v) / 1e6} cUSDT`;
    // The log is rewritten after every step, so a crashed run still leaves its tx hashes behind.
    function save(gameId: bigint, before: bigint[], after?: bigint[], result?: string) {
      const outDir = path.join(__dirname, "..", "docs", "runs");
      fs.mkdirSync(outDir, { recursive: true });
      const file = path.join(outDir, `${network.name}-duel-${gameId}.json`);
      const data = {
        network: network.name,
        contract: address,
        stakeToken: tokenAddr,
        gameId: Number(gameId),
        players: [alice.address, bob.address],
        stakePerPlayer: fmt(stake),
        balancesBefore: before.map(fmt),
        balancesAfter: after ? after.map(fmt) : null,
        result: result ?? "in progress",
        totalSeconds: Number(stamp()),
        log,
      };
      fs.writeFileSync(file, JSON.stringify(data, null, 2));
      if (result) console.log(`saved ${file}`);
    }

    // Gas for the second test account, from the first (Sepolia ETH from a faucet, nothing bought).
    if ((await ethers.provider.getBalance(bob.address)) < ethers.parseEther("0.002")) {
      const gasTx = await sent(() => tx[0].sendTransaction({ to: bob.address, value: ethers.parseEther("0.0025") }));
      log.push({ step: "gas for player 2", tx: gasTx.hash });
    }

    const Phase = { Lobby: 1, Declare: 2, Customs: 3, Reveal: 4, FinalReveal: 5, Over: 6 };
    let gameId: bigint;
    let before: bigint[];
    if (!args.game) {
      for (const w of players) {
        const amount = stake * 2n;
        const s = tx[players.indexOf(w)];
        const m = await sent(() => (usdt.connect(s) as any).mint(w.address, amount));
        // The USDT mock behaves like real USDT: approve from one non-zero allowance to another reverts.
        const allowed: bigint = await retry(() => (usdt as any).allowance(w.address, tokenAddr, pin()), "read");
        let a = { hash: "allowance already set" };
        if (allowed < amount) {
          if (allowed > 0n) await sent(() => (usdt.connect(s) as any).approve(tokenAddr, 0));
          a = await sent(() => (usdt.connect(s) as any).approve(tokenAddr, amount));
        }
        const wr = await sent(() => (token.connect(s) as any).wrap(w.address, amount));
        const op = await sent(() =>
          (token.connect(s) as any).setOperator(address, Math.floor(Date.now() / 1000) + 86400),
        );
        log.push({
          step: "test tokens",
          player: w.address,
          mint: m.hash,
          approve: a.hash,
          wrap: wr.hash,
          setOperator: op.hash,
        });
      }
      before = [await balance(alice), await balance(bob)];
      const createTx = await sent(() => game.connect(tx[0]).createStakedGame(bob.address, 3600, stake));
      gameId = await retry(() => game.gameCount(pin()), "read");
      log.push({ step: "createStakedGame", tx: createTx.hash, stake: fmt(stake) });
    } else {
      // Resume a match that a crashed run left half-played. Balances before = now + the stake already locked.
      gameId = BigInt(args.game);
      const g = await retry(() => game.getGame(gameId), "read");
      const locked = [stake, Number(g.phase) >= Phase.Declare ? stake : 0n];
      before = [(await balance(alice)) + locked[0], (await balance(bob)) + locked[1]];
      log.push({ step: "resumed", gameId: Number(gameId), phase: Number(g.phase), round: Number(g.round) + 1 });
    }
    console.log(`[${stamp()}s] duel ${gameId}; balances before the match: ${fmt(before[0])} / ${fmt(before[1])}`);
    save(gameId, before);

    // Play by phase, so a rerun with --game continues from wherever the chain is.
    for (;;) {
      const g = await retry(() => game.getGame(gameId, pin()), "read");
      const phase = Number(g.phase);
      if (phase === Phase.Over) break;
      if (phase === Phase.Lobby) {
        const joinTx = await sent(() => game.connect(tx[1]).joinGame(gameId));
        log.push({ step: "joinGame", tx: joinTx.hash });
        console.log(`[${stamp()}s] joined, tx ${joinTx.hash}`);
      } else if (phase === Phase.Declare) {
        const si = Number(await retry(() => game.smugglerIndex(gameId, pin()), "read"));
        const loadHandle = await retry(() => game.getLoad(gameId, pin()), "read");
        const load = Number(
          await retry(() => fhevm.userDecryptEuint(FhevmType.euint8, loadHandle, address, players[si]), "user decrypt"),
        );
        const declared = load >= 7 && si === 1 ? load - 3 : load; // player 2 shaves big loads
        const declTx = await sent(() => game.connect(tx[si]).declare(gameId, declared));
        log.push({ step: "declare", round: Number(g.round) + 1, smuggler: si, declared, tx: declTx.hash });
        console.log(`[${stamp()}s] round ${Number(g.round) + 1}: P${si + 1} declares ${declared}`);
      } else if (phase === Phase.Customs) {
        const si = Number(await retry(() => game.smugglerIndex(gameId, pin()), "read"));
        const inspect = Number(g.declared) >= 6; // customs gets suspicious about big declarations
        const custTx = await sent(() => game.connect(tx[1 - si]).customs(gameId, inspect));
        log.push({ step: "customs", round: Number(g.round) + 1, inspect, tx: custTx.hash });
        const after = await retry(() => game.getGame(gameId, pin()), "read");
        if (!inspect) {
          log.push({
            step: "outcome",
            round: Number(g.round) + 1,
            outcome: "waved through, nothing revealed",
            chips: [Number(after.chips0), Number(after.chips1)],
          });
        }
        console.log(
          `[${stamp()}s]   customs ${inspect ? "inspects" : "waves through"}; chips ${after.chips0}:${after.chips1}`,
        );
      } else if (phase === Phase.Reveal) {
        const pending = await retry(() => game.getPending(gameId, pin()), "read");
        const res = await retry(() => fhevm.publicDecrypt([pending]), "public decrypt");
        const outcome = Number(res.clearValues[pending as `0x${string}`]);
        const rTx = await sent(() =>
          game.connect(tx[0]).resolveRound(gameId, res.abiEncodedClearValues, res.decryptionProof),
        );
        const after = await retry(() => game.getGame(gameId, pin()), "read");
        const label = ["passed", "inspected, honest", "inspected, caught"][outcome];
        log.push({
          step: "outcome",
          round: Number(g.round) + 1,
          outcome: label,
          tx: rTx.hash,
          chips: [Number(after.chips0), Number(after.chips1)],
        });
        console.log(`[${stamp()}s]   ${label}; chips ${after.chips0}:${after.chips1}`);
      } else if (phase === Phase.FinalReveal) {
        const finalHandle = await retry(() => game.getPending(gameId, pin()), "read");
        const fin = await retry(() => fhevm.publicDecrypt([finalHandle]), "final decrypt");
        const finTx = await sent(() =>
          game.connect(tx[0]).finalize(gameId, fin.abiEncodedClearValues, fin.decryptionProof),
        );
        log.push({ step: "finalize", tx: finTx.hash });
      }
      save(gameId, before);
    }

    const over = await retry(() => game.getGame(gameId, pin()), "read");
    const result = over.tie ? "tie" : over.winner === alice.address ? "player 1 wins" : "player 2 wins";
    const after = [await balance(alice), await balance(bob)];
    console.log(`[${stamp()}s] final: ${result}; balances after: ${fmt(after[0])} / ${fmt(after[1])}`);
    save(gameId, before, after, result);
  });
