---------------------------- MODULE ServerCheckout ----------------------------
EXTENDS Naturals, FiniteSets

CONSTANTS WebhookWithinSessionLife

Tabs == {"t1", "t2"}

VARIABLES tab, slot, owner, subs, applied

vars == <<tab, slot, owner, subs, applied>>

Pro == applied > 0

Init ==
  /\ tab = [t \in Tabs |-> "pricing"]
  /\ slot = "free"
  /\ owner = "none"
  /\ subs = 0
  /\ applied = 0

MemberStartsCheckout(t) ==
  /\ tab[t] = "pricing"
  /\ slot # "opening"
  /\ IF Pro
       THEN /\ tab' = [tab EXCEPT ![t] = "refused"]
            /\ UNCHANGED <<slot, owner>>
     ELSE IF slot = "free"
       THEN /\ tab' = [tab EXCEPT ![t] = "opening"]
            /\ slot' = "opening"
            /\ owner' = t
     ELSE /\ tab' = [tab EXCEPT ![t] = "checkout"]
          /\ UNCHANGED <<slot, owner>>
  /\ UNCHANGED <<subs, applied>>

StripeOpensSession(t) ==
  /\ tab[t] = "opening"
  /\ slot \in {"opening", "free"}
  /\ owner = t
  /\ tab' = [tab EXCEPT ![t] = "checkout"]
  /\ slot' = "open"
  /\ UNCHANGED <<owner, subs, applied>>

StripeFails(t) ==
  /\ tab[t] = "opening"
  /\ tab' = [tab EXCEPT ![t] = "pricing"]
  /\ slot' = IF slot = "opening" /\ owner = t THEN "free" ELSE slot
  /\ UNCHANGED <<owner, subs, applied>>

ClaimLapses ==
  /\ slot = "opening"
  /\ slot' = "free"
  /\ UNCHANGED <<tab, owner, subs, applied>>

MemberPaysInStripe(t) ==
  /\ tab[t] = "checkout"
  /\ slot = "open"
  /\ tab' = [tab EXCEPT ![t] = "paid"]
  /\ slot' = "paid"
  /\ subs' = subs + 1
  /\ UNCHANGED <<owner, applied>>

\* With WebhookWithinSessionLife, Stripe delivers the webhook within the
\* 35-minute session life, so a paid session never expires before the site
\* records the subscription. The mutation config drops that assumption.
SessionExpires ==
  /\ slot \in {"open", "paid"}
  /\ (WebhookWithinSessionLife /\ slot = "paid") => applied = subs
  /\ slot' = "free"
  /\ tab' = [t \in Tabs |-> IF tab[t] = "checkout" THEN "pricing" ELSE tab[t]]
  /\ UNCHANGED <<owner, subs, applied>>

WebhookGrantsPro ==
  /\ applied < subs
  /\ applied' = applied + 1
  /\ UNCHANGED <<tab, slot, owner, subs>>

MemberAbandons(t) ==
  /\ tab[t] = "checkout"
  /\ tab' = [tab EXCEPT ![t] = "abandoned"]
  /\ UNCHANGED <<slot, owner, subs, applied>>

Done ==
  /\ \A t \in Tabs : tab[t] \in {"paid", "refused", "abandoned"}
  /\ applied = subs
  /\ UNCHANGED vars

Next ==
  \/ \E t \in Tabs :
       \/ MemberStartsCheckout(t)
       \/ StripeOpensSession(t)
       \/ StripeFails(t)
       \/ MemberPaysInStripe(t)
       \/ MemberAbandons(t)
  \/ ClaimLapses
  \/ SessionExpires
  \/ WebhookGrantsPro
  \/ Done

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ slot \in {"free", "opening", "open", "paid"}
  /\ owner \in Tabs \cup {"none"}
  /\ subs \in 0..2
  /\ applied \in 0..subs

ChargedForOneProAtMost == subs <= 1

ProMemberCannotStartCheckout ==
  \A t \in Tabs : tab[t] = "refused" => Pro

OnlyTheOpenSessionIsShown ==
  \A t \in Tabs : tab[t] = "checkout" => slot \in {"open", "paid"}
=============================================================================
