# L1: the duplicate check hid real jobs

## The bug

The same job often shows up on a company board and on two aggregators, so the board shows it once. To find those copies it built a key from the company and title. The key kept only ASCII letters, digits and `|`. So a role at 株式会社メルカリ and the same title at ソニー株式会社 got one key, and one of them vanished from the board. "Engineering Manager, C++" and "Engineering Manager, C" did too. So did "Acme | Labs" with "Engineering Manager" and "Acme" with "Labs | Engineering Manager".

## How we found it

We copied the key and the collapse into Lean 4. The collapse proofs held, and `decide` produced the three collisions. The drift test checks that TypeScript and Lean give the same keys.

## The fix

Each part is now NFKC-normalised and lowercased. It keeps letters, marks and digits in any script, plus `+` and `#`. The company drops `|` and the title keeps it, so the first `|` always splits the key cleanly. Lean proves two roles share a key only when both cleaned parts match. Lean also proves that an ASCII role without `+`, `#`, or `|` in the company keeps its old key.

## What we learned

The main risk was the rows already in D1, not the new rule. Feed rows rewrite their key on each refresh. The history tables keep old keys forever, so a renamed key would restart "open since" dates and repost counts. Keeping the ASCII key the same limits the change to a few rows, such as Grüns, Pokémon and Ōura in the board registry. For those rows, a small UPDATE moves the history to the new key when the role is next seen. No migration and no backfill.

## Follow-ups from review

A review found two ways the history move could go wrong. First, "Engineering Manager, C++" had the old key of a live "Engineering Manager, C", so the move took the C role's history. The move now runs only when no other live `jobs` row still has the old key. Second, two old keys could map to one new key, such as "Acme|Cloud" and "Acme Cloud". The second move was blocked, and its intel row aged into a fake ended stint. Now the old row folds into the new one in the same batch: earliest first-seen and stint start, latest last-seen, and the larger of the two sighting and repost counts. Then the old row is deleted. MAX, not SUM, because two copies of one role are usually seen in the same runs. A sum would count those runs twice.

NFKC turned "Acme™" into "acmetm". `™`, `℠` and `®` are now stripped first, in TypeScript and in Lean, and Lean proves the sign never splits a role from its plain name. Rows that #154 already keyed as `acmetm|…` move back on the next sighting.

A second review found the intel fold could write overlapping stints. A survivor that had reopened (previous stint, then a new one) and an older orphan stint gave a current stint that started before the previous one ended. The fold now keeps the earliest stint start only when the two current stints overlap and both previous stints end before it. Then it keeps whichever previous stint ended later. Otherwise the row whose stint started later (tie: later last seen) gives its stint start and previous stint as one unit. The orphan's older stint is dropped, but every merged row is a state the reopen statement could write.
