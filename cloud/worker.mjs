import { teamOwner, workspaces, members, teamAgents } from "./teams.mjs";
import { z } from "zod";
import {
  dbFor,
  origin,
  check,
  digest,
  cookie,
  read,
  active,
} from "./common.mjs";
import { configured, github } from "./auth.mjs";
import { provider, billing, mode, webhook } from "./billing.mjs";
import { relay } from "./relay.mjs";

async function body(req) {
  check(
    req.headers.get("content-type")?.split(";")[0] === "application/json",
    415,
    "JSON required",
  );
  let size = 0,
    raw = "";
  const decoder = new TextDecoder();
  if (req.body)
    for await (const chunk of req.body) {
      size += chunk.length;
      check(size <= 1000000, 413, "Payload too large");
      raw += decoder.decode(chunk, { stream: true });
    }
  return raw + decoder.decode();
}
async function route(req, env, url, request, stripeFactory) {
  check(url.origin === origin, 403, "Use the production domain");
  const db = dbFor(env.DB);
  if (["/auth/github", "/auth/callback"].includes(url.pathname)) {
    check(req.method === "GET", 405, "GET required");
    return github(req, env, db, request);
  }
  check(req.method === "POST", 405, "POST required");
  const op = url.pathname.slice(4),
    tier = mode(env);
  if (op === "webhook") {
    check(tier !== "off", 503, "Billing unavailable");
    return webhook(await body(req), req, env, db, stripeFactory(env));
  }
  const bearer = req.headers.has("authorization");
  check(bearer || req.headers.get("origin") === origin, 403, "Access denied");
  const input = z
    .record(z.string(), z.unknown())
    .parse(JSON.parse(await body(req)));
  let account, box;
  if (bearer) {
    const token = req.headers
      .get("authorization")
      .match(/^Bearer ([a-f0-9]{64})$/)?.[1];
    check(token, 403, "Access denied");
    box = await db.first(
      "SELECT account,address,target,expires FROM boxes WHERE secret=? AND (expires IS NULL OR expires>?)",
      await digest(token),
      Date.now(),
    );
    check(box, 403, "Access denied");
    account = await db.first("SELECT * FROM accounts WHERE id=?", box.account);
  } else {
    const key = read(req, "session");
    if (key)
      account = await db.first(
        "SELECT a.* FROM accounts a JOIN sessions s ON a.id=s.account WHERE s.secret=? AND s.expires>?",
        await digest(key),
        Date.now(),
      );
    if (op === "logout") {
      if (key)
        await db.run("DELETE FROM sessions WHERE secret=?", await digest(key));
      return Response.json(true, {
        headers: { "set-cookie": cookie("session", "", 0) },
      });
    }
  }
  const enabled =
    tier === "live" ||
    (tier === "test" && account && account.github === env.TEST_GITHUB_ID);
  const compatible = !account?.billing_mode || account.billing_mode === tier;
  if (!bearer && op === "account")
    return Response.json({
      configured: configured(env),
      mode: enabled && compatible ? tier : "off",
      login: account?.login,
      memberCode: account?.id,
      teamsAvailable:
        tier !== "off" &&
        !!env.STRIPE_TEAMS_PRICE &&
        env.STRIPE_TEAMS_PRICE !== env.STRIPE_PRICE,
      teams: account
        ? await workspaces(db, account, tier, env.TEST_GITHUB_ID)
        : [],
      active: !!(enabled && compatible && account && active(account)),
      status: account?.status,
      customer: !!account?.customer,
    });
  check(account, 403, "Access denied");
  if (input.team !== undefined) {
    check(
      !bearer && ["workspace", "send", "history"].includes(op),
      403,
      "Owner required",
    );
    const owner = await teamOwner(
      db,
      account,
      input.team,
      tier,
      env.TEST_GITHUB_ID,
    );
    return Response.json(
      await relay(op, input, owner.id, null, db, teamAgents, account.login),
    );
  }
  check(enabled && compatible, 503, "Billing unavailable");
  if (!bearer && ["checkout", "sync", "portal"].includes(op))
    return billing(op, account, env, db, stripeFactory(env), input.plan);
  check(active(account), 402, "Active subscription required");
  if (!bearer && ["members", "addMember", "removeMember"].includes(op))
    return Response.json(await members(db, account, op, input));
  return Response.json(
    await relay(
      op,
      input,
      account.id,
      box,
      db,
      account.plan === "teams" ? teamAgents : 5,
    ),
  );
}
export function createHandler({
  request = fetch,
  stripeFactory = provider,
} = {}) {
  return async (req, env) => {
    const url = new URL(req.url);
    if (!/^\/(auth|v1)\//.test(url.pathname)) return env.ASSETS.fetch(req);
    let res;
    try {
      res = await route(req, env, url, request, stripeFactory);
    } catch (e) {
      res =
        e instanceof Response
          ? e
          : e instanceof SyntaxError || e instanceof z.ZodError
            ? new Response("Invalid request", { status: 400 })
            : new Response("Service unavailable", { status: 503 });
    }
    res.headers.set("Cache-Control", "no-store");
    res.headers.set("Referrer-Policy", "no-referrer");
    res.headers.set("X-Content-Type-Options", "nosniff");
    return res;
  };
}
export default { fetch: createHandler() };
