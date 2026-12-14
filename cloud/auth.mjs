import { origin, check, cookie, read, digest, random } from "./common.mjs";
export const configured = (env) => !!(env.GITHUB_ID && env.GITHUB_SECRET);
export async function github(req, env, db, request) {
  check(configured(env), 503, "GitHub sign-in is not configured.");
  const url = new URL(req.url);
  const params = {
    client_id: env.GITHUB_ID,
    redirect_uri: origin + "/auth/callback",
  };
  if (url.pathname === "/auth/github") {
    const state = random(),
      verifier = random();
    const query = new URLSearchParams({
      ...params,
      state,
      code_challenge: await digest(verifier),
      code_challenge_method: "S256",
    });
    return new Response(null, {
      status: 302,
      headers: {
        location: "https://github.com/login/oauth/authorize?" + query,
        "set-cookie": cookie("oauth", state + "." + verifier, 600),
      },
    });
  }
  const [state, verifier] = (read(req, "oauth") || "").split(".");
  const code = url.searchParams.get("code");
  check(
    code && verifier && state && state === url.searchParams.get("state"),
    400,
    "Login expired. Return to /pro to sign in again.",
  );
  const token = await request("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { Accept: "application/json" },
    body: new URLSearchParams({
      ...params,
      code,
      code_verifier: verifier,
      client_secret: env.GITHUB_SECRET,
    }),
  });
  const { access_token } = await token.json();
  check(token.ok && access_token, 403, "GitHub login failed. Retry at /pro.");
  const profile = await request("https://api.github.com/user", {
    headers: {
      Authorization: "Bearer " + access_token,
      "User-Agent": "inboxd-pro",
    },
  });
  const { id, login } = await profile.json();
  check(
    profile.ok && Number.isSafeInteger(id) && login,
    403,
    "Could not verify GitHub account.",
  );
  const account = await db.first(
    "INSERT INTO accounts(id,github,login) VALUES(?,?,?) ON CONFLICT(github) DO UPDATE SET login=excluded.login RETURNING id",
    crypto.randomUUID(),
    String(id),
    login,
  );
  const secret = random(),
    ttl = 7 * 86400;
  await db.run("DELETE FROM sessions WHERE expires<=?", Date.now());
  await db.run(
    "INSERT INTO sessions VALUES(?,?,?)",
    await digest(secret),
    account.id,
    Date.now() + ttl * 1000,
  );
  const headers = new Headers({ location: origin + "/pro" });
  headers.append("Set-Cookie", cookie("oauth", "", 0));
  headers.append("Set-Cookie", cookie("session", secret, ttl));
  return new Response(null, { status: 303, headers });
}
