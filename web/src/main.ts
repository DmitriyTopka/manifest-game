import "./style.css";
import { ZeroAddress, isAddress } from "ethers";
import {
  bumpPin,
  CONTRACT,
  EXPLORER,
  connect,
  decryptMine,
  decryptPublic,
  hasWallet,
  pin,
  readGame,
  retry,
  send,
  sendFresh,
  short,
  tokens,
  txLink,
  UNIT,
  V,
  writeGame,
} from "./chain";
import { OUTCOME_LABEL, loadMatch, type MatchRecord } from "./events";
import { fundPractice, installPracticeWallet, practiceOn, setPractice } from "./practice";
import { HOUSE_THRESHOLD, houseAddress, houseWallet, runHouse } from "./house";

const app = document.getElementById("app")!;
const walletBtn = document.getElementById("wallet") as HTMLButtonElement;
const params = new URLSearchParams(location.search);

const PHASE = { None: 0, Lobby: 1, Declare: 2, Customs: 3, Reveal: 4, FinalReveal: 5, Over: 6 };
const STAMP = ["passed", "honest", "caught"];
const STAMP_TEXT = ["WAVED THROUGH", "HONEST", "CAUGHT"];

let me: string | null = null;

/** The finished match the home page and README point to: a full solo match on the current contract. */
const SHOWCASE = "?replay=5";
let poll: number | undefined;

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

function render(html: string) {
  app.innerHTML = html;
}

function showError(e: unknown, where?: HTMLElement) {
  const msg = (e as { shortMessage?: string; message?: string })?.shortMessage ?? (e as Error)?.message ?? String(e);
  const box = `<div class="err" role="alert">${esc(msg.slice(0, 240))}</div>`;
  if (where) where.insertAdjacentHTML("afterbegin", box);
  else app.insertAdjacentHTML("afterbegin", box);
}

async function ensureWallet() {
  if (me) return me;
  me = await connect();
  walletBtn.textContent = practiceOn() ? `Practice ${short(me)}` : short(me);
  return me;
}

// ---------------------------------------------------------------- stakes (confidential cUSDT)

const fmtC = (v: bigint) => (Number(v) / Number(UNIT)).toLocaleString("en-US", { maximumFractionDigits: 2 });
const TEST_TOKENS = 200n * UNIT;

/** Decrypts the connected wallet's cUSDT balance. Only this wallet can read it. */
async function myBalance(): Promise<bigint> {
  const t = await tokens();
  const h: string = await retry(() => t.read.confidentialBalanceOf(me!, pin()));
  if (/^0x0+$/.test(h)) return 0n; // never held any
  const v = await decryptMine([h], t.address);
  return v[h];
}

/** Free test tokens: mint the USDT mock, approve, wrap into confidential cUSDT. Costs only Sepolia gas. */
async function getTestTokens(say: (t: string) => void) {
  const t = await tokens();
  say("1/3 Minting test USDT…");
  await sendFresh(() => t.usdtWrite.mint(me!, TEST_TOKENS));
  const allowed: bigint = await retry(() => t.usdtRead.allowance(me!, t.address, pin()));
  if (allowed < TEST_TOKENS) {
    // The mock behaves like real USDT: changing one non-zero allowance to another reverts, so reset to 0 first.
    if (allowed > 0n) {
      say("2/3 Resetting the old allowance…");
      await sendFresh(() => t.usdtWrite.approve(t.address, 0));
    }
    say("2/3 Approving…");
    await sendFresh(() => t.usdtWrite.approve(t.address, TEST_TOKENS));
  }
  say("3/3 Wrapping into confidential cUSDT…");
  await sendFresh(() => t.write.wrap(me!, TEST_TOKENS));
}

/**
 * ERC-7984 does not revert on a short balance, it moves 0. The contract handles that safely (you just cannot win
 * the other stake), but a player should never lock 0 by accident, so the balance is checked here first.
 */
async function readyToStake(stake: bigint, say: (t: string) => void) {
  const t = await tokens();
  say("Checking your cUSDT (sign once, nothing onchain)…");
  const bal = await myBalance();
  if (bal < stake)
    throw new Error(`You have ${fmtC(bal)} cUSDT and the stake is ${fmtC(stake)}. Get test cUSDT first (free).`);
  const ok: boolean = await retry(() => t.read.isOperator(me!, CONTRACT, pin()));
  if (!ok) {
    say("Allowing the game contract to lock your stake…");
    await sendFresh(() => t.write.setOperator(CONTRACT, Math.floor(Date.now() / 1000) + 7 * 86400));
  }
}

walletBtn.addEventListener("click", async () => {
  try {
    await ensureWallet();
  } catch (e) {
    showError(e);
  }
});

// ---------------------------------------------------------------- home

function home() {
  render(`
    <section>
      <h1>Smuggle it past customs.</h1>
      <p class="lede">Your cargo is encrypted onchain. Customs can stop you and search the ship.
      If they wave you through, nobody ever learns what you carried: not your opponent, not the block explorer, not us.</p>
      <p class="muted">Six rounds. Every unit you declare costs a chip of duty, so you want to declare less than you carry. Get caught lying and you pay a fine.
      Most chips plus hidden cargo at the end wins.</p>
      <div class="row" style="margin-top:20px">
        <button id="practice" type="button">Play now, no wallet</button>
        <button id="practiceDuel" type="button" class="ghost">Duel the house bot, no wallet</button>
        <a class="btn ghost" href="./${SHOWCASE}">Watch a finished match and verify it</a>
        <a class="btn ghost" href="./?how">How a round works</a>
      </div>
      <p class="muted small" style="margin-top:12px">Solo: you smuggle all six rounds and the bot is customs.
      Duel the house bot: roles swap every round, so you also sit at customs and judge a manifest without seeing the crates behind it.
      “Play now” runs a real match on Sepolia from a throwaway wallet made in this browser, gas included.
      ${hasWallet() && !practiceOn() ? `<button id="solo" type="button" class="linkish">Play with my own wallet instead</button>` : ""}
      ${practiceOn() ? `<button id="leavePractice" type="button" class="linkish">Use my own wallet instead</button>` : ""}</p>
      <div class="cards">
        <div class="card">
          <h3>Challenge a friend</h3>
          <p class="muted small">Roles swap every round. Each move has a deadline, so a match can be played over a day.</p>
          <label for="opp">Friend's wallet address</label>
          <input id="opp" type="text" placeholder="0x…" autocomplete="off" />
          <label for="stake" style="margin-top:10px">Stake in test cUSDT, each (0 = just for fun)</label>
          <input id="stake" type="text" inputmode="decimal" value="0" autocomplete="off" aria-describedby="stakeHint" />
          <p id="stakeHint" class="muted small">The winner takes both stakes, a draw refunds them. Amounts stay encrypted onchain.</p>
          <div class="row" style="margin-top:12px"><button id="duel" type="button" class="ghost">Send challenge</button></div>
        </div>
        <div class="card">
          <h3>Open a match</h3>
          <p class="muted small">Have a match number? Join it, keep playing, or replay it.</p>
          <label for="gid">Match number</label>
          <input id="gid" type="text" inputmode="numeric" placeholder="e.g. 3" />
          <div class="row" style="margin-top:12px">
            <button id="open" type="button" class="ghost">Play</button>
            <button id="watch" type="button" class="ghost">Watch without a wallet</button>
          </div>
        </div>
        <div class="card">
          <h3>Test cUSDT for stakes</h3>
          <p class="muted small">A confidential ERC-7984 token on Sepolia. Your balance is encrypted, only your wallet can read it.
          Test tokens are free, you pay only Sepolia gas.</p>
          <p class="small" id="balOut" aria-live="polite"></p>
          <div class="row" style="margin-top:12px">
            <button id="bal" type="button" class="ghost">Show my balance</button>
            <button id="faucet" type="button" class="ghost">Get 200 test cUSDT</button>
          </div>
        </div>
        <div class="card">
          <h3>What stays secret</h3>
          <p class="muted small">The four crates and every cargo that got through. An inspection publishes one fact only: honest or caught.
          The final score is compared under encryption and only the winner is published.</p>
          <p class="small"><a href="${EXPLORER}/address/${CONTRACT}" target="_blank" rel="noopener">Contract on Sepolia</a></p>
        </div>
      </div>
    </section>`);

  document
    .getElementById("solo")
    ?.addEventListener("click", (ev) => newGame(ZeroAddress, ev.currentTarget as HTMLButtonElement));
  document.getElementById("leavePractice")?.addEventListener("click", () => {
    setPractice(false);
    location.reload();
  });
  // Both no-wallet buttons: make a throwaway wallet in this browser and load it with free test gas.
  const preparePractice = async (btn: HTMLButtonElement, extra: () => string[] = () => []) => {
    btn.disabled = true;
    try {
      if (!practiceOn()) {
        setPractice(true);
        installPracticeWallet(import.meta.env.VITE_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com");
        me = null;
      }
      btn.textContent = "Preparing your practice wallet…";
      if (!(await fundPractice((t) => (btn.textContent = t), extra()))) {
        setPractice(false);
        throw new Error(
          "The free practice gas has run out. Play with MetaMask and free Sepolia ETH from a faucet, or watch a finished match.",
        );
      }
      return true;
    } catch (e) {
      btn.disabled = false;
      btn.textContent = "Try again";
      showError(e);
      return false;
    }
  };
  document.getElementById("practice")!.addEventListener("click", async (ev) => {
    const btn = ev.currentTarget as HTMLButtonElement;
    if (await preparePractice(btn)) newGame(ZeroAddress, btn);
  });
  document.getElementById("practiceDuel")!.addEventListener("click", async (ev) => {
    const btn = ev.currentTarget as HTMLButtonElement;
    // The house bot gets its own throwaway key and its own test gas, in the same drip as the visitor's.
    if (await preparePractice(btn, () => [houseWallet().address])) newGame(houseWallet().address, btn);
  });
  document.getElementById("duel")!.addEventListener("click", (ev) => {
    const v = (document.getElementById("opp") as HTMLInputElement).value.trim();
    if (!isAddress(v)) return showError(new Error("That does not look like a wallet address."));
    const raw = (document.getElementById("stake") as HTMLInputElement).value.trim() || "0";
    if (!/^\d+(\.\d{1,6})?$/.test(raw)) return showError(new Error("Stake must be a number, e.g. 50."));
    const [w, f = ""] = raw.split(".");
    const stake = BigInt(w) * UNIT + BigInt(f.padEnd(6, "0"));
    newGame(v, ev.currentTarget as HTMLButtonElement, stake);
  });
  const balOut = document.getElementById("balOut")!;
  const homeRun = async (b: HTMLButtonElement, fn: () => Promise<void>) => {
    const old = b.textContent;
    b.disabled = true;
    try {
      await ensureWallet();
      await fn();
    } catch (e) {
      showError(e, balOut.parentElement!);
    } finally {
      b.disabled = false;
      b.textContent = old;
    }
  };
  const balBtn = document.getElementById("bal") as HTMLButtonElement;
  balBtn.addEventListener("click", () =>
    homeRun(balBtn, async () => {
      balBtn.textContent = "Decrypting…";
      balOut.textContent = `Your balance: ${fmtC(await myBalance())} cUSDT (decrypted only in this browser)`;
    }),
  );
  const faucetBtn = document.getElementById("faucet") as HTMLButtonElement;
  faucetBtn.addEventListener("click", () =>
    homeRun(faucetBtn, async () => {
      await getTestTokens((t) => (faucetBtn.textContent = t));
      balOut.textContent = "200 test cUSDT added. Press “Show my balance” to check.";
    }),
  );
  const gid = () => Number((document.getElementById("gid") as HTMLInputElement).value.trim());
  document
    .getElementById("open")!
    .addEventListener("click", () => gid() > 0 && (location.search = `?game=${gid()}${V}`));
  document
    .getElementById("watch")!
    .addEventListener("click", () => gid() > 0 && (location.search = `?replay=${gid()}${V}`));
}

async function newGame(opponent: string, btn: HTMLButtonElement, stake = 0n) {
  try {
    btn.disabled = true;
    btn.textContent = "Waiting for your wallet…";
    await ensureWallet();
    const c = writeGame();
    if (stake > 0n) {
      await readyToStake(stake, (t) => (btn.textContent = t));
      btn.textContent = `Locking ${fmtC(stake)} cUSDT and sending the challenge…`;
      await sendFresh(() => c.createStakedGame(opponent, 86400, stake));
    } else {
      btn.textContent = "Loading the first ship…";
      await sendFresh(() => c.createGame(opponent, opponent === ZeroAddress ? 0 : 86400));
    }
    const id = await retry(() => readGame.gameCount(pin()));
    location.search = `?game=${id}${V}`;
  } catch (e) {
    btn.disabled = false;
    btn.textContent = "Try again";
    showError(e);
  }
}

// Mirrors Manifest.botThreshold (contracts/Manifest.sol): the bot inspects when rand16 < k[declaration].
// The house bot in a practice duel uses the same table.
const BOT_THRESHOLD = HOUSE_THRESHOLD;
const botOdds = (d: number) => `${Math.round((BOT_THRESHOLD[d] / 16) * 100)}%`;

// ---------------------------------------------------------------- how it works

function how() {
  render(`
    <section style="max-width:680px">
      <h1>How a round works</h1>
      <ol class="lede" style="font-size:17px">
        <li>The contract fills four crates with 0 to 3 units each, using onchain randomness. Only the smuggler can open them.</li>
        <li>The smuggler declares a number from 0 to 12 and pays that much duty to customs. Declaring low is cheap. It is also a lie.</li>
        <li>Customs waves the ship through or inspects it.</li>
        <li>Waved through: the cargo is added to the smuggler's hidden score. It is never revealed.</li>
        <li>Inspected and honest: customs pays 4 chips for the delay. Inspected and lying: the cargo is confiscated and the smuggler pays a 6-chip fine.</li>
        <li>After 6 rounds, chips plus hidden cargo decide the winner. The totals are compared under encryption, so only the winner is published.</li>
        <li>In a duel you can both stake test cUSDT, a confidential ERC-7984 token. The winner takes both stakes, a draw refunds them,
        and a player who runs out the clock loses the match and the stake.</li>
      </ol>
      <p class="muted">Why it needs encryption: if the crates were public, customs would inspect only liars and the bluff would disappear.
      Commit-reveal does not help either, because it always ends with a reveal. Here a ship that passes is never opened.</p>
      <p class="muted">Against the bot, customs decides with an encrypted coin weighted by your declaration, so you cannot see its choice coming.
      Its odds come from an equilibrium solver (20 000 iterations), so no simple strategy beats it.
      It searches a declaration of 0 three times out of four and a declaration of 7 once in sixteen. The game shows you the odds before you sign.</p>
      <p class="muted">What a search reveals: one fact, honest or caught. A catch tells everyone you carried more than you declared, never how much.</p>
      <a class="btn" href="./">Back</a>
    </section>`);
}

// ---------------------------------------------------------------- game

type GameView = {
  player0: string;
  player1: string;
  vsBot: boolean;
  round: number;
  phase: number;
  declared: number;
  chips0: number;
  chips1: number;
  deadline: number;
  winner: string;
  tie: boolean;
  stake: bigint;
};

async function readStake(id: number): Promise<bigint> {
  if (V) return 0n; // the first deployment has no getStake()
  const r = await retry(() => readGame.getStake(id, pin()));
  return BigInt(r[0]);
}

async function readState(id: number): Promise<GameView> {
  await bumpPin();
  const [g, stake] = await Promise.all([retry(() => readGame.getGame(id, pin())), readStake(id)]);
  return {
    stake,
    player0: g.player0,
    player1: g.player1,
    vsBot: g.vsBot,
    round: Number(g.round),
    phase: Number(g.phase),
    declared: Number(g.declared),
    chips0: Number(g.chips0),
    chips1: Number(g.chips1),
    deadline: Number(g.deadline),
    winner: g.winner,
    tie: g.tie,
  };
}

const crateCache = new Map<string, number[]>();
let lastShownOutcome = -1;
let lastSig = "";
let busy = false;
let houseTick = () => {};

async function game(id: number) {
  render(`<p class="muted">Loading match ${id}…</p>`);
  const tick = async () => {
    if (busy) return;
    try {
      await drawGame(id);
    } catch (e) {
      showError(e);
    }
  };
  houseTick = () => {
    lastSig = "";
    tick();
  };
  await tick();
  poll = window.setInterval(tick, 5000);
}

async function drawGame(id: number) {
  const s = await readState(id);
  if (s.player0 === ZeroAddress)
    return render(
      `<p class="muted">Looking for match ${id}. A new match can take a few seconds to reach every node.</p><a class="btn ghost" href="./">Back</a>`,
    );
  const myIdx = me
    ? me.toLowerCase() === s.player0.toLowerCase()
      ? 0
      : me.toLowerCase() === s.player1.toLowerCase()
        ? 1
        : -1
    : -1;
  // Re-render only when something visible changed, so a half-moved slider is never reset under the player's finger.
  const expired = s.deadline > 0 && Date.now() / 1000 > s.deadline;
  const sig = JSON.stringify([
    s.phase,
    s.round,
    s.chips0,
    s.chips1,
    s.declared,
    s.winner,
    myIdx,
    crateCache.size,
    expired,
  ]);
  if (sig === lastSig) return;
  lastSig = sig;
  const smugglerIdx = s.vsBot ? 0 : s.round % 2;
  const iSmuggle = myIdx === smugglerIdx;
  const iCustoms = myIdx !== -1 && !iSmuggle;
  const house = houseAddress();
  const vsHouse = !!house && house.toLowerCase() === s.player1.toLowerCase();
  // A practice duel against the house bot: this browser also plays the bot's seat, with the bot's own key.
  // Started from here, once the match is visible, so a node that has not seen the new match yet cannot skip it.
  if (vsHouse && practiceOn() && s.phase !== PHASE.Over) runHouse(id, houseTick);
  const names = [
    myIdx === 0 ? "You" : short(s.player0),
    s.vsBot ? "Customs bot" : vsHouse ? "House bot" : myIdx === 1 ? "You" : short(s.player1),
  ];
  const match = await loadMatch(id);
  const last = [...match.rounds].reverse().find((r) => r.outcome !== undefined);

  let paper = "";
  let action = "";
  const stakeLine =
    s.stake > 0n ? `<div class="line"><span>Stake, each player</span><span>${fmtC(s.stake)} cUSDT</span></div>` : "";
  // In a duel the player who has to move loses the match (and the stake) if the deadline passes.
  const moving = s.phase === PHASE.Declare ? smugglerIdx : 1 - smugglerIdx;
  const clock =
    !s.vsBot && (s.phase === PHASE.Declare || s.phase === PHASE.Customs) && s.deadline > 0
      ? expired
        ? myIdx !== -1 && myIdx !== moving
          ? `<p class="hint">Your opponent ran out of time.</p><button id="claim" type="button" class="ghost">Claim the match${s.stake > 0n ? " and both stakes" : ""}</button>`
          : `<p class="hint">The move deadline has passed.</p>`
        : `<p class="hint">Move deadline: ${new Date(s.deadline * 1000).toLocaleString()}</p>`
      : "";

  if (s.phase === PHASE.Lobby) {
    paper = `<h2>Waiting at the dock</h2><p class="meta">Match ${id}. ${myIdx === 1 ? "You have" : `${names[1]} has`} to accept.</p>${stakeLine}`;
    if (myIdx === 1)
      action = `<button id="join" type="button">Accept the challenge${s.stake > 0n ? ` and lock ${fmtC(s.stake)} cUSDT` : ""}</button>
        ${s.stake > 0n ? `<p class="hint">Need test cUSDT? <a href="./">Get them free on the home page</a>.</p>` : ""}`;
    if (myIdx === 0)
      action = `<button id="cancel" type="button" class="ghost">Call off the match${s.stake > 0n ? " and take my stake back" : ""}</button>`;
  } else if (s.phase === PHASE.Declare) {
    paper = `<h2>Manifest, round ${s.round + 1} of 6</h2><p class="meta">Smuggler: ${names[smugglerIdx]}</p>${stakeLine}`;
    if (iSmuggle) {
      const handles: string[] = [...(await retry(() => readGame.getCrates(id, pin())))];
      const key = handles.join();
      const known = crateCache.get(key);
      paper += `<div class="crates" aria-label="Your four crates">${handles
        .map((_, i) =>
          known
            ? `<div class="crate" aria-label="Crate ${i + 1}: ${known[i]} units">${known[i]}<span class="unit">units</span></div>`
            : `<div class="crate sealed"><span>SEALED</span></div>`,
        )
        .join("")}</div>`;
      if (!known) {
        action = `<button id="peek" type="button">Open my crates</button><p class="hint">Only your wallet can decrypt them. You sign once, nothing is sent onchain.</p>`;
      } else {
        const load = known.reduce((a, b) => a + b, 0);
        paper += `<div class="line"><span>Real cargo</span><span>${load}</span></div>`;
        action = `
          <div class="declare">
            <label for="decl" style="color:var(--ink-soft)">Declare</label>
            <output id="declOut" for="decl">${load}</output>
            <input id="decl" type="range" min="0" max="12" value="${load}" aria-describedby="declHint" />
            <p id="declHint" class="hint">Duty: <b id="duty">${load}</b> chips. You are <b id="truth">telling the truth</b>.</p>
            ${s.vsBot || vsHouse ? `<p class="hint">${s.vsBot ? "Customs bot" : "The house bot"} searches this declaration <b id="odds">${botOdds(load)}</b> of the time. It is most suspicious of low ones.</p>` : ""}
            <button id="sign" type="button" style="margin-top:12px">Sign the manifest</button>
          </div>`;
      }
    } else {
      paper += `<div class="crates">${[0, 1, 2, 3].map(() => `<div class="crate sealed"><span>SEALED</span></div>`).join("")}</div>
        <div class="wait"><span class="seal"></span>The smuggler is loading the ship…</div>
        ${vsHouse ? `<p class="hint">The house bot plays from this tab, so keep it open.</p>` : ""}`;
    }
  } else if (s.phase === PHASE.Customs) {
    paper = `<h2>Manifest, round ${s.round + 1} of 6</h2>
      ${stakeLine}
      <div class="line"><span>Declared cargo</span><span>${s.declared}</span></div>
      <div class="line"><span>Duty paid to customs</span><span>${s.declared}</span></div>`;
    if (iCustoms) {
      action = `<p class="hint">Inspect: if they lied you get a 6-chip fine and the cargo burns. If they were honest you pay them 4.</p>
        ${vsHouse ? `<p class="hint">You cannot see the house bot's crates. Neither can this page: they are encrypted onchain and only the bot's key opens them.</p>` : ""}
        <div class="row" style="margin-top:12px">
          <button id="pass" type="button" class="go">Wave through</button>
          <button id="inspect" type="button" class="danger">Inspect</button>
        </div>`;
    } else {
      action = `<div class="wait"><span class="seal"></span>Customs is reading your manifest…</div>`;
    }
  } else if (s.phase === PHASE.Reveal || s.phase === PHASE.FinalReveal) {
    paper = `<h2>${s.phase === PHASE.Reveal ? `Round ${s.round + 1}: the seal` : "Counting the cargo"}</h2>
      <div class="wait"><span class="seal"></span>${s.phase === PHASE.Reveal ? "Customs has decided. Opening the seal…" : "Comparing both totals under encryption…"}</div>
      <p class="hint">Zama's key holders decrypt one fact and sign it. Anyone can submit the signed result.</p>`;
    if (myIdx !== -1) action = `<button id="settle" type="button">Open the seal</button>`;
  } else if (s.phase === PHASE.Over) {
    const won = !s.tie && me && s.winner.toLowerCase() === me.toLowerCase();
    const winnerName =
      s.winner === ZeroAddress ? "Customs bot" : vsHouse && s.winner === s.player1 ? "House bot" : short(s.winner);
    // A match the creator called off before anyone joined also ends as a tie, with no round played.
    const calledOff = s.tie && match.rounds.length === 0;
    paper = `<h2>${calledOff ? "Called off" : s.tie ? "A draw" : won ? "You win the match" : myIdx === -1 || !s.vsBot ? `${winnerName} wins` : "Customs keeps the harbour"}</h2>
      <p class="meta">Match ${id} is closed.</p>
      <div class="line"><span>Chips</span><span>${s.chips0} : ${s.chips1}</span></div>
      <div class="line"><span>Cargo values ever made public</span><span>0</span></div>
      ${s.stake > 0n ? `<div class="line"><span>Stakes</span><span>${calledOff ? "returned to the creator" : s.tie ? "refunded" : `${fmtC(s.stake * 2n)} cUSDT to the winner`}</span></div>` : ""}`;
    if (myIdx !== -1 && !calledOff)
      action = `<button id="myCargo" type="button" class="ghost">Show my hidden cargo (only to me)</button>`;
    if (myIdx !== -1 && s.stake > 0n)
      action += ` <button id="myBal" type="button" class="ghost">Show my cUSDT balance</button>`;
    action += ` <a class="btn ghost" href="./?replay=${id}${V}">Verify this match</a>`;
  }

  const stamp =
    last && last.outcome !== undefined
      ? `<div class="stamp ${STAMP[last.outcome]}" aria-live="polite">${STAMP_TEXT[last.outcome]}</div>`
      : "";
  const showStamp = last && (last.round !== lastShownOutcome || s.phase === PHASE.Over);
  if (last) lastShownOutcome = last.round;

  render(`
    <div class="desk">
      <section class="manifest">${showStamp ? stamp : ""}${paper}<div id="act">${action}${clock}</div></section>
      <aside class="side">
        <div class="card">
          <div class="score">
            <div><span class="muted small">${esc(names[0])}</span><b>${s.chips0}</b></div>
            <div><span class="muted small">${esc(names[1])}</span><b>${s.chips1}</b></div>
          </div>
          <p class="muted small" style="margin:10px 0 0">Chips only. Cargo that got through is hidden until the final comparison, and even then only the winner is published.</p>
        </div>
        <div class="card">
          <h3 style="margin-top:0">Log</h3>
          <ul class="log">${logRows(match, names)}</ul>
          <p class="small" style="margin-bottom:0"><a href="./?replay=${id}${V}">Verify every round</a> · <a href="${EXPLORER}/address/${CONTRACT}" target="_blank" rel="noopener">Contract</a></p>
        </div>
      </aside>
    </div>`);
  wire(id, s, myIdx);
}

function logRows(m: MatchRecord, names: string[]) {
  const rows = m.rounds
    .filter((r) => r.declared !== undefined)
    .map((r) => {
      const who =
        r.smuggler && m.players ? (r.smuggler.toLowerCase() === m.players[0].toLowerCase() ? names[0] : names[1]) : "";
      const res = r.outcome === undefined ? "…" : OUTCOME_LABEL[r.outcome];
      return `<li><span>R${r.round} · ${esc(who)} declared ${r.declared}</span><span>${res}</span></li>`;
    });
  return rows.length ? rows.join("") : `<li class="muted">No rounds yet</li>`;
}

function wire(id: number, s: GameView, myIdx: number) {
  const act = document.getElementById("act")!;
  const run = async (btn: HTMLButtonElement, label: string, fn: () => Promise<unknown>) => {
    busy = true;
    // Every button of this move goes quiet, so a second click (Wave through, then Inspect) cannot race the first.
    const all = [...act.querySelectorAll("button")];
    all.forEach((b) => (b.disabled = true));
    const old = btn.textContent;
    btn.textContent = label;
    try {
      await ensureWallet();
      await fn();
    } catch (e) {
      showError(e, act);
      all.forEach((b) => (b.disabled = false));
      btn.textContent = old;
    } finally {
      busy = false;
      await drawGame(id).catch(() => {});
    }
  };

  const on = (sel: string, label: string, fn: () => Promise<unknown>) => {
    const b = document.getElementById(sel) as HTMLButtonElement | null;
    b?.addEventListener("click", () => run(b, label, fn));
  };

  on("join", "Accepting…", async () => {
    const b = document.getElementById("join") as HTMLButtonElement;
    if (s.stake > 0n) await readyToStake(s.stake, (t) => (b.textContent = t));
    b.textContent = s.stake > 0n ? `Locking ${fmtC(s.stake)} cUSDT…` : "Accepting…";
    await sendFresh(() => writeGame().joinGame(id));
  });
  on("cancel", "Calling off…", () => sendFresh(() => writeGame().cancelGame(id)));
  on("claim", "Claiming…", () => sendFresh(() => writeGame().claimTimeout(id)));
  on("myBal", "Decrypting…", async () => {
    const v = await myBalance();
    act.insertAdjacentHTML(
      "beforeend",
      `<p class="hint">Your cUSDT balance: ${fmtC(v)}. Decrypted only in this browser.</p>`,
    );
  });
  on("peek", "Decrypting your crates…", async () => {
    const handles: string[] = [...(await retry(() => readGame.getCrates(id, pin())))];
    const vals = await decryptMine(handles);
    crateCache.set(
      handles.join(),
      handles.map((h) => Number(vals[h])),
    );
  });
  const decl = document.getElementById("decl") as HTMLInputElement | null;
  if (decl) {
    const load = Number(decl.value);
    decl.addEventListener("input", () => {
      const v = Number(decl.value);
      document.getElementById("declOut")!.textContent = String(v);
      document.getElementById("duty")!.textContent = String(v);
      document.getElementById("truth")!.textContent = v >= load ? "telling the truth" : `hiding ${load - v}`;
      const odds = document.getElementById("odds");
      if (odds) odds.textContent = botOdds(v);
    });
  }
  on("sign", "Sending your manifest…", async () => {
    const b = document.getElementById("sign") as HTMLButtonElement;
    await sendFresh(() => writeGame().declare(id, Number(decl!.value)));
    if (s.vsBot) await settle(id, PHASE.Reveal, (t) => (b.textContent = t));
  });
  on("pass", "Waving through…", async () => {
    const b = document.getElementById("pass") as HTMLButtonElement;
    await sendFresh(() => writeGame().customs(id, false));
    // Waving through the last ship starts the final count: record the winner from here, like after an inspection.
    if ((await readState(id)).phase === PHASE.FinalReveal)
      await settle(id, PHASE.FinalReveal, (t) => (b.textContent = t));
  });
  on("inspect", "Inspecting…", async () => {
    const b = document.getElementById("inspect") as HTMLButtonElement;
    await sendFresh(() => writeGame().customs(id, true));
    await settle(id, PHASE.Reveal, (t) => (b.textContent = t));
  });
  on("settle", "Opening…", () => {
    const b = document.getElementById("settle") as HTMLButtonElement;
    return settle(id, s.phase, (t) => (b.textContent = t));
  });
  on("myCargo", "Decrypting…", async () => {
    const h: string = await retry(() => readGame.getCargo(id, myIdx, pin()));
    const v = await decryptMine([h]);
    act.insertAdjacentHTML(
      "beforeend",
      `<p class="hint">You got ${v[h]} units through. This number exists only in your browser.</p>`,
    );
  });
}

/** Fetch the KMS-signed decryption and submit it. Anyone can do this; the contract checks the signatures. */
async function settle(id: number, phase: number, say: (t: string) => void = () => {}) {
  say(phase === PHASE.FinalReveal ? "Comparing hidden totals…" : "Customs is deciding…");
  const handle: string = await retry(() => readGame.getPending(id, pin()));
  const r = await decryptPublic(handle);
  say(phase === PHASE.FinalReveal ? "Recording the winner…" : "Breaking the seal…");
  const c = writeGame();
  try {
    // Gas estimation can hit a node that has not seen the reveal request yet, so retry a few times.
    await retry(
      () =>
        send(
          phase === PHASE.FinalReveal
            ? c.finalize(id, r.cleartexts, r.proof)
            : c.resolveRound(id, r.cleartexts, r.proof),
        ),
      6,
      3000,
    );
  } catch (e) {
    // If the opponent already submitted the same proof, the round moved on and there is nothing to do.
    const now = await readState(id);
    if (now.phase === phase) throw e;
  }
  const s = await readState(id);
  if (s.phase === PHASE.FinalReveal) await settle(id, PHASE.FinalReveal, say);
}

// ---------------------------------------------------------------- replay and verify (no wallet)

async function replay(id: number) {
  render(`<p class="muted">Reading match ${id} from Sepolia…</p>`);
  const m = await loadMatch(id);
  if (!m.players) return render(`<p>No match ${id} on this contract.</p><a class="btn" href="./">Back</a>`);
  const name = (a?: string) => (!a ? "" : a === ZeroAddress ? "Customs bot" : short(a));
  const result = m.tie ? "Draw" : m.winner ? `${name(m.winner)} won${m.byTimeout ? " on timeout" : ""}` : "In progress";
  const rows = m.rounds
    .map(
      (r) => `<tr>
        <td>${r.round}</td>
        <td>${name(r.smuggler)}</td>
        <td>${r.declared ?? "…"}</td>
        <td>${r.outcome === undefined ? "…" : OUTCOME_LABEL[r.outcome]}</td>
        <td>${r.chips ? r.chips.join(" : ") : ""}</td>
        <td>${
          r.revealHandle
            ? `<button class="ghost verify" data-h="${r.revealHandle}" data-o="${r.outcome}" type="button">Verify</button>`
            : `<span class="muted small">nothing revealed</span>`
        }
          ${r.declareTx ? `<a class="small" href="${txLink(r.declareTx)}" target="_blank" rel="noopener">tx</a>` : ""}</td>
      </tr>`,
    )
    .join("");
  render(`
    <section>
      <h1>Match ${id}</h1>
      <p class="lede">${name(m.players[0])} against ${name(m.players[1])}. ${result}. Everything below is read from public Sepolia events. No wallet needed.</p>
      <div class="cards">
        <div class="card"><div class="big-number">0</div><p class="muted small">cargo values ever made public in this match</p></div>
        <div class="card"><div class="big-number">${m.publicDecryptions}</div><p class="muted small">public decryptions in total. Each one is a code (passed, honest, caught) or the winner, never a cargo amount</p></div>
        <div class="card"><div class="big-number">${m.rounds.filter((r) => r.outcome === 0).length}</div><p class="muted small">ships waved through and never opened</p></div>
      </div>
      <div class="table-wrap" style="margin-top:24px">
        <table>
          <thead><tr><th>Round</th><th>Smuggler</th><th>Declared</th><th>Outcome</th><th>Chips</th><th>Check</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
      <h3>What "Verify" does</h3>
      <p class="muted">It asks Zama's relayer to decrypt that round's public handle again and checks two things: the value matches the
      outcome the contract recorded, and the KMS signatures are present. The contract itself already refused anything without valid signatures
      (<code>FHE.checkSignatures</code>). The crates are generated with <code>FHE.randEuint8(4)</code> inside the transaction that starts the round:
      <a href="${m.rounds[0]?.startTx ? txLink(m.rounds[0].startTx) : "#"}" target="_blank" rel="noopener">first round</a>.</p>
      <div id="verifyOut" aria-live="polite"></div>
      <a class="btn ghost" href="./">Back</a>
    </section>`);
  document.querySelectorAll<HTMLButtonElement>(".verify").forEach((b) =>
    b.addEventListener("click", async () => {
      b.disabled = true;
      b.textContent = "Checking…";
      try {
        const r = await decryptPublic(b.dataset.h!);
        const ok = String(r.value) === b.dataset.o;
        b.outerHTML = `<span class="${ok ? "ok" : "bad"}">${ok ? "Matches" : "Mismatch"} · ${OUTCOME_LABEL[r.value]} · ${r.ms} ms</span>`;
      } catch (e) {
        b.disabled = false;
        b.textContent = "Retry";
        showError(e, document.getElementById("verifyOut")!);
      }
    }),
  );
}

// ---------------------------------------------------------------- router

if (practiceOn()) {
  installPracticeWallet(import.meta.env.VITE_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com");
} else if (import.meta.env.DEV && import.meta.env.VITE_DEV_MNEMONIC) {
  const { installDevWallet } = await import("./devwallet");
  installDevWallet(
    import.meta.env.VITE_DEV_MNEMONIC,
    import.meta.env.VITE_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com",
  );
}

if (window.ethereum?.on) window.ethereum.on("accountsChanged", () => location.reload());
// Reconnect silently if this site was already allowed to see the account.
if (window.ethereum) {
  try {
    const accts = (await window.ethereum.request({ method: "eth_accounts" })) as string[];
    if (accts.length) await ensureWallet();
  } catch {
    /* stay disconnected */
  }
}
const gameId = Number(params.get("game"));
const replayId = Number(params.get("replay"));
if (params.has("how")) how();
else if (replayId) replay(replayId).catch((e) => showError(e));
else if (gameId) game(gameId).catch((e) => showError(e));
else home();
window.addEventListener("beforeunload", () => poll && clearInterval(poll));
