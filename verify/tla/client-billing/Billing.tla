------------------------------- MODULE Billing -------------------------------
(***************************************************************************)
(* Membership, instant alerts and checkout in one page lifetime: the      *)
(* sign-in check, the membership fetch, the instant-alerts save, choosing  *)
(* a plan, coming Back from Stripe, signing out, and an owner change.      *)
(* Code: apps/web/src/client/billing/update.ts signedIn (38), signedOut    *)
(* (48), entered (58), fetched (74), ClickedChoosePlan (108),              *)
(* CompletedSetInstantAlerts (131), FailedBillingAction (140),             *)
(* ReturnedFromRedirect (148), ToggledInstantAlerts (156);                 *)
(* billing/command.ts restoredFromCache (28), FetchMembership (75),        *)
(* SetInstantAlerts (117); board/update.ts followedBilling (686),          *)
(* GotAccountMessage ownerLeft (1069).                                     *)
(* Every request carries the generation it was sent in; sign-out and an   *)
(* owner change bump it, so an older reply is dropped.                     *)
(* Sign-out is folded into one step (SignOut, CompletedSignOut, session    *)
(* check answers signed out), during which replies may still arrive.       *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

VARIABLES
  plan,        \* the signed-in reader's real plan: "Free" or "Pro"
  session,     \* "checking", "in", "out"
  membership,  \* "Unknown", "Loading", "Free", "Pro", "Failed"
  action,      \* "Idle", "Redirecting", "Saving", "Problem"
  gen,         \* billing.generation, bumped by signedOut and owner change
  pending,     \* requests in flight: kind, generation sent in, owner's plan
  checkouts,   \* checkout requests in flight: the generation they were sent in
  away,        \* the page went to Stripe and sits in the back-forward cache
  sent         \* bound on requests

vars == <<plan, session, membership, action, gen, pending, checkouts, away, sent>>

Init ==
  /\ plan \in {"Free", "Pro"} /\ session = "checking" /\ membership = "Unknown"
  /\ action = "Idle" /\ gen = 0 /\ pending = {} /\ checkouts = {}
  /\ away = FALSE /\ sent = 0

AtRest == action \in {"Idle", "Problem"}

Ask(kind, g) ==
  /\ pending' = pending \cup {[kind |-> kind, gen |-> g, plan |-> plan, n |-> sent]}
  /\ sent' = sent + 1

SessionSaysSignedIn ==
  /\ session = "checking" /\ session' = "in"
  /\ membership' = IF membership = "Unknown" THEN "Loading" ELSE membership
  /\ Ask("fetch", gen)
  /\ UNCHANGED <<plan, action, gen, checkouts, away>>

\* Account or Pricing page entered while signed in: entered fetches again
\* and clears a shown Problem, but keeps a checkout that is opening.
ReaderOpensAccount ==
  /\ session = "in" /\ sent < 3 /\ ~away
  /\ action' = IF action = "Problem" THEN "Idle" ELSE action
  /\ Ask("fetch", gen)
  /\ UNCHANGED <<plan, session, membership, gen, checkouts, away>>

ReaderSignsOut ==
  /\ session = "in" /\ session' = "out" /\ ~away
  /\ membership' = "Unknown" /\ action' = "Idle" /\ gen' = gen + 1
  /\ UNCHANGED <<plan, pending, checkouts, away, sent>>

\* Another account signs in without a sign-out in this tab: GotAccountMessage
\* sees a new owner and resets billing like sign-out, then fetches again.
OwnerChanges ==
  /\ session = "in" /\ ~away /\ sent < 3
  /\ plan' \in {"Free", "Pro"}
  /\ gen' = gen + 1 /\ membership' = "Loading" /\ action' = "Idle"
  /\ pending' = pending \cup {[kind |-> "fetch", gen |-> gen + 1, plan |-> plan', n |-> sent]}
  /\ sent' = sent + 1
  /\ UNCHANGED <<session, checkouts, away>>

\* A fetch reply carries the owner's plan; a save reply carries it too and
\* ends Saving. Either is dropped when its generation is stale.
ReplyArrives ==
  \E p \in pending :
    /\ pending' = pending \ {p}
    /\ membership' = IF p.gen = gen THEN p.plan ELSE membership
    /\ action' = IF p.gen = gen /\ p.kind = "save" THEN "Idle" ELSE action
    /\ UNCHANGED <<plan, session, gen, checkouts, away, sent>>

SaveFails ==
  \E p \in pending :
    /\ p.kind = "save"
    /\ pending' = pending \ {p}
    /\ action' = IF p.gen = gen THEN "Problem" ELSE action
    /\ UNCHANGED <<plan, session, membership, gen, checkouts, away, sent>>

ReaderTogglesAlerts ==
  /\ session = "in" /\ membership \in {"Free", "Pro"} /\ AtRest /\ ~away
  /\ sent < 3
  /\ action' = "Saving"
  /\ Ask("save", gen)
  /\ UNCHANGED <<plan, session, membership, gen, checkouts, away>>

ReaderChoosesPlan ==
  /\ session = "in" /\ membership = "Free" /\ AtRest /\ ~away /\ sent < 3
  /\ action' = "Redirecting"
  /\ checkouts' = checkouts \cup {[gen |-> gen, n |-> sent]} /\ sent' = sent + 1
  /\ UNCHANGED <<plan, session, membership, gen, pending, away>>

CheckoutFails ==
  \E c \in checkouts :
    /\ checkouts' = checkouts \ {c}
    /\ action' = IF c.gen = gen THEN "Problem" ELSE action
    /\ UNCHANGED <<plan, session, membership, gen, pending, away, sent>>

CheckoutOpens ==
  \E c \in checkouts :
    /\ checkouts' = checkouts \ {c} /\ away' = TRUE
    /\ UNCHANGED <<plan, session, membership, action, gen, pending, sent>>

\* Browser Back restores the page from the back-forward cache; pageshow
\* with persisted set sends ReturnedFromRedirect.
ReaderComesBack ==
  /\ away /\ away' = FALSE
  /\ action' = IF action = "Redirecting" THEN "Idle" ELSE action
  /\ UNCHANGED <<plan, session, membership, gen, pending, checkouts, sent>>

Done == pending = {} /\ checkouts = {} /\ ~away /\ UNCHANGED vars

Next ==
  \/ SessionSaysSignedIn \/ ReaderOpensAccount \/ ReaderSignsOut
  \/ OwnerChanges \/ ReplyArrives \/ SaveFails \/ ReaderTogglesAlerts
  \/ ReaderChoosesPlan \/ CheckoutFails \/ CheckoutOpens \/ ReaderComesBack
  \/ Done

Spec == Init /\ [][Next]_vars

Bounded == gen <= 2

TypeOK ==
  /\ membership \in {"Unknown", "Loading", "Free", "Pro", "Failed"}
  /\ action \in {"Idle", "Redirecting", "Saving", "Problem"}

\* After signing out, the header shows Pricing, not a Pro badge.
NoProBadgeSignedOut == session = "out" => membership # "Pro"

\* The badge never claims Pro for a reader who does not have it.
BadgeTellsTruth == membership = "Pro" => plan = "Pro"

\* A double click on a plan opens one Stripe checkout, not two. A reset for
\* a new owner starts a new generation, so the bound is per generation.
OneCheckoutAtATime ==
  \A g \in 0..gen : Cardinality({c \in checkouts : c.gen = g}) <= 1

\* Back from Stripe, the plan buttons work again.
BackFromStripeCanRetry == (~away /\ checkouts = {}) => action # "Redirecting"
=============================================================================
