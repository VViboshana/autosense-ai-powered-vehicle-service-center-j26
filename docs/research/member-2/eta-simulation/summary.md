# Time engine: simulation results

Synthetic data from the workshop simulator (`shared/backend/src/modules/eta/sim`), **not** real workshop records.
It tests whether the engine's learning works, not how accurate it is at a real workshop.

## Headline (last 4 weeks of 90 working days, 20 simulated workshops)

| Ready-time prediction at check-in | Mean absolute error | Within ±30 min |
|---|---|---|
| Book times only (eta-v1) | 43.5 min (sd 6.2) | 57% |
| Learned pace (eta-learning-v1, relearned nightly) | 38.8 min (sd 4.3) | 61% |
| *Lower limit: best per-service factors in hindsight* | *38.6 min* | *61%* |

Error reduction: **11%**, which is
95% of what a per-service factor
could win at most. The rest of the error comes from each car, technician and surprise, which no per-service factor
can predict. Week by week: `weekly.csv`; the first 12 days: `first-days.csv`.

## Settings

- 9 bays, about 20 cars a day (Poisson), Monday to Saturday, 60% arriving 08:00-11:00, the rest until 16:00.
- First come, first served into the first free bay; plain clock time, labour only (like the engine).
- Service mix and minutes: `SERVICES` in simulate.ts (minutes = dealer standard labour times).
- Learning: factor = exp(sum ln(actual/book) / (jobs + 5)), jobs under 1/4 or over 4 times the book time left out (not real work times).

## Where the variation comes from

| Source | Spread (sd of ln) | Basis |
|---|---|---|
| Workshop pace per service (hidden, to be learned) | 0.2 | assumption |
| Vehicle model | 0.21 | **measured** from the dealer sheet (same operation, different models) |
| Technician (one per bay) | 0.1 | assumption |
| Everyday job-to-job | 0.2 | assumption |
| Surprise (x1.3-2.0) | 8% of jobs | assumption |

Only the workshop pace can be learned per service; the other sources are random for each job, so even a perfect
learner keeps some error. The fair test is the drop in error, and the real accuracy needs real timed jobs.
