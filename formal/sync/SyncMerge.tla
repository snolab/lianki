---------------------------- MODULE SyncMerge ----------------------------
EXTENDS Naturals, FiniteSets, TLC

\* One card, two replicas, bounded logical clocks. A version is ordered by
\* (logical clock, device), abstracting the total order of a valid HLC.
\* Contract reference: docs/sync-merge-rules.md; implementation ordering:
\* packages/core/src/hlc.ts and lib/repos/fsrsNotesD1.ts.
\* Scope: valid clocked writes, retained tombstones, one account and card.
\* Excludes physical-clock skew, unclocked writes, explicit resurrection,
\* tombstone GC/full reconciliation, storage failures and account switching.
\* This checks an abstract contract, not refinement of the TypeScript code.
CONSTANTS Devices, MaxClock
VARIABLES issued, seen, value
vars == <<issued, seen, value>>

Versions == [clock : 1..MaxClock, device : Devices, deleted : BOOLEAN]
Empty == [clock |-> 0, device |-> 0, deleted |-> FALSE]
Newer(a, b) == a.clock > b.clock \/
                 (a.clock = b.clock /\ a.device > b.device)
Winner(a, b) == IF Newer(a, b) THEN a ELSE b

Init == /\ issued = {}
        /\ seen = [d \in Devices |-> {}]
        /\ value = [d \in Devices |-> Empty]

Write(d, deleted) ==
    /\ value[d].clock < MaxClock
    /\ LET op == [clock |-> value[d].clock + 1,
                  device |-> d, deleted |-> deleted]
       IN /\ issued' = issued \cup {op}
          /\ seen' = [seen EXCEPT ![d] = @ \cup {op}]
          /\ value' = [value EXCEPT ![d] = op]

\* Delivery may be delayed, reordered or repeated. No network fairness is
\* assumed; convergence is asserted only after all operations are observed.
Deliver(d, op) ==
    /\ op \in issued
    /\ seen' = [seen EXCEPT ![d] = @ \cup {op}]
    /\ value' = [value EXCEPT ![d] = Winner(op, @)]
    /\ UNCHANGED issued

Next == \E d \in Devices :
          (\E deleted \in BOOLEAN : Write(d, deleted)) \/
          (\E op \in issued : Deliver(d, op))
Spec == Init /\ [][Next]_vars

TypeOK == /\ issued \subseteq Versions
          /\ seen \in [Devices -> SUBSET issued]
          /\ value \in [Devices -> Versions \cup {Empty}]
LatestObserved == \A d \in Devices :
                    \A op \in seen[d] : ~Newer(op, value[d])
NoStaleResurrection == \A d \in Devices :
    \A op \in seen[d] :
      (op.deleted /\ ~value[d].deleted) => Newer(value[d], op)
Converged == (\A d \in Devices : seen[d] = issued) =>
              (\A a, b \in Devices : value[a] = value[b])
=============================================================================
