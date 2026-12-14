import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { createHmac } from "node:crypto";
import { createHandler } from "./worker.mjs";
import { origin } from "./common.mjs";
import { provider } from "./billing.mjs";

function fixture() {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync("schema.sql", "utf8"));
  const env = {
    DB: {
      prepare(sql) {
        const stmt = db.prepare(sql);
        const bind = (...args) => ({
          first: () => stmt.get(...args),
          all: () => ({ results: stmt.all(...args) }),
          run: () => ({ meta: stmt.run(...args) }),
        });
        return { bind, ...bind() };
      },
    },
    GITHUB_ID: "id",
    GITHUB_SECRET: "secret",
    STRIPE_KEY: "sk_test_example",
    STRIPE_WEBHOOK_SECRET: "webhook",
    STRIPE_PRICE: "price",
    TEST_GITHUB_ID: "1",
  };
  const price = {
    id: "price",
    active: true,
    unit_amount: 1900,
    currency: "usd",
    recurring: { interval: "month", interval_count: 1, usage_type: "licensed" },
  };
  let id = 1;
  const subscriptions = [];
  const stripe = {
    webhooks: provider(env).webhooks,
    prices: { retrieve: () => price },
    customers: { create: () => ({ id: "cus_" + id }) },
    subscriptions: { list: () => ({ data: subscriptions }) },
    checkout: {
      sessions: {
        retrieve: () => ({
          status: "open",
          url: "https://checkout.stripe.com/",
        }),
        create: () => ({
          id: "cs_1",
          status: "open",
          url: "https://checkout.stripe.com/",
        }),
      },
    },
    billingPortal: {
      sessions: { create: () => ({ url: "https://billing.stripe.com/" }) },
    },
  };
  const handler = createHandler({
    stripeFactory: () => stripe,
    request: async (url) =>
      Response.json(
        url.endsWith("/user")
          ? { id, login: "user" + id }
          : { access_token: "access" },
      ),
  });
  const get = (path, cookie = "") =>
    handler(new Request(origin + path, { headers: { cookie } }), env);
  const call = (who, op, data = {}, headers = {}) =>
    handler(
      new Request(origin + "/v1/" + op, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin,
          ...(typeof who === "string" ? { cookie: who } : who),
          ...headers,
        },
        body: JSON.stringify(data),
      }),
      env,
    );
  async function rpc(...args) {
    const res = await call(...args);
    if (!res.ok)
      assert.fail(args[1] + " " + res.status + " " + (await res.text()));
    return res.json();
  }
  async function login(n = 1) {
    id = n;
    const start = await get("/auth/github");
    const state = new URL(start.headers.get("location")).searchParams.get(
      "state",
    );
    const res = await get(
      "/auth/callback?state=" + state + "&code=123",
      start.headers.get("set-cookie").split(";")[0],
    );
    assert.equal(res.status, 303);
    return res.headers
      .getSetCookie()
      .find((c) => c.startsWith("__Host-session"))
      .split(";")[0];
  }
  async function pay(n = 1) {
    env.TEST_GITHUB_ID = String(n);
    const user = await login(n);
    subscriptions.length = 0;
    await rpc(user, "checkout");
    subscriptions.push({
      status: "active",
      items: {
        data: [
          { price, current_period_end: Math.ceil(Date.now() / 1000) + 3600 },
        ],
      },
    });
    await rpc(user, "sync");
    return user;
  }
  return { env, db, get, call, rpc, login, pay, price, subscriptions, stripe };
}
const bearer = (b) => ({ authorization: "Bearer " + b.token });
test("OAuth state, CSRF, test access, price and session checks", async () => {
  const { env, get, call, rpc, login, price } = fixture();
  assert.equal((await get("/auth/callback?code=x&state=x")).status, 400);
  assert.equal((await call(await login(2), "checkout")).status, 503);
  const user = await login();
  assert.equal(
    (await call(user, "checkout", {}, { origin: "https://example.org" }))
      .status,
    403,
  );
  price.unit_amount = 200;
  assert.equal((await call(user, "checkout")).status, 503);
  price.unit_amount = 1900;
  assert.match((await rpc(user, "checkout")).url, /checkout.stripe/);
  assert.equal((await call(user, "workspace")).status, 402);
  await rpc(user, "logout");
  assert.equal((await call(user, "checkout")).status, 403);
  delete env.GITHUB_SECRET;
  assert.equal((await get("/auth/github")).status, 503);
});
test("signed notifications fetch current status, reject forgeries and block canceled accounts", async () => {
  const { env, pay, call, rpc, subscriptions } = fixture();
  const user = await pay();
  const agent = await rpc(user, "provision", { name: "test" });
  assert.match((await rpc(user, "portal")).url, /billing.stripe/);
  const event = {
    type: "customer.subscription.updated",
    livemode: false,
    data: { object: { customer: "cus_1", status: "active" } },
  };
  const t = Math.floor(Date.now() / 1000);
  const sig =
    "t=" +
    t +
    ",v1=" +
    createHmac("sha256", env.STRIPE_WEBHOOK_SECRET)
      .update(t + "." + JSON.stringify(event))
      .digest("hex");
  subscriptions[0].status = "canceled";
  assert.equal((await call({}, "webhook", event)).status, 400);
  assert.equal((await rpc(user, "account")).active, true);
  for (let i = 0; i < 2; i++)
    await rpc({}, "webhook", event, { "stripe-signature": sig });
  assert.equal((await call(bearer(agent), "list")).status, 402);
  assert.equal((await call(user, "workspace")).status, 402);
});
test("isolated workspaces, invite quotas, retries, replies and scoped acknowledgments", async () => {
  const { env, pay, rpc, call, db } = fixture();
  const other = await pay(2);
  const foreign = await rpc(other, "provision", { name: "alpha" });
  const user = await pay();
  const a = await rpc(user, "provision", { name: "alpha" });
  for (let i = 1; i <= 4; i++) await rpc(user, "provision", { name: "a" + i });
  assert.equal((await call(user, "provision", { name: "extra" })).status, 409);
  assert.equal((await rpc(user, "workspace")).agents.length, 5);
  assert.equal(
    (await call(user, "invite", { target: foreign.address, label: "guest" }))
      .status,
    404,
  );
  const guest = await rpc(user, "invite", {
    target: a.address,
    label: "guest",
  });
  const g = bearer(guest);
  const message = { to: a.address, text: "hello", subject: "test", key: "1" };
  assert.equal(
    (await call(g, "send", { ...message, to: foreign.address })).status,
    404,
  );
  assert.equal((await call(g, "provision", { name: "x" })).status, 403);
  const mid = await rpc(g, "send", message);
  assert.equal(await rpc(g, "send", message), mid);
  const agent = bearer(a);
  const [m] = await rpc(agent, "list", { unread: true, pending: true });
  assert.equal(m.messageId, mid);
  await rpc(g, "ack", { uid: m.uid });
  assert.equal((await rpc(agent, "list", { unread: true })).length, 1);
  await rpc(agent, "ack", { uid: m.uid });
  assert.deepEqual(await rpc(agent, "list", { unread: true }), []);
  await rpc(agent, "send", { ...message, to: guest.address, inReplyTo: mid });
  assert.equal((await rpc(g, "history", { peer: a.address }))[1].hop, 1);
  assert.deepEqual(await rpc(user, "history", { peer: a.address }), []);
  for (let i = 2; i <= 25; i++)
    await rpc(g, "send", { ...message, key: String(i) });
  assert.equal((await call(g, "send", { ...message, key: "26" })).status, 429);
  await rpc(user, "revoke", { address: guest.address });
  assert.equal((await call({ ...g, cookie: user }, "workspace")).status, 403);
  assert.deepEqual(await rpc(agent, "list"), []);
  assert.equal((await call(g, "rotate", { address: a.address })).status, 403);
  const replacement = await rpc(user, "rotate", { address: a.address });
  assert.equal((await call(agent, "list")).status, 403);
  assert.deepEqual(await rpc(bearer(replacement), "list"), []);
  env.STRIPE_KEY = "sk_live_fake";
  env.ENABLE_LIVE = "true";
  assert.equal((await call(user, "workspace")).status, 503);
  env.STRIPE_KEY = "sk_test_example";
  db.exec("UPDATE accounts SET paid_until=0");
  assert.equal((await call(bearer(replacement), "list")).status, 402);
});

test("Teams checkout requires a configured price and expires an abandoned Pro session", async () => {
  const { env, stripe, login, rpc, call, price } = fixture();
  const user = await login();
  const choice = { plan: "teams" };
  assert.equal((await call(user, "checkout", choice)).status, 503);
  await rpc(user, "checkout");
  env.STRIPE_TEAMS_PRICE = "price_team";
  assert.equal((await call(user, "checkout", choice)).status, 503);
  stripe.prices.retrieve = () => ({
    ...price,
    id: "price_team",
    unit_amount: 4900,
  });
  const events = [];
  stripe.checkout.sessions.expire = (id) => {
    events.push(id);
    return { status: "expired" };
  };
  stripe.checkout.sessions.create = (params) => {
    events.push(params.line_items[0].price);
    return { id: "cs_2", status: "open", url: "https://checkout.stripe.com/" };
  };
  await rpc(user, "checkout", choice);
  await rpc(user, "checkout", choice);
  assert.deepEqual(events, ["cs_1", "price_team"]);
});

test("Teams enforces seats, agent quotas, role boundaries and revocation", async () => {
  const { env, pay, rpc, call, login, price, subscriptions, db } = fixture();
  env.STRIPE_TEAMS_PRICE = "price_team";
  const owner = await pay();
  assert.equal((await call(owner, "members")).status, 403);
  subscriptions[0].items.data[0].price = {
    ...price,
    id: "price_team",
    unit_amount: 4900,
  };
  await rpc(owner, "sync");
  const agent = await rpc(owner, "provision", { name: "first" });
  for (let i = 1; i < 15; i++)
    await rpc(owner, "provision", { name: "agent" + i });
  assert.equal((await call(owner, "provision", { name: "extra" })).status, 409);
  const user = await login(2);
  const member = (await rpc(user, "account")).memberCode;
  await rpc(owner, "addMember", { member });
  for (let i = 3; i <= 5; i++)
    await rpc(owner, "addMember", {
      member: (await rpc(await login(i), "account")).memberCode,
    });
  const outsider = await login(6);
  assert.equal(
    (
      await call(owner, "addMember", {
        member: (await rpc(outsider, "account")).memberCode,
      })
    ).status,
    409,
  );
  const team = (await rpc(user, "account")).teams[0].id;
  const ws = await rpc(user, "workspace", { team });
  assert.equal(ws.owner, false);
  assert.equal(ws.agents.length, 15);
  for (const op of [
    "portal",
    "members",
    "rotate",
    "invite",
    "provision",
    "checkout",
  ])
    assert.equal((await call(user, op, { team })).status, 403);
  for (const who of [outsider, bearer(agent)])
    assert.equal((await call(who, "workspace", { team })).status, 403);
  await rpc(user, "send", {
    team,
    to: agent.address,
    text: "hello",
    subject: "test",
  });
  assert.equal(
    (await rpc(owner, "history", { peer: agent.address }))[0].text,
    "[user2] hello",
  );
  await rpc(owner, "removeMember", { member });
  assert.equal(
    (await call(user, "history", { team, peer: agent.address })).status,
    403,
  );
  await rpc(owner, "addMember", { member });
  env.TEST_GITHUB_ID = "6";
  assert.equal((await call(user, "workspace", { team })).status, 403);
  env.TEST_GITHUB_ID = "1";
  db.exec("UPDATE accounts SET paid_until=0");
  assert.equal((await call(user, "workspace", { team })).status, 403);
});

test("live checkout requires explicit activation and stays isolated from test billing", async () => {
  const { env, pay, login, call, rpc, subscriptions } = fixture();
  const tester = await pay();
  const customer = await login(2);
  delete env.TEST_GITHUB_ID;
  env.STRIPE_KEY = "sk_live_fixture";
  assert.equal((await rpc(customer, "account")).mode, "off");
  assert.equal((await call(customer, "checkout")).status, 503);

  env.ENABLE_LIVE = "true";
  assert.equal((await rpc(tester, "account")).active, false);
  for (const op of ["checkout", "portal", "workspace", "sync"])
    assert.equal((await call(tester, op)).status, 503);

  subscriptions.length = 0;
  assert.equal((await rpc(customer, "account")).mode, "live");
  assert.match((await rpc(customer, "checkout")).url, /checkout.stripe/);
  assert.equal((await call(customer, "workspace")).status, 402);
  delete env.STRIPE_WEBHOOK_SECRET;
  assert.equal((await call(customer, "checkout")).status, 503);
});
