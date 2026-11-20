"""Manifest balance: equilibrium of one round (CFR) and 6-round matches.

Round: cargo s = sum of 4 crates, each 0..3 uniform (randEuint8(4)).
The smuggler declares D (0..12) and pays D duty to customs.
Customs: wave through or inspect.
  pass:                    smuggler +s (hidden)
  inspect, honest s<=D:    smuggler +s, customs pays HONEST_BONUS
  inspect, lying s>D:      cargo confiscated, smuggler pays FINE
Zero-sum between the two players.
"""
import itertools, random, sys, json

MAXS = 12
HONEST_BONUS = int(sys.argv[1]) if len(sys.argv) > 1 else 4
FINE = int(sys.argv[2]) if len(sys.argv) > 2 else 6
CARGO = int(sys.argv[3]) if len(sys.argv) > 3 else 1  # points per unit of cargo
DUTY = int(sys.argv[4]) if len(sys.argv) > 4 else 1  # duty per declared unit

# distribution of s
dist = [0] * (MAXS + 1)
for boxes in itertools.product(range(4), repeat=4):
    dist[sum(boxes)] += 1
tot = sum(dist)
P = [d / tot for d in dist]


def payoff(s, D, inspect):
    """Change of the smuggler score: cargo plus transfers (customs gets minus the transfers)."""
    if not inspect:
        return CARGO * s - DUTY * D
    if s <= D:
        return CARGO * s - DUTY * D + HONEST_BONUS
    return -DUTY * D - FINE


def rel(s, D, inspect):
    """Change of the score DIFFERENCE (smuggler minus customs): cargo + 2 * transfers.
    The match is decided on this, so the equilibrium is searched on it too."""
    cargo = CARGO * s if (not inspect or s <= D) else 0
    transfer = payoff(s, D, inspect) - cargo
    return cargo + 2 * transfer


# CFR: the smuggler's infoset is s, customs' infoset is D
regS = [[0.0] * (MAXS + 1) for _ in range(MAXS + 1)]
sumS = [[0.0] * (MAXS + 1) for _ in range(MAXS + 1)]
regC = [[0.0, 0.0] for _ in range(MAXS + 1)]
sumC = [[0.0, 0.0] for _ in range(MAXS + 1)]


def strat(reg):
    pos = [max(r, 0) for r in reg]
    z = sum(pos)
    return [p / z for p in pos] if z > 0 else [1 / len(reg)] * len(reg)


ITER = 20000
for it in range(ITER):
    sigS = [strat(regS[s]) for s in range(MAXS + 1)]
    sigC = [strat(regC[D]) for D in range(MAXS + 1)]
    # smuggler
    for s in range(MAXS + 1):
        u = [sigC[D][0] * rel(s, D, False) + sigC[D][1] * rel(s, D, True) for D in range(MAXS + 1)]
        ev = sum(sigS[s][D] * u[D] for D in range(MAXS + 1))
        for D in range(MAXS + 1):
            regS[s][D] += P[s] * (u[D] - ev)
            sumS[s][D] += P[s] * sigS[s][D]
    # customs (minimises the smuggler payoff)
    for D in range(MAXS + 1):
        reach = [P[s] * sigS[s][D] for s in range(MAXS + 1)]
        u = [-sum(reach[s] * rel(s, D, a) for s in range(MAXS + 1)) for a in (False, True)]
        ev = sum(sigC[D][a] * u[a] for a in (0, 1))
        for a in (0, 1):
            regC[D][a] += u[a] - ev
            sumC[D][a] += sum(reach) * sigC[D][a]

avgS = [[x / max(sum(row), 1e-12) for x in row] for row in sumS]
avgC = [[x / max(sum(row), 1e-12) for x in row] for row in sumC]
inspect_p = [avgC[D][1] for D in range(MAXS + 1)]


def value(sS, pI):
    return sum(P[s] * sum(sS[s][D] * ((1 - pI[D]) * rel(s, D, False) + pI[D] * rel(s, D, True))
                          for D in range(MAXS + 1)) for s in range(MAXS + 1))


v = value(avgS, inspect_p)
lie_rate = sum(P[s] * sum(avgS[s][D] for D in range(s)) for s in range(MAXS + 1))
reachD = [sum(P[s] * avgS[s][D] for s in range(MAXS + 1)) for D in range(MAXS + 1)]
insp_rate = sum(reachD[D] * inspect_p[D] for D in range(MAXS + 1))

# bot customs: inspection probability quantised to k/16 (randEuint8(16) < k)
bot_k = [round(p * 16) for p in inspect_p]
bot_p = [k / 16 for k in bot_k]
# smuggler best response against the bot and against the equilibrium
br_bot = sum(P[s] * max((1 - bot_p[D]) * rel(s, D, False) + bot_p[D] * rel(s, D, True) for D in range(MAXS + 1)) for s in range(MAXS + 1))
br_eq = sum(P[s] * max((1 - inspect_p[D]) * rel(s, D, False) + inspect_p[D] * rel(s, D, True) for D in range(MAXS + 1)) for s in range(MAXS + 1))

# ---- 6-round matches, roles alternate ----
rng = random.Random(42)


def draw_s():
    return sum(rng.randrange(4) for _ in range(4))


def pick(probs):
    r, acc = rng.random(), 0.0
    for i, p in enumerate(probs):
        acc += p
        if r <= acc:
            return i
    return len(probs) - 1


SMUG = {
    "eq": lambda s: pick(avgS[s]),
    "honest": lambda s: s,
    "liar0": lambda s: 0,
    "halve": lambda s: s // 2,
}
CUST = {
    "eq": lambda D: rng.random() < inspect_p[D],
    "bot": lambda D: rng.randrange(16) < bot_k[D],
    "always": lambda D: True,
    "never": lambda D: False,
    "low_only": lambda D: D <= 4,
}


def match(a, b):
    """a, b = (smuggler_policy, customs_policy). Returns 1, 0.5 or 0 for a."""
    score = [0, 0]
    for r in range(6):
        sm, cu = (0, 1) if r % 2 == 0 else (1, 0)
        pol = [a, b]
        s = draw_s()
        D = SMUG[pol[sm][0]](s)
        ins = CUST[pol[cu][1]](D)
        x = payoff(s, D, ins)
        score[sm] += x
        score[cu] -= x - (CARGO * s if (not ins or s <= D) else 0)  # customs gets duty and fines, not cargo
    return 1.0 if score[0] > score[1] else 0.5 if score[0] == score[1] else 0.0


def winrate(a, b, n=10000):
    return sum(match(a, b) for _ in range(n)) / n


players = {
    "EQ": ("eq", "eq"),
    "Honest": ("honest", "eq"),
    "Liar": ("liar0", "eq"),
    "Halver": ("halve", "eq"),
    "Paranoid": ("eq", "always"),
    "Trusting": ("eq", "never"),
    "LowOnly": ("eq", "low_only"),
}
res = {name: round(winrate(pol, players["EQ"]), 3) for name, pol in players.items() if name != "EQ"}
res_bot = {name: round(winrate((pol[0], "eq"), ("eq", "bot")), 3) for name, pol in players.items() if name in ("EQ", "Honest", "Liar", "Halver")}

out = {
    "HONEST_BONUS": HONEST_BONUS, "FINE": FINE, "CARGO": CARGO, "DUTY": DUTY,
    "round_value_for_smuggler": round(v, 3),
    "lie_rate": round(lie_rate, 3), "inspect_rate": round(insp_rate, 3),
    "inspect_p_by_D": [round(p, 2) for p in inspect_p],
    "bot_k_of_16": bot_k,
    "best_response_vs_bot": round(br_bot, 3), "best_response_vs_eq": round(br_eq, 3),
    "winrate_vs_EQ_6rounds": res,
    "winrate_vs_BOT_customs": res_bot,
}
print(json.dumps(out, ensure_ascii=False, indent=1))

# exploitability: how much a best-response customs gains over the equilibrium one
br_cust = sum(min(sum(P[s] * avgS[s][D] * rel(s, D, a) for s in range(MAXS + 1)) for a in (False, True)) for D in range(MAXS + 1))
print("EXPLOIT", round(v - br_cust, 4), round(br_eq - v, 4))
# mean score difference per match (not win rate) for Trusting vs EQ
def mean_diff(a, b, n=20000):
    tot = 0
    for _ in range(n):
        score = [0, 0]
        for r in range(6):
            sm, cu = (0, 1) if r % 2 == 0 else (1, 0)
            pol = [a, b]; s = draw_s(); D = SMUG[pol[sm][0]](s); ins = CUST[pol[cu][1]](D)
            x = payoff(s, D, ins); score[sm] += x; score[cu] -= x - (CARGO * s if (not ins or s <= D) else 0)
        tot += score[0] - score[1]
    return tot / n
print("MEANDIFF Trusting-EQ", round(mean_diff(players["Trusting"], players["EQ"]), 3), "Paranoid-EQ", round(mean_diff(players["Paranoid"], players["EQ"]), 3))
