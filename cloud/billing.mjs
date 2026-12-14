import Stripe from "stripe";
import { active, check, origin } from "./common.mjs";

export function mode(env) {
  if (!env.STRIPE_WEBHOOK_SECRET || !env.STRIPE_PRICE) return "off";
  if (env.STRIPE_KEY?.startsWith("sk_test_")) return "test";
  return env.STRIPE_KEY?.startsWith("sk_live_") && env.ENABLE_LIVE === "true"
    ? "live"
    : "off";
}
export const provider = (env) =>
  new Stripe(env.STRIPE_KEY, {
    httpClient: Stripe.createFetchHttpClient(),
    maxNetworkRetries: 1,
  });

// Always refresh from Stripe. A stale webhook must never restore canceled access.
async function refresh(db, account, stripe, price) {
  const revision = await db.first(
    "UPDATE accounts SET revision=revision+1 WHERE id=? RETURNING revision",
    account.id,
  );
  const subscriptions = await stripe.subscriptions.list({
    customer: account.customer,
    status: "all",
    limit: 100,
  });
  const matches = subscriptions.data.filter((s) =>
    s.items.data.some((i) => i.price.id === price),
  );
  const current =
    matches.find((s) => s.status === "active") ||
    matches.find((s) => !["canceled", "incomplete_expired"].includes(s.status));
  const item = current?.items.data.find((i) => i.price.id === price);
  const until =
    current?.status === "active" ? item.current_period_end * 1000 : 0;
  const status = current?.status ?? "inactive";
  const updated = await db.first(
    "UPDATE accounts SET status=?,paid_until=? WHERE id=? AND revision=? RETURNING *",
    status,
    until,
    account.id,
    revision.revision,
  );
  check(updated, 409, "Billing changed. Please retry.");
  return updated;
}

export async function webhook(raw, req, env, db, stripe) {
  let event;
  try {
    event = await stripe.webhooks.constructEventAsync(
      raw,
      req.headers.get("stripe-signature"),
      env.STRIPE_WEBHOOK_SECRET,
      300,
      Stripe.createSubtleCryptoProvider(),
    );
  } catch {
    throw new Response("Invalid signature", { status: 400 });
  }
  check(event.livemode === (mode(env) === "live"), 400, "Incorrect mode");
  if (
    /^(customer\.subscription\.|invoice\.|checkout\.session\.completed)/.test(
      event.type,
    )
  ) {
    const customer = event.data.object.customer;
    if (typeof customer === "string") {
      const account = await db.first(
        "SELECT * FROM accounts WHERE customer=?",
        customer,
      );
      if (account?.billing_mode === mode(env))
        await refresh(db, account, stripe, env.STRIPE_PRICE);
    }
  }
  return Response.json(true);
}

export async function billing(op, account, env, db, stripe) {
  const back = origin + "/pro";
  if (op === "portal") {
    check(account.customer, 400, "No billing account");
    const session = await stripe.billingPortal.sessions.create({
      customer: account.customer,
      return_url: back,
    });
    return Response.json({ url: session.url });
  }
  if (op === "sync") {
    if (account.customer) await refresh(db, account, stripe, env.STRIPE_PRICE);
    return Response.json(true);
  }
  const price = await stripe.prices.retrieve(env.STRIPE_PRICE);
  check(
    price.active &&
      price.currency === "usd" &&
      price.unit_amount === 1900 &&
      price.recurring?.interval === "month" &&
      price.recurring.interval_count === 1 &&
      price.recurring.usage_type === "licensed",
    503,
    "Pro pricing is unavailable.",
  );
  if (!account.customer) {
    const customer = await stripe.customers.create(
      { metadata: { workspace: account.id } },
      { idempotencyKey: "inboxd-" + account.id },
    );
    await db.run(
      "UPDATE accounts SET customer=?,billing_mode=? WHERE id=? AND customer IS NULL",
      customer.id,
      mode(env),
      account.id,
    );
    account = await db.first("SELECT * FROM accounts WHERE id=?", account.id);
  }
  account = await refresh(db, account, stripe, env.STRIPE_PRICE);
  check(
    !active(account) && account.status === "inactive",
    409,
    "An existing subscription needs attention. Open billing.",
  );
  // Identical retries reuse the same Checkout session until it expires.
  for (let attempt = 0; attempt < 2; attempt++) {
    const saved = await db.first(
      "SELECT session FROM checkouts WHERE account=? AND generation=?",
      account.id,
      account.checkout,
    );
    const session = saved
      ? await stripe.checkout.sessions.retrieve(saved.session)
      : await stripe.checkout.sessions.create(
          {
            mode: "subscription",
            customer: account.customer,
            line_items: [{ price: price.id, quantity: 1 }],
            success_url: back + "?complete=1",
            cancel_url: back,
          },
          { idempotencyKey: "checkout-" + account.id + "-" + account.checkout },
        );
    if (!saved)
      await db.run(
        "INSERT INTO checkouts(account,session,generation) VALUES(?,?,?) ON CONFLICT(account) DO UPDATE SET session=excluded.session,generation=excluded.generation WHERE checkouts.generation<excluded.generation",
        account.id,
        session.id,
        account.checkout,
      );
    if (session.status === "open") return Response.json({ url: session.url });
    if (session.status === "complete") {
      const subscription =
        session.subscription &&
        (await stripe.subscriptions.retrieve(session.subscription));
      check(
        subscription &&
          ["canceled", "incomplete_expired"].includes(subscription.status),
        409,
        "Checkout completed. Refresh your subscription status.",
      );
    } else check(session.status === "expired", 409, "Retry checkout later.");
    account = await db.first(
      "UPDATE accounts SET checkout=checkout+1 WHERE id=? AND checkout=? RETURNING *",
      account.id,
      account.checkout,
    );
    check(account, 409, "Retry checkout.");
  }
  throw new Response("Retry checkout.", { status: 409 });
}
