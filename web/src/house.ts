/**
 * House bot for a practice duel: a second throwaway wallet in this browser that plays the other seat.
 *
 * A duel swaps roles every round, so the visitor gets to sit at customs too: the house bot smuggles, the visitor sees
 * only its declaration and decides. The bot is an ordinary player to the contract. It opens its own crates with its
 * own key through Zama's relayer, the same way a person would, and it never shows them on this page.
 * Its customs choice uses the same odds table as the solo customs bot (Manifest.botThreshold).
 */
import { Contract, Wallet } from "ethers";
import { ZamaSDK } from "@zama-fhe/sdk";
import { createConfig } from "@zama-fhe/sdk/ethers";
import { web } from "@zama-fhe/sdk/web";
import { sepolia } from "@zama-fhe/sdk/chains";
import abi from "./abi.json";
import { CONTRACT, decryptPublic, retry } from "./chain";
import { fees, headroom, practiceProvider } from "./practice";

const KEY = "manifest.houseKey";
const PHASE = { Lobby: 1, Declare: 2, Customs: 3, Reveal: 4, FinalReveal: 5, Over: 6 };
// Mirrors Manifest.botThreshold: inspect when rand16 < k[declaration].
export const HOUSE_THRESHOLD = [12, 10, 8, 7, 5, 4, 2, 1, 2, 2, 4, 7, 8];

let wallet: Wallet | null = null;
let sdk: ZamaSDK | null = null;

export function houseWallet() {
  const p = practiceProvider();
  if (!p) throw new Error("Practice wallet not installed");
  if (!wallet) {
    let k = localStorage.getItem(KEY);
    if (!k) {
      k = Wallet.createRandom().privateKey;
      localStorage.setItem(KEY, k);
    }
    wallet = new Wallet(k, p);
  }
  return wallet;
}

/** The house address if this browser has one, without creating it. */
export function houseAddress(): string | null {
  const k = localStorage.getItem(KEY);
  return k ? new Wallet(k).address : null;
}

function houseSdk() {
  sdk ??= new ZamaSDK(
    createConfig({
      chains: [sepolia],
      relayers: { [sepolia.id]: web() },
      signer: houseWallet() as never,
      telemetry: false,
    } as never),
  );
  return sdk;
}

/** How the house smuggles: honest about 40% of the time, otherwise it hides two or more units. */
function chooseDeclaration(load: number) {
  if (load < 2 || Math.random() < 0.4) return load;
  const hide = 2 + Math.floor(Math.random() * (load - 1));
  return Math.max(0, load - hide);
}

let running = 0;

/** How long the house leaves the final count to the visitor's page before doing it itself. */
const FINAL_GRACE_MS = 45_000;

/** Plays the house seat of match `id` until it is over. Safe to call again after a reload. */
export function runHouse(id: number, onMove: () => void) {
  if (running === id) return;
  running = id;
  const w = houseWallet();
  const p = practiceProvider()!;
  const c = new Contract(CONTRACT, abi, w);
  let done = ""; // the last state this bot already acted on, so a stale read never makes it move twice
  let inspectedRound = -1;
  let finalSeenAt = 0; // when this bot first saw the final count requested

  const tx = async (method: string, ...args: unknown[]) => {
    const f = c.getFunction(method);
    const gasLimit = headroom(await f.estimateGas(...args));
    const t = await f(...args, { gasLimit, ...(await fees(p)) });
    await t.wait();
    onMove();
  };

  const step = async () => {
    const g = await retry(() => c.getGame(id), 3, 2000);
    const phase = Number(g.phase);
    const round = Number(g.round);
    // A node that has not seen the new match yet returns an empty one: wait for it rather than give up.
    if (/^0x0+$/.test(String(g.player0))) return false;
    if (String(g.player1).toLowerCase() !== w.address.toLowerCase()) return true;
    if (phase === PHASE.Over) return true;
    const smuggler = round % 2; // duel: player0 smuggles even rounds, the house odd ones
    const sig = `${phase}:${round}`;
    if (done === sig) return false;

    if (phase === PHASE.Lobby) {
      await tx("joinGame", id);
      done = sig;
    } else if (phase === PHASE.Declare && smuggler === 1) {
      await new Promise((r) => setTimeout(r, 1500)); // a beat, so the visitor sees the ship arrive
      const h: string = await retry(() => c.getLoad(id), 3, 2000);
      const res = await retry(
        () => houseSdk().decryption.decryptValues([{ encryptedValue: h as `0x${string}`, contractAddress: CONTRACT }]),
        5,
        3000,
      );
      const load = Number(res[h as `0x${string}`] as unknown as bigint);
      await tx("declare", id, chooseDeclaration(load));
      done = sig;
    } else if (phase === PHASE.Customs && smuggler === 0) {
      await new Promise((r) => setTimeout(r, 2000));
      const declared = Number(g.declared);
      const inspect = Math.random() * 16 < HOUSE_THRESHOLD[declared];
      await tx("customs", id, inspect);
      if (inspect) inspectedRound = round;
      done = sig;
    } else if (phase === PHASE.FinalReveal && Date.now() - (finalSeenAt ||= Date.now()) < FINAL_GRACE_MS) {
      // The visitor's page records the winner itself. Two senders in the same block means one of them reverts, so the
      // house only steps in if the page has not done it within the grace period (a closed or frozen tab).
    } else if ((phase === PHASE.Reveal && inspectedRound === round) || phase === PHASE.FinalReveal) {
      // The visitor's page opens the seal after its own inspections. The house opens its own inspections, and the
      // final count when the page has not.
      const handle: string = await retry(() => c.getPending(id), 3, 2000);
      const r = await decryptPublic(handle);
      await tx(phase === PHASE.FinalReveal ? "finalize" : "resolveRound", id, r.cleartexts, r.proof);
      done = sig;
    }
    return false;
  };

  const loop = async () => {
    for (;;) {
      try {
        if (await step()) break;
      } catch (e) {
        // A stale node, a race with the visitor's own reveal, a relayer hiccup: look again on the next beat.
        console.warn("house bot will retry:", (e as Error)?.message ?? e);
      }
      await new Promise((r) => setTimeout(r, 4000));
    }
    running = 0;
  };
  void loop();
}
