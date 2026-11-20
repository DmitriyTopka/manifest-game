# Balance simulation

`balance.py` finds the equilibrium of a single round and then plays 10,000 six-round matches for a handful of simple
strategies.

```bash
python3 sim/balance.py            # defaults: honest bonus 4, fine 6, cargo 1, duty 1
python3 sim/balance.py 4 6 1 1    # same, explicit
```

How it works. One round is a zero-sum game on the score difference, solved with counterfactual regret minimisation
(20,000 iterations). The smuggler knows the cargo, customs only sees the declaration. Exploitability of the result is
about 0.02 points per round, so it is a real equilibrium and not a guess.

What came out with the shipped numbers (bonus 4, fine 6):

| Strategy against the equilibrium player | Match win rate |
| --------------------------------------- | -------------- |
| Never inspect                           | 52.9%          |
| Inspect only low declarations           | 50.7%          |
| Always inspect                          | 49.2%          |
| Always declare the truth                | 42.8%          |
| Declare half                            | 29.0%          |
| Always declare 0                        | 25.4%          |

At equilibrium smugglers lie about 28% of the time and customs inspects about 23% of ships. No simple rule wins more
than 53%, which was the target (60% was the limit we set before writing the contract).

The customs bot uses the equilibrium inspection odds rounded to sixteenths, one per declaration 0..12:
`12 10 8 7 5 4 2 1 2 2 4 7 8`. These are the `botThreshold` values in the contract. Against the bot, the equilibrium
smuggler wins 50.2%, an always-honest smuggler 43.5% and an always-lying one 23.5%.

We also tried making cargo worth 3 points per unit. Lying dropped to 8-12% and the game got boring, so cargo stays at 1.
