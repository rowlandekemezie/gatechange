# B8: two Stripe checkouts from one click path

## The bug

You choose a plan on Pricing. While Stripe is still opening, you go to your account page and come back to Pricing. The button is active again, and a second click starts a second checkout. A double click on one visit was already safe. Leaving the page and coming back was not.

## How we found it

The `client-billing` TLA+ model has the rule OneCheckoutAtATime. TLC found a path that broke it. The path chose a plan, entered the account page, came back, and chose again. In the code, `entered` reset `action` to `Idle` on every page entry. That reset cleared the Redirecting guard while the first checkout was still in flight. The model test in `state-machines.billing.test.ts` counted two `StartCheckout` commands on that path.

## The fix

`ClickedChoosePlan` and `ClickedManageBilling` now start a request only when the action is at rest, meaning `Idle` or `Problem`. `Problem` still counts as at rest because the error has already arrived and the plan buttons are clickable, so a retry must work. When you enter a page, only a shown `Problem` is cleared. A `Redirecting` or `Saving` action stays as it is until its reply arrives.

## Lesson

Resetting state when a page is entered feels tidy, but it can also clear a guard that protects a request still in flight. Before writing a reset, ask which of the states it clears belong to an outstanding request.

## Review follow-up

The first fix said `ClickedManageBilling` used the at-rest guard, but the code still checked only for `Redirecting`. A Manage billing click during an instant-alerts save opened the portal. It now uses `isAtRest`, like `ClickedChoosePlan`. `ToggledInstantAlerts` uses it as well, so a toggle cannot clear `Redirecting` while Stripe opens.

The guard left one dead end. When you press Back on the Stripe page, the browser can restore this page from its back-forward cache, with `action` still `Redirecting`. No reply was pending, so the plan buttons never worked again. The redirect command now waits after `load` for a `pageshow` event with `persisted` set, then sends `ReturnedFromRedirect`, which turns `Redirecting` back into `Idle`. A page that loads fresh starts at `Idle` anyway, so the command ignores a `pageshow` without `persisted`.

The model gained `CheckoutOpens` and `ReaderComesBack` steps and the rule BackFromStripeCanRetry: once no checkout is in flight and the reader is back, the action is not `Redirecting`. TLC breaks that rule when `ReaderComesBack` leaves the action alone, and it holds with the fix. OneCheckoutAtATime now counts checkouts per generation, because an owner change starts a fresh generation (see B4). The unit tests cover the reducer and `restoredFromCache` against a plain `EventTarget`. No test drives a real back-forward cache restore.
