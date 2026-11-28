interface Vars {
  readonly action: string;
  readonly membership: string;
  readonly session: string;
}

export const title = "Pro badge and checkout across sign-out";

const who = new Map<string, string>([
  ["checking", "Checking sign-in"],
  ["in", "Signed in"],
  ["out", "Signed out"],
]);

const badges = new Map<string, string>([
  ["Free", "Upgrade button"],
  ["Loading", "plan loading"],
  ["Pro", "Pro badge"],
]);

const busyText = new Map<string, string>([
  ["Redirecting", ", opening Stripe"],
  ["Saving", ", saving instant alerts"],
]);

export const state = (v: Vars) => {
  const busy = busyText.get(v.action) ?? "";

  return `${who.get(v.session) ?? v.session}, ${badges.get(v.membership) ?? "Pricing link"}${busy}`;
};

export const group = (v: Vars) =>
  v.session === "checking" ? "start" : v.session;

export const colors = { in: "blue", out: "purple", start: "tan" };

const labels = new Map<string, string | null>([
  ["CheckoutFails", "checkout fails to start"],
  ["CheckoutOpens", "Stripe checkout opens"],
  ["Done", null],
  ["OwnerChanges", "another account signs in"],
  ["ReaderChoosesPlan", "you click a plan"],
  ["ReaderComesBack", "you press Back from Stripe"],
  ["ReaderOpensAccount", "you open your account page"],
  ["ReaderSignsOut", "you sign out"],
  ["ReaderTogglesAlerts", "you toggle instant alerts"],
  ["ReplyArrives", "your plan arrives"],
  ["SaveFails", "the instant alerts save fails"],
  ["SessionSaysSignedIn", "the sign-in check says signed in"],
]);

export const step = (action: string) =>
  labels.has(action) ? (labels.get(action) ?? null) : action;
