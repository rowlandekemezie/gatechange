--------------------------- MODULE TrackerSession ---------------------------
(***************************************************************************)
(* The shortlist across sign-in, the "move them to your account" offer and *)
(* sign-out, with the browser list in localStorage.                        *)
(* Code: apps/web/src/client/board/update.ts followedSession,              *)
(* unsentChanges, queuedWrite, finishedWrite, movedShortlist,              *)
(* GotAccountMessage, CompletedSyncTracker, FailedSyncTracker,             *)
(* SucceededTrackerChange, shortlistWith, CompletedReadShortlist;          *)
(* board/command.ts SyncTracker, ImportStoredShortlist,                    *)
(* ForgetStoredShortlist, ReadShortlist, KeepUnsentMarks, WriteShortlist.  *)
(* Sign-out is folded into one step: the session check answers signed out  *)
(* after SignOut. Writes (import, change) form a lane inside the Remote    *)
(* tracker: one in flight (head), at most one waiting (queued). Sign-out   *)
(* drops the lane but keeps a waiting change in the browser list. A        *)
(* session check that names a different account resets the tracker.       *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

VARIABLES
  session,   \* "checking", "in", "out"
  owner,     \* account the session names: "A", or "B" after a switch
  tracker,   \* "Local" or "Remote"
  loaded,    \* Remote tracker has a server list
  offer,     \* "None", "Asking", "Moving", "Declined"
  rev,       \* model.trackerRevision
  pending,   \* in-flight commands: [kind, rev, jobs, owner]
  head,      \* revision of the write in flight in the lane, 0 when none
  queued,    \* the write waiting behind it, or NoWrite
  marks,     \* browser shortlist shown on screen (Local)
  stored,    \* localStorage jobs.shortlist.v1
  account,   \* jobs saved in an account
  tracked,   \* the reader tracked a job while signed in
  saved      \* jobs the reader saved in the browser after sign-out

vars == <<session, owner, tracker, loaded, offer, rev, pending, head, queued,
          marks, stored, account, tracked, saved>>

Cmd(kind, r, jobs) == [kind |-> kind, rev |-> r, jobs |-> jobs, owner |-> owner]

NoWrite == [kind |-> "none", rev |-> 0, jobs |-> {}, owner |-> "none"]

\* ImportStoredShortlist reads localStorage when it runs, not when it queues.
Sent(w) == IF w.kind = "import" THEN [w EXCEPT !.jobs = stored] ELSE w

Init ==
  /\ session = "checking" /\ owner = "A" /\ tracker = "Local" /\ loaded = FALSE
  /\ offer = "None" /\ rev = 0
  /\ pending = {[kind |-> "read", rev |-> 0, jobs |-> {}, owner |-> "A"]}
  /\ head = 0 /\ queued = NoWrite
  /\ marks = {} /\ stored = {"old"} /\ account = {} /\ tracked = FALSE
  /\ saved = {}

\* queuedWrite: send now when the lane is idle, otherwise wait.
Enqueue(kind) ==
  /\ rev' = rev + 1
  /\ IF head = 0
       THEN /\ head' = rev + 1
            /\ pending' = pending \cup {Sent(Cmd(kind, rev + 1, {}))}
            /\ UNCHANGED queued
       ELSE /\ queued' = Cmd(kind, rev + 1, {})
            /\ UNCHANGED <<head, pending>>

\* finishedWrite: the head answered; send the waiting write, if any.
Advance(p) ==
  IF queued = NoWrite
    THEN /\ head' = 0 /\ pending' = pending \ {p} /\ UNCHANGED queued
    ELSE /\ head' = queued.rev
         /\ pending' = (pending \ {p}) \cup {Sent(queued)}
         /\ queued' = NoWrite

IsHead(p) == tracker = "Remote" /\ p.rev = head

Dropped(p) == pending' = pending \ {p} /\ UNCHANGED <<head, queued>>

\* ReadShortlist, or KeepUnsentMarks when the read carries unsent jobs.
BrowserListRead ==
  \E p \in pending :
    /\ p.kind = "read"
    /\ stored' = stored \cup p.jobs
    /\ marks' = stored \cup p.jobs
    /\ pending' = pending \ {p}
    /\ UNCHANGED <<session, owner, tracker, loaded, offer, rev, head, queued, account, tracked, saved>>

SessionSaysSignedIn ==
  /\ session = "checking"
  /\ session' = "in" /\ tracker' = "Remote" /\ loaded' = FALSE
  /\ offer' = "None" /\ rev' = rev + 1
  /\ pending' = pending \cup {Cmd("sync", rev + 1, {})}
  /\ UNCHANGED <<owner, head, queued, marks, stored, account, tracked, saved>>

SessionSaysSignedOut ==
  /\ session = "checking"
  /\ session' = "out"
  /\ UNCHANGED <<owner, tracker, loaded, offer, rev, pending, head, queued, marks, stored, account, tracked, saved>>

\* GotAccountMessage with sameOwner false while signed in: the tracker goes
\* Local and followedSession loads a fresh one, so A's lane is gone.
SessionSaysOtherAccount ==
  /\ session = "in" /\ owner = "A"
  /\ owner' = "B" /\ tracker' = "Remote" /\ loaded' = FALSE
  /\ offer' = "None" /\ rev' = rev + 1
  /\ head' = 0 /\ queued' = NoWrite
  /\ pending' = pending \cup {[kind |-> "sync", rev |-> rev + 1, jobs |-> {}, owner |-> "B"]}
  /\ UNCHANGED <<session, marks, stored, account, tracked, saved>>

\* A plain sync counts only while Remote and current; it never clears Moving.
SyncAnswers ==
  \E p \in pending :
    /\ p.kind = "sync"
    /\ pending' = pending \ {p}
    /\ IF tracker = "Remote" /\ p.rev = rev
         THEN /\ marks' = {} /\ loaded' = TRUE
              /\ offer' = IF offer \in {"Declined", "Moving"} THEN offer
                          ELSE IF Cardinality(stored) > 0 THEN "Asking" ELSE "None"
         ELSE UNCHANGED <<marks, loaded, offer>>
    /\ UNCHANGED <<session, owner, tracker, rev, head, queued, stored, account, tracked, saved>>

ReaderMovesBrowserJobs ==
  /\ tracker = "Remote" /\ offer = "Asking"
  /\ offer' = "Moving"
  /\ Enqueue("import")
  /\ UNCHANGED <<session, owner, tracker, loaded, marks, stored, account, tracked, saved>>

\* The import adds the jobs it read. Only the head's reply, while Remote,
\* clears localStorage (ForgetStoredShortlist); a late reply leaves it alone.
ImportAnswers ==
  \E p \in pending :
    /\ p.kind = "import"
    /\ account' = account \cup p.jobs
    /\ IF IsHead(p)
         THEN /\ Advance(p) /\ marks' = {} /\ loaded' = TRUE /\ stored' = {}
              /\ offer' = IF offer = "Declined" THEN "Declined" ELSE "None"
         ELSE /\ UNCHANGED <<head, queued, marks, loaded, offer, stored>>
              /\ pending' = IF tracker = "Local"
                             THEN (pending \ {p}) \cup {Cmd("read", rev, {})}
                             ELSE pending \ {p}
    /\ UNCHANGED <<session, owner, tracker, rev, tracked, saved>>

\* A refused, dead or timed-out import. A timeout can fire after the Worker
\* saved the jobs (landed). With nothing waiting, the page reloads the tracker.
ImportFails ==
  \E p \in pending, landed \in BOOLEAN :
    /\ p.kind = "import"
    /\ account' = IF landed THEN account \cup p.jobs ELSE account
    /\ IF IsHead(p)
         THEN /\ offer' = IF offer = "Moving" THEN "Asking" ELSE offer
              /\ IF queued = NoWrite
                   THEN /\ rev' = rev + 1 /\ head' = 0
                        /\ pending' = (pending \ {p}) \cup {Cmd("sync", rev + 1, {})}
                        /\ UNCHANGED queued
                   ELSE /\ Advance(p) /\ UNCHANGED rev
         ELSE /\ Dropped(p) /\ UNCHANGED <<offer, rev>>
    /\ UNCHANGED <<session, owner, tracker, loaded, marks, stored, tracked, saved>>

ReaderTracksJob ==
  /\ tracker = "Remote" /\ ~tracked
  /\ tracked' = TRUE
  /\ Enqueue("change")
  /\ UNCHANGED <<session, owner, tracker, loaded, offer, marks, stored, account, saved>>

ChangeAnswers ==
  \E p \in pending :
    /\ p.kind = "change"
    /\ account' = account \cup {"new"}
    /\ IF IsHead(p)
         THEN Advance(p) /\ loaded' = TRUE
         ELSE Dropped(p) /\ UNCHANGED loaded
    /\ UNCHANGED <<session, owner, tracker, offer, rev, marks, stored, tracked, saved>>

\* Sign-out swaps the tracker to Local, which drops its write lane. A change
\* that never left the page goes to the browser list (KeepUnsentMarks).
ReaderSignsOut ==
  /\ session = "in"
  /\ session' = "out" /\ tracker' = "Local" /\ marks' = {}
  /\ head' = 0 /\ queued' = NoWrite
  /\ pending' = pending \cup {Cmd("read", rev, IF queued.kind = "change" THEN {"new"} ELSE {})}
  /\ UNCHANGED <<owner, loaded, offer, rev, stored, account, tracked, saved>>

\* ReadShortlist is Effect.sync and runs in the tick after the update that
\* issued it, so no click lands before it answers.
\* Signed out, the reader saves another job in the browser: WriteShortlist(marks).
ReaderSavesInBrowser ==
  /\ session = "out" /\ tracker = "Local" /\ "local2" \notin marks
  /\ ~\E p \in pending : p.kind = "read"
  /\ marks' = marks \cup {"local2"} /\ stored' = marks \cup {"local2"}
  /\ saved' = saved \cup {"local2"}
  /\ UNCHANGED <<session, owner, tracker, loaded, offer, rev, pending, head, queued, account, tracked>>

Done == pending = {} /\ UNCHANGED vars

Next ==
  \/ BrowserListRead \/ SessionSaysSignedIn \/ SessionSaysSignedOut
  \/ SessionSaysOtherAccount
  \/ SyncAnswers \/ ReaderMovesBrowserJobs \/ ImportAnswers \/ ImportFails
  \/ ReaderTracksJob \/ ChangeAnswers \/ ReaderSignsOut \/ ReaderSavesInBrowser
  \/ Done

Bounded == rev <= 4

Spec == Init /\ [][Next]_vars

TypeOK == offer \in {"None", "Asking", "Moving", "Declined"}

Reads == {p \in pending : p.kind = "read"}

\* "Moving..." is only on screen while the move is running or waiting its turn.
MovingOnlyWhileMoving ==
  (tracker = "Remote" /\ offer = "Moving") =>
    \/ \E p \in pending : p.kind = "import" /\ p.rev = head
    \/ queued.kind = "import"

\* Signed out, the shortlist page shows what this browser has saved.
BrowserListShown ==
  (tracker = "Local" /\ Reads = {} /\ session # "checking") => marks = stored

\* A job saved in the browser is never lost: it stays there or moved to the account.
NoBrowserJobLost == ({"old"} \cup saved) \subseteq (stored \cup account)

\* A job tracked while signed in reaches the account or the browser list once
\* nothing about it is in flight. A switch to another account drops A's
\* waiting write on purpose, so the rule covers account A only.
TrackedJobKept ==
  (/\ tracked /\ owner = "A"
   /\ ~\E p \in pending : p.kind \in {"change", "read"}
   /\ queued.kind # "change")
    => "new" \in account \cup stored

\* Only the signed-in account's own writes are ever sent.
WritesStayWithOwner ==
  \A p \in pending :
    (p.kind \in {"change", "import"} /\ IsHead(p)) => p.owner = owner

\* Signed in, the tracker stops saying "Loading" once nothing is in flight.
TrackerSettles == (tracker = "Remote" /\ pending = {}) => loaded
=============================================================================
