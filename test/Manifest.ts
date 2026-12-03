import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import { FhevmType } from "@fhevm/hardhat-plugin";
import { expect } from "chai";
import { ethers, fhevm } from "hardhat";
import { Manifest, Manifest__factory, StakeTokenMock, StakeTokenMock__factory } from "../types";

// Phases, mirrored from the contract enum.
const Phase = { None: 0, Lobby: 1, Declare: 2, Customs: 3, Reveal: 4, FinalReveal: 5, Over: 6 } as const;
const OUTCOME = { PASSED: 0, HONEST: 1, CAUGHT: 2 } as const;
const FINE = 6;
const BONUS = 4;
const HCU_LIMIT = 20_000_000;

type Signers = { alice: HardhatEthersSigner; bob: HardhatEthersSigner; eve: HardhatEthersSigner };

describe("Manifest", function () {
  let s: Signers;
  let game: Manifest;
  let addr: string;
  let token: StakeTokenMock;
  let tokenAddr: string;

  before(async function () {
    const all = await ethers.getSigners();
    s = { alice: all[1], bob: all[2], eve: all[3] };
  });

  beforeEach(async function () {
    if (!fhevm.isMock) {
      console.warn("This test suite runs on the FHEVM mock only");
      this.skip();
    }
    const tf = (await ethers.getContractFactory("StakeTokenMock")) as StakeTokenMock__factory;
    token = (await tf.deploy()) as StakeTokenMock;
    tokenAddr = await token.getAddress();
    const factory = (await ethers.getContractFactory("Manifest")) as Manifest__factory;
    game = (await factory.deploy(tokenAddr)) as Manifest;
    addr = await game.getAddress();
  });

  // ---------------------------------------------------------------- helpers

  async function newSolo(player = s.alice) {
    await (await game.connect(player).createGame(ethers.ZeroAddress, 0)).wait();
    return await game.gameCount();
  }

  async function newDuel(timeout = 600) {
    await (await game.connect(s.alice).createGame(s.bob.address, timeout)).wait();
    const id = await game.gameCount();
    await (await game.connect(s.bob).joinGame(id)).wait();
    return id;
  }

  async function readLoad(id: bigint, who: HardhatEthersSigner) {
    const handle = await game.getLoad(id);
    return Number(await fhevm.userDecryptEuint(FhevmType.euint8, handle, addr, who));
  }

  async function readCrates(id: bigint, who: HardhatEthersSigner) {
    const handles = await game.getCrates(id);
    const out: number[] = [];
    for (const h of handles) out.push(Number(await fhevm.userDecryptEuint(FhevmType.euint8, h, addr, who)));
    return out;
  }

  async function reveal(id: bigint) {
    const handle = await game.getPending(id);
    const res = await fhevm.publicDecrypt([handle]);
    return {
      handle,
      cleartexts: res.abiEncodedClearValues,
      proof: res.decryptionProof,
      value: Number(res.clearValues[handle as `0x${string}`]),
    };
  }

  async function resolve(id: bigint) {
    const r = await reveal(id);
    await (await game.resolveRound(id, r.cleartexts, r.proof)).wait();
    return r.value;
  }

  async function finish(id: bigint) {
    const r = await reveal(id);
    await (await game.finalize(id, r.cleartexts, r.proof)).wait();
    return r.value;
  }

  async function hcu(txPromise: Promise<{ wait: () => Promise<unknown> }>) {
    const tx = await txPromise;
    const receipt = (await tx.wait()) as Parameters<typeof fhevm.computeTransactionHCU>[0];
    return fhevm.computeTransactionHCU(receipt);
  }

  // ---------------------------------------------------------------- setup

  describe("setup", function () {
    it("solo game starts right away with 30 chips each and round 0", async function () {
      const id = await newSolo();
      const g = await game.getGame(id);
      expect(g.vsBot).to.eq(true);
      expect(g.phase).to.eq(Phase.Declare);
      expect(g.round).to.eq(0);
      expect(g.chips0).to.eq(30);
      expect(g.chips1).to.eq(30);
    });

    it("duel waits in the lobby until the invited player joins", async function () {
      await (await game.connect(s.alice).createGame(s.bob.address, 0)).wait();
      const id = await game.gameCount();
      expect((await game.getGame(id)).phase).to.eq(Phase.Lobby);
      await expect(game.connect(s.eve).joinGame(id)).to.be.revertedWithCustomError(game, "NotYourTurn");
      await (await game.connect(s.bob).joinGame(id)).wait();
      expect((await game.getGame(id)).phase).to.eq(Phase.Declare);
    });

    it("cannot play against yourself", async function () {
      await expect(game.connect(s.alice).createGame(s.alice.address, 0)).to.be.revertedWithCustomError(
        game,
        "BadOpponent",
      );
    });
  });

  // ---------------------------------------------------------------- randomness and privacy

  describe("cargo and privacy", function () {
    it("crates hold 0..3 each and the load equals their sum", async function () {
      const id = await newSolo();
      const crates = await readCrates(id, s.alice);
      crates.forEach((c) => expect(c).to.be.within(0, 3));
      expect(await readLoad(id, s.alice)).to.eq(crates.reduce((a, b) => a + b, 0));
    });

    it("customs cannot read the smuggler's crates", async function () {
      const id = await newDuel();
      const [h] = await game.getCrates(id);
      await expect(fhevm.userDecryptEuint(FhevmType.euint8, h, addr, s.bob)).to.be.rejected;
    });

    it("an outsider cannot read the crates", async function () {
      const id = await newSolo();
      const [h] = await game.getCrates(id);
      await expect(fhevm.userDecryptEuint(FhevmType.euint8, h, addr, s.eve)).to.be.rejected;
    });

    it("read access from round 0 does not carry over to the opponent's round 1 crates", async function () {
      const id = await newDuel();
      const round0 = (await game.getCrates(id))[0];
      await (await game.connect(s.alice).declare(id, 6)).wait();
      await (await game.connect(s.bob).customs(id, false)).wait();
      // round 1: roles swap, bob smuggles
      expect(await game.smugglerIndex(id)).to.eq(1);
      const round1 = (await game.getCrates(id))[0];
      expect(round1).to.not.eq(round0);
      await expect(fhevm.userDecryptEuint(FhevmType.euint8, round1, addr, s.alice)).to.be.rejected;
      expect(await fhevm.userDecryptEuint(FhevmType.euint8, round1, addr, s.bob)).to.be.within(0, 3);
      // alice still reads her own old crate, bob still cannot
      expect(await fhevm.userDecryptEuint(FhevmType.euint8, round0, addr, s.alice)).to.be.within(0, 3);
      await expect(fhevm.userDecryptEuint(FhevmType.euint8, round0, addr, s.bob)).to.be.rejected;
    });

    it("a waved-through round makes nothing publicly decryptable", async function () {
      const id = await newDuel();
      await (await game.connect(s.alice).declare(id, 3)).wait();
      await (await game.connect(s.bob).customs(id, false)).wait();
      expect(await game.getPending(id)).to.eq(ethers.ZeroHash);
      const cargoHandle = await game.getCargo(id, 0);
      await expect(fhevm.publicDecrypt([cargoHandle])).to.be.rejected;
    });

    it("random crates differ across games", async function () {
      const seen = new Set<string>();
      for (let i = 0; i < 4; i++) {
        const id = await newSolo();
        seen.add((await readCrates(id, s.alice)).join(","));
      }
      expect(seen.size).to.be.greaterThan(1);
    });
  });

  // ---------------------------------------------------------------- move validation

  describe("move validation", function () {
    it("only the smuggler can declare", async function () {
      const id = await newDuel();
      await expect(game.connect(s.bob).declare(id, 3)).to.be.revertedWithCustomError(game, "NotYourTurn");
    });

    it("declaration above 12 is rejected", async function () {
      const id = await newSolo();
      await expect(game.connect(s.alice).declare(id, 13)).to.be.revertedWithCustomError(game, "BadDeclaration");
    });

    it("only customs can decide, and only after a declaration", async function () {
      const id = await newDuel();
      await expect(game.connect(s.bob).customs(id, true)).to.be.revertedWithCustomError(game, "WrongPhase");
      await (await game.connect(s.alice).declare(id, 3)).wait();
      await expect(game.connect(s.alice).customs(id, true)).to.be.revertedWithCustomError(game, "NotYourTurn");
    });

    it("duty moves the declared amount from smuggler to customs", async function () {
      const id = await newDuel();
      await (await game.connect(s.alice).declare(id, 5)).wait();
      const g = await game.getGame(id);
      expect(g.chips0).to.eq(25);
      expect(g.chips1).to.eq(35);
    });
  });

  // ---------------------------------------------------------------- inspections

  describe("inspection outcomes", function () {
    it("honest smuggler inspected: customs pays the bonus", async function () {
      const id = await newDuel();
      const load = await readLoad(id, s.alice);
      await (await game.connect(s.alice).declare(id, load)).wait();
      await (await game.connect(s.bob).customs(id, true)).wait();
      expect(await resolve(id)).to.eq(OUTCOME.HONEST);
      const g = await game.getGame(id);
      expect(g.chips0).to.eq(30 - load + BONUS);
      expect(g.chips1).to.eq(30 + load - BONUS);
      // honest cargo is kept
      expect(await fhevm.userDecryptEuint(FhevmType.euint16, await game.getCargo(id, 0), addr, s.alice)).to.eq(load);
    });

    it("lying smuggler inspected: fine and cargo confiscated", async function () {
      const id = await newDuel();
      // find a round with load > 0 so declaring 0 is a lie
      let load = await readLoad(id, s.alice);
      let tries = 0;
      while (load === 0 && tries++ < 5) {
        await (await game.connect(s.alice).createGame(s.bob.address, 0)).wait();
        const next = await game.gameCount();
        await (await game.connect(s.bob).joinGame(next)).wait();
        load = await readLoad(next, s.alice);
        if (load > 0) return checkLie(next);
      }
      return checkLie(id);

      async function checkLie(gid: bigint) {
        await (await game.connect(s.alice).declare(gid, 0)).wait();
        await (await game.connect(s.bob).customs(gid, true)).wait();
        expect(await resolve(gid)).to.eq(OUTCOME.CAUGHT);
        const g = await game.getGame(gid);
        expect(g.chips0).to.eq(30 - FINE);
        expect(g.chips1).to.eq(30 + FINE);
        expect(await fhevm.userDecryptEuint(FhevmType.euint16, await game.getCargo(gid, 0), addr, s.alice)).to.eq(0);
      }
    });

    it("the reveal only exposes a code 0..2, never the cargo amount", async function () {
      const id = await newDuel();
      await (await game.connect(s.alice).declare(id, 12)).wait();
      await (await game.connect(s.bob).customs(id, true)).wait();
      const r = await reveal(id);
      expect([OUTCOME.HONEST, OUTCOME.CAUGHT]).to.include(r.value);
      expect(r.value).to.eq(OUTCOME.HONEST); // 12 is the maximum possible load
    });
  });

  // ---------------------------------------------------------------- replay protection

  describe("decryption proofs", function () {
    it("the same proof cannot resolve a round twice", async function () {
      const id = await newSolo();
      await (await game.connect(s.alice).declare(id, 6)).wait();
      const r = await reveal(id);
      await (await game.resolveRound(id, r.cleartexts, r.proof)).wait();
      await expect(game.resolveRound(id, r.cleartexts, r.proof)).to.be.revertedWithCustomError(game, "WrongPhase");
    });

    it("an old round's proof is rejected in a later round", async function () {
      const id = await newSolo();
      await (await game.connect(s.alice).declare(id, 6)).wait();
      const old = await reveal(id);
      await (await game.resolveRound(id, old.cleartexts, old.proof)).wait();
      await (await game.connect(s.alice).declare(id, 6)).wait();
      await expect(game.resolveRound(id, old.cleartexts, old.proof)).to.be.reverted;
    });

    it("a forged cleartext with a real proof is rejected", async function () {
      const id = await newSolo();
      await (await game.connect(s.alice).declare(id, 6)).wait();
      const r = await reveal(id);
      const forged = ethers.AbiCoder.defaultAbiCoder().encode(["uint256"], [r.value === 2 ? 1 : 2]);
      await expect(game.resolveRound(id, forged, r.proof)).to.be.reverted;
    });

    it("a proof from another game is rejected", async function () {
      const a = await newSolo();
      const b = await newSolo(s.bob);
      await (await game.connect(s.alice).declare(a, 6)).wait();
      await (await game.connect(s.bob).declare(b, 6)).wait();
      const ra = await reveal(a);
      await expect(game.resolveRound(b, ra.cleartexts, ra.proof)).to.be.reverted;
    });
  });

  // ---------------------------------------------------------------- timeouts

  describe("timeouts", function () {
    it("cannot claim before the deadline", async function () {
      const id = await newDuel(600);
      await expect(game.connect(s.bob).claimTimeout(id)).to.be.revertedWithCustomError(game, "NotExpired");
    });

    it("customs claims the match when the smuggler stalls", async function () {
      const id = await newDuel(600);
      await time.increase(601);
      await expect(game.connect(s.alice).claimTimeout(id)).to.be.revertedWithCustomError(game, "NotYourTurn");
      await (await game.connect(s.bob).claimTimeout(id)).wait();
      const g = await game.getGame(id);
      expect(g.phase).to.eq(Phase.Over);
      expect(g.winner).to.eq(s.bob.address);
    });

    it("smuggler claims the match when customs stalls", async function () {
      const id = await newDuel(600);
      await (await game.connect(s.alice).declare(id, 2)).wait();
      await time.increase(601);
      await (await game.connect(s.alice).claimTimeout(id)).wait();
      expect((await game.getGame(id)).winner).to.eq(s.alice.address);
    });

    it("solo games have no timeout claim", async function () {
      const id = await newSolo();
      await time.increase(2 * 86400);
      await expect(game.connect(s.alice).claimTimeout(id)).to.be.revertedWithCustomError(game, "WrongPhase");
    });
  });

  // ---------------------------------------------------------------- full matches

  describe("full matches", function () {
    it("solo: 6 rounds against the bot end with a verified winner that matches the score", async function () {
      const id = await newSolo();
      const outcomes: number[] = [];
      for (let r = 0; r < 6; r++) {
        const load = await readLoad(id, s.alice);
        // a simple human-like strategy: declare honestly on small loads, shave 2 on big ones
        const decl = load >= 7 ? load - 2 : load;
        await (await game.connect(s.alice).declare(id, decl)).wait();
        outcomes.push(await resolve(id));
      }
      const g = await game.getGame(id);
      expect(g.phase).to.eq(Phase.FinalReveal);

      const cargo = Number(await fhevm.userDecryptEuint(FhevmType.euint16, await game.getCargo(id, 0), addr, s.alice));
      const humanTotal = Number(g.chips0) + cargo;
      const botTotal = Number(g.chips1);
      const result = await finish(id);
      const over = await game.getGame(id);
      expect(over.phase).to.eq(Phase.Over);
      if (humanTotal > botTotal) expect(result).to.eq(1);
      if (humanTotal < botTotal) expect(result).to.eq(0);
      if (humanTotal === botTotal) expect(over.tie).to.eq(true);
      expect(outcomes.length).to.eq(6);
    });

    it("duel: roles alternate, 6 rounds, the final compares hidden totals correctly", async function () {
      const id = await newDuel();
      const players = [s.alice, s.bob];
      for (let r = 0; r < 6; r++) {
        const si = Number(await game.smugglerIndex(id));
        expect(si).to.eq(r % 2);
        const smuggler = players[si];
        const customsP = players[1 - si];
        const load = await readLoad(id, smuggler);
        await (await game.connect(smuggler).declare(id, r % 3 === 0 ? 0 : load)).wait();
        const inspect = r % 2 === 0;
        await (await game.connect(customsP).customs(id, inspect)).wait();
        if (inspect) await resolve(id);
      }
      const g = await game.getGame(id);
      expect(g.phase).to.eq(Phase.FinalReveal);
      const c0 = Number(await fhevm.userDecryptEuint(FhevmType.euint16, await game.getCargo(id, 0), addr, s.alice));
      const c1 = Number(await fhevm.userDecryptEuint(FhevmType.euint16, await game.getCargo(id, 1), addr, s.bob));
      const t0 = Number(g.chips0) + c0;
      const t1 = Number(g.chips1) + c1;
      const result = await finish(id);
      expect(result).to.eq(t0 === t1 ? 2 : t0 > t1 ? 1 : 0);
      const over = await game.getGame(id);
      if (t0 > t1) expect(over.winner).to.eq(s.alice.address);
      if (t1 > t0) expect(over.winner).to.eq(s.bob.address);
    });

    it("no move is accepted after the match is over", async function () {
      const id = await newSolo();
      for (let r = 0; r < 6; r++) {
        await (await game.connect(s.alice).declare(id, 6)).wait();
        await resolve(id);
      }
      await finish(id);
      await expect(game.connect(s.alice).declare(id, 1)).to.be.revertedWithCustomError(game, "WrongPhase");
    });
  });

  // ---------------------------------------------------------------- ERC-7984 stakes

  describe("stakes in a confidential token (ERC-7984)", function () {
    const STAKE = 100n;

    async function balance(who: HardhatEthersSigner) {
      const h = await token.confidentialBalanceOf(who.address);
      if (h === ethers.ZeroHash) return 0n;
      return await fhevm.userDecryptEuint(FhevmType.euint64, h, tokenAddr, who);
    }

    async function fund(who: HardhatEthersSigner, amount: bigint) {
      if (amount > 0n) await (await token.mint(who.address, amount)).wait();
      const until = (await time.latest()) + 3600;
      await (await token.connect(who).setOperator(addr, until)).wait();
    }

    async function newStakedDuel(timeout = 600) {
      await (await game.connect(s.alice).createStakedGame(s.bob.address, timeout, STAKE)).wait();
      const id = await game.gameCount();
      await (await game.connect(s.bob).joinGame(id)).wait();
      return id;
    }

    async function escrowOf(id: bigint, i: 0 | 1, who: HardhatEthersSigner) {
      const st = await game.getStake(id);
      return await fhevm.userDecryptEuint(FhevmType.euint64, i === 0 ? st.escrow0 : st.escrow1, addr, who);
    }

    it("both players lock the stake when the duel starts, and each sees only their own escrow", async function () {
      await fund(s.alice, 500n);
      await fund(s.bob, 500n);
      const id = await newStakedDuel();
      expect((await game.getStake(id)).stake).to.eq(STAKE);
      expect(await escrowOf(id, 0, s.alice)).to.eq(STAKE);
      expect(await escrowOf(id, 1, s.bob)).to.eq(STAKE);
      expect(await balance(s.alice)).to.eq(400n);
      expect(await balance(s.bob)).to.eq(400n);
      const st = await game.getStake(id);
      await expect(fhevm.userDecryptEuint(FhevmType.euint64, st.escrow0, addr, s.bob)).to.be.rejected;
    });

    it("the winner by timeout takes both stakes", async function () {
      await fund(s.alice, 500n);
      await fund(s.bob, 500n);
      const id = await newStakedDuel(60);
      await time.increase(61);
      await (await game.connect(s.bob).claimTimeout(id)).wait();
      expect(await balance(s.bob)).to.eq(600n);
      expect(await balance(s.alice)).to.eq(400n);
    });

    it("a full staked duel pays the verified winner, a tie refunds both", async function () {
      await fund(s.alice, 500n);
      await fund(s.bob, 500n);
      const id = await newStakedDuel();
      const players = [s.alice, s.bob];
      for (let r = 0; r < 6; r++) {
        const si = Number(await game.smugglerIndex(id));
        const load = await readLoad(id, players[si]);
        await (await game.connect(players[si]).declare(id, load)).wait();
        await (await game.connect(players[1 - si]).customs(id, false)).wait();
      }
      const result = await finish(id);
      const a = await balance(s.alice);
      const b = await balance(s.bob);
      if (result === 2) {
        expect([a, b]).to.deep.eq([500n, 500n]);
      } else if (result === 1) {
        expect([a, b]).to.deep.eq([600n, 400n]);
      } else {
        expect([a, b]).to.deep.eq([400n, 600n]);
      }
    });

    it("a player with a short balance locks 0 and cannot win the other's stake", async function () {
      await fund(s.alice, 500n);
      await fund(s.bob, 0n); // operator set, but no tokens: ERC-7984 moves 0 instead of reverting
      const id = await newStakedDuel(60);
      expect(await escrowOf(id, 1, s.bob)).to.eq(0n);
      await time.increase(61);
      await (await game.connect(s.bob).claimTimeout(id)).wait();
      expect(await balance(s.bob)).to.eq(0n);
      expect(await balance(s.alice)).to.eq(500n);
    });

    it("the creator can cancel an unjoined staked duel and get the stake back", async function () {
      await fund(s.alice, 500n);
      await (await game.connect(s.alice).createStakedGame(s.bob.address, 0, STAKE)).wait();
      const id = await game.gameCount();
      expect(await balance(s.alice)).to.eq(400n);
      await expect(game.connect(s.bob).cancelGame(id)).to.be.revertedWithCustomError(game, "NotYourTurn");
      await (await game.connect(s.alice).cancelGame(id)).wait();
      expect(await balance(s.alice)).to.eq(500n);
      await expect(game.connect(s.bob).joinGame(id)).to.be.revertedWithCustomError(game, "WrongPhase");
    });

    it("rejects a zero stake, a bot opponent and a game without a stake token", async function () {
      await expect(game.connect(s.alice).createStakedGame(s.bob.address, 0, 0)).to.be.revertedWithCustomError(
        game,
        "StakesDisabled",
      );
      await expect(game.connect(s.alice).createStakedGame(ethers.ZeroAddress, 0, STAKE)).to.be.revertedWithCustomError(
        game,
        "BadOpponent",
      );
      const factory = (await ethers.getContractFactory("Manifest")) as Manifest__factory;
      const noStakes = (await factory.deploy(ethers.ZeroAddress)) as Manifest;
      await expect(noStakes.connect(s.alice).createStakedGame(s.bob.address, 0, STAKE)).to.be.revertedWithCustomError(
        noStakes,
        "StakesDisabled",
      );
    });
  });

  // ---------------------------------------------------------------- HCU budget

  describe("HCU budget (criterion: every move under 50% of the 20M per-tx limit)", function () {
    async function fund2() {
      for (const w of [s.alice, s.bob]) {
        await (await token.mint(w.address, 500n)).wait();
        await (await token.connect(w).setOperator(addr, (await time.latest()) + 3600)).wait();
      }
    }

    it("measures create, declare against the bot, human customs and the final", async function () {
      const report: Record<string, number> = {};
      const create = await hcu(game.connect(s.alice).createGame(ethers.ZeroAddress, 0));
      report.createSolo = create.globalHCU;
      const id = await game.gameCount();
      const declBot = await hcu(game.connect(s.alice).declare(id, 6));
      report.declareVsBot = declBot.globalHCU;
      const r = await reveal(id);
      const res = await hcu(game.resolveRound(id, r.cleartexts, r.proof));
      report.resolveAndNextRound = res.globalHCU;

      const duel = await newDuel();
      await (await game.connect(s.alice).declare(duel, 3)).wait();
      const inspect = await hcu(game.connect(s.bob).customs(duel, true));
      report.customsInspect = inspect.globalHCU;

      for (let i = 1; i < 5; i++) {
        await (await game.connect(s.alice).declare(id, 6)).wait();
        await resolve(id);
      }
      await (await game.connect(s.alice).declare(id, 6)).wait();
      const last = await reveal(id);
      const fin = await hcu(game.resolveRound(id, last.cleartexts, last.proof));
      report.lastResolveAndFinal = fin.globalHCU;

      await fund2();
      const create2 = await hcu(game.connect(s.alice).createStakedGame(s.bob.address, 60, 100n));
      report.createStaked = create2.globalHCU;
      const sid = await game.gameCount();
      const join = await hcu(game.connect(s.bob).joinGame(sid));
      report.joinStaked = join.globalHCU;
      await time.increase(61);
      const claim = await hcu(game.connect(s.bob).claimTimeout(sid));
      report.timeoutPayout = claim.globalHCU;

      console.log("      HCU per tx:", JSON.stringify(report));
      for (const v of Object.values(report)) expect(v).to.be.lessThan(HCU_LIMIT / 2);
    });
  });
});
