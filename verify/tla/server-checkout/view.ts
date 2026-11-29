interface Vars {
  readonly applied: number;
  readonly slot: string;
  readonly subs: number;
}

export const title = "Buying Pro from two open tabs";

const paidLabels = new Map([
  [0, "nothing paid"],
  [1, "paid once"],
  [2, "paid twice"],
]);

const slotLabels = new Map([
  ["free", ""],
  ["opening", ", Stripe checkout opening"],
  ["open", ", 1 Stripe checkout open"],
  ["paid", ", Stripe checkout paid"],
]);

export const state = (v: Vars) => {
  const pro = v.applied > 0 ? "Pro" : "Free";

  return `${pro}, ${paidLabels.get(v.subs) ?? "paid"}${slotLabels.get(v.slot) ?? ""}`;
};

export const group = (v: Vars) => {
  if (v.subs > 1) {
    return "bad";
  }

  return v.applied > 0 ? "pro" : "free";
};

export const colors = { bad: "pink", free: "tan", pro: "blue" };

const labels = [
  ["MemberStartsCheckout", "the member presses Upgrade in a tab"],
  ["StripeOpensSession", "Stripe opens the checkout the server claimed"],
  ["StripeFails", "Stripe fails and the server frees the claim"],
  ["ClaimLapses", "a claim outlives its one-minute hold"],
  ["MemberPaysInStripe", "the member pays on the Stripe checkout page"],
  ["SessionExpires", "the Stripe checkout expires"],
  ["MemberAbandons", "the member closes a checkout page"],
  ["WebhookGrantsPro", "Stripe tells the site about the payment"],
];

export const step = (action: string) =>
  labels.find(([prefix]) => action.startsWith(prefix))?.[1] ?? null;
