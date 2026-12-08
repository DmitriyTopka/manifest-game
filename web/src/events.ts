import { Interface, type Log } from "ethers";
import abi from "./abi.json";
import { CONTRACT, DEPLOY_BLOCK, logsReader, reader, retry } from "./chain";

const iface = new Interface(abi);

export type RoundRecord = {
  round: number; // 1-based
  smuggler?: string;
  declared?: number;
  inspect?: boolean; // only known for human customs
  revealHandle?: string;
  revealTx?: string;
  outcome?: number; // 0 passed, 1 honest, 2 caught
  chips?: [number, number];
  startTx?: string;
  declareTx?: string;
  resolveTx?: string;
};

export type MatchRecord = {
  gameId: number;
  players?: [string, string];
  vsBot?: boolean;
  createdTx?: string;
  rounds: RoundRecord[];
  finalHandle?: string;
  winner?: string;
  tie?: boolean;
  byTimeout?: boolean;
  overTx?: string;
  publicDecryptions: number;
};

const CHUNK = 49_000;

async function logsFor(gameId: number): Promise<Log[]> {
  const topicId = "0x" + gameId.toString(16).padStart(64, "0");
  // Full-history node first; the default node only as a fallback for recent blocks.
  const latest = await retry(() => logsReader.getBlockNumber(), 3).catch(() => retry(() => reader.getBlockNumber()));
  const out: Log[] = [];
  for (let from = DEPLOY_BLOCK; from <= latest; from += CHUNK) {
    const to = Math.min(latest, from + CHUNK - 1);
    const filter = { address: CONTRACT, fromBlock: from, toBlock: to, topics: [null, topicId] };
    const part = await retry(() => logsReader.getLogs(filter), 4).catch(() => retry(() => reader.getLogs(filter), 4));
    out.push(...part);
  }
  return out;
}

/** Rebuilds a whole match from onchain events. No wallet, no private data. */
export async function loadMatch(gameId: number): Promise<MatchRecord> {
  const logs = await logsFor(gameId);
  const m: MatchRecord = { gameId, rounds: [], publicDecryptions: 0 };
  const r = (i: number) => (m.rounds[i] ??= { round: i + 1 });
  for (const log of logs) {
    const ev = iface.parseLog(log);
    if (!ev) continue;
    const a = ev.args;
    switch (ev.name) {
      case "GameCreated":
        m.players = [a.player0, a.player1];
        m.vsBot = a.vsBot;
        m.createdTx = log.transactionHash;
        break;
      case "RoundStarted":
        r(Number(a.round)).smuggler = a.smuggler;
        r(Number(a.round)).startTx = log.transactionHash;
        break;
      case "Declared":
        r(Number(a.round)).declared = Number(a.declared);
        r(Number(a.round)).declareTx = log.transactionHash;
        break;
      case "CustomsDecision":
        r(Number(a.round)).inspect = a.inspect;
        break;
      case "RevealRequested":
        r(Number(a.round)).revealHandle = a.handle;
        r(Number(a.round)).revealTx = log.transactionHash;
        m.publicDecryptions++;
        break;
      case "RoundResolved":
        r(Number(a.round)).outcome = Number(a.outcome);
        r(Number(a.round)).chips = [Number(a.chips0), Number(a.chips1)];
        r(Number(a.round)).resolveTx = log.transactionHash;
        break;
      case "FinalRequested":
        m.finalHandle = a.handle;
        m.publicDecryptions++;
        break;
      case "GameOver":
        m.winner = a.winner;
        m.tie = a.tie;
        m.byTimeout = a.byTimeout;
        m.overTx = log.transactionHash;
        break;
    }
  }
  return m;
}

export const OUTCOME_LABEL = ["Waved through", "Inspected: honest", "Inspected: caught"];
