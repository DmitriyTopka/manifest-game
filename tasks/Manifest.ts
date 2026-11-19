import { FhevmType } from "@fhevm/hardhat-plugin";
import { task } from "hardhat/config";
import type { TaskArguments } from "hardhat/types";
import fs from "fs";
import path from "path";

/**
 * Plays a full solo match against the encrypted customs bot on the selected network
 * and writes every transaction hash and decryption latency to docs/runs/<network>-<gameId>.json.
 *
 * Example: ./scripts/sep.sh manifest:solo --address 0x...
 */
task("manifest:solo", "Play a full 6-round solo match against the customs bot")
  .addOptionalParam("address", "Manifest contract address (defaults to hardhat-deploy record)")
  .addOptionalParam("strategy", "honest | shave (declare 2 less on big loads)", "shave")
  .setAction(async function (args: TaskArguments, hre) {
    const { ethers, deployments, fhevm, network } = hre;
    await fhevm.initializeCLIApi();

    const address: string = args.address ?? (await deployments.get("Manifest")).address;
    const [player] = await ethers.getSigners();
    const game = await ethers.getContractAt("Manifest", address);

    const log: Record<string, unknown>[] = [];
    // The relayer checks ACL against its own view of the chain, which can lag a few blocks behind ours.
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

    // Public RPCs are load-balanced: a read right after a tx can hit a node that is a block behind.
    // Every read is pinned to the block of our last receipt and retried until that node has it.
    let at = 0;
    const pin = () => ({ blockTag: at });
    const sent = async (txp: Promise<{ wait: () => Promise<unknown>; hash: string }>) => {
      const tx = await txp;
      const rc = (await tx.wait()) as { blockNumber: number };
      at = rc.blockNumber;
      return tx;
    };

    const createTx = await sent(game.connect(player).createGame(ethers.ZeroAddress, 0));
    const gameId = await retry(() => game.gameCount(pin()), "read");
    console.log(`[${stamp()}s] game ${gameId} created, tx ${createTx.hash}`);
    log.push({ step: "createGame", tx: createTx.hash });

    for (let round = 0; round < 6; round++) {
      const loadHandle = await retry(() => game.getLoad(gameId, pin()), "read");
      const u0 = Date.now();
      const load = Number(
        await retry(() => fhevm.userDecryptEuint(FhevmType.euint8, loadHandle, address, player), "user decrypt"),
      );
      const userDecryptMs = Date.now() - u0;

      const declared = args.strategy === "honest" || load < 7 ? load : load - 2;
      const declTx = await sent(game.connect(player).declare(gameId, declared));

      const pending = await retry(() => game.getPending(gameId, pin()), "read");
      const p0 = Date.now();
      const res = await retry(() => fhevm.publicDecrypt([pending]), "public decrypt");
      const publicDecryptMs = Date.now() - p0;
      const outcome = Number(res.clearValues[pending as `0x${string}`]);

      const resolveTx = await sent(game.resolveRound(gameId, res.abiEncodedClearValues, res.decryptionProof));
      const g = await retry(() => game.getGame(gameId, pin()), "read");
      const label = ["passed", "inspected, honest", "inspected, caught"][outcome];
      console.log(
        `[${stamp()}s] round ${round + 1}: load ${load}, declared ${declared}, ${label}; chips ${g.chips0}:${g.chips1}; ` +
          `user decrypt ${userDecryptMs} ms, public decrypt ${publicDecryptMs} ms`,
      );
      log.push({
        step: "round",
        round: round + 1,
        declared,
        outcome: label,
        declareTx: declTx.hash,
        resolveTx: resolveTx.hash,
        userDecryptMs,
        publicDecryptMs,
        chips: [Number(g.chips0), Number(g.chips1)],
      });
    }

    const finalHandle = await retry(() => game.getPending(gameId, pin()), "read");
    const f0 = Date.now();
    const fin = await retry(() => fhevm.publicDecrypt([finalHandle]), "final decrypt");
    const finalDecryptMs = Date.now() - f0;
    const finTx = await sent(game.finalize(gameId, fin.abiEncodedClearValues, fin.decryptionProof));
    const over = await retry(() => game.getGame(gameId, pin()), "read");
    const result = over.tie ? "tie" : over.winner === player.address ? "smuggler (player) wins" : "customs bot wins";
    console.log(`[${stamp()}s] final: ${result}, tx ${finTx.hash}, public decrypt ${finalDecryptMs} ms`);
    log.push({ step: "finalize", tx: finTx.hash, result, finalDecryptMs });

    const outDir = path.join(__dirname, "..", "docs", "runs");
    fs.mkdirSync(outDir, { recursive: true });
    const file = path.join(outDir, `${network.name}-${gameId}.json`);
    fs.writeFileSync(
      file,
      JSON.stringify(
        { network: network.name, contract: address, gameId: Number(gameId), totalSeconds: Number(stamp()), log },
        null,
        2,
      ),
    );
    console.log(`saved ${file}`);
  });
