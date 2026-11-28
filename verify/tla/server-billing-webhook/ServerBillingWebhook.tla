------------------------- MODULE ServerBillingWebhook -------------------------
EXTENDS Naturals

Events == {"created", "cancel", "resume", "deleted"}

RealOrder == [created |-> 0, cancel |-> 1, resume |-> 2, deleted |-> 3]
Second == [created |-> 0, cancel |-> 1, resume |-> 1, deleted |-> 1]
\* Code ranks doubled to stay natural: created 0, update 1, resume 1.5,
\* deleted 2 (packages/billing/src/webhook.ts rankOf). A deletion stored
\* before resumes had their own rank holds rank 2 too, so it is "deleted".
\* A resume carries previous_attributes showing the cancel it undoes.
Rank == [created |-> 0, cancel |-> 2, resume |-> 3, deleted |-> 4]
Renews == [created |-> TRUE, cancel |-> FALSE, resume |-> TRUE, deleted |-> FALSE]

VARIABLES idRank, present, delivered, stored

vars == <<idRank, present, delivered, stored>>

Newer(e, f) ==
  \/ Second[e] > Second[f]
  \/ Second[e] = Second[f] /\ Rank[e] > Rank[f]
  \/ Second[e] = Second[f] /\ Rank[e] = Rank[f] /\ idRank[e] > idRank[f]

\* The deletion's id sorts lowest, so only its rank can let it win a tie.
Init ==
  /\ idRank \in {[created |-> 1, cancel |-> 2, resume |-> 3, deleted |-> 0],
                 [created |-> 1, cancel |-> 3, resume |-> 2, deleted |-> 0]}
  /\ present \in {{"created", "cancel", "resume"}, Events}
  /\ delivered = [e \in Events |-> 0]
  /\ stored = "none"

StripeDelivers(e) ==
  /\ e \in present
  /\ delivered[e] < 2
  /\ delivered' = [delivered EXCEPT ![e] = @ + 1]
  /\ stored' = IF stored = "none" \/ Newer(e, stored) THEN e ELSE stored
  /\ UNCHANGED <<idRank, present>>

Done ==
  /\ \A e \in present : delivered[e] >= 1
  /\ UNCHANGED vars

Next ==
  \/ \E e \in Events : StripeDelivers(e)
  \/ Done

Spec == Init /\ [][Next]_vars

TypeOK == stored \in Events \cup {"none"}

Latest(S) == CHOOSE e \in S : \A f \in S : RealOrder[f] <= RealOrder[e]

Seen == {e \in Events : delivered[e] > 0}

AccountShowsLatestChange ==
  (\A e \in present : delivered[e] >= 1) =>
    Renews[stored] = Renews[Latest(present)]

NoRollbackToEarlierSecond ==
  Seen # {} => Second[stored] = Second[Latest(Seen)]
=============================================================================
