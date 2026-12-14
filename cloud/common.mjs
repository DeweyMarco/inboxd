export const origin = "https://inboxd.thefounderscompany.com";
export function check(ok, status, message) {
  if (!ok) throw new Response(message, { status });
}
export function dbFor(db) {
  const query = (sql, ...args) =>
    args.length ? db.prepare(sql).bind(...args) : db.prepare(sql);
  return {
    first: (...args) => query(...args).first(),
    all: async (...args) => (await query(...args).all()).results,
    run: async (...args) => (await query(...args).run()).meta.changes,
  };
}
export const random = () =>
  crypto.randomUUID().replaceAll("-", "") +
  crypto.randomUUID().replaceAll("-", "");
export async function digest(value) {
  return btoa(
    String.fromCharCode(
      ...new Uint8Array(
        await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
      ),
    ),
  )
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}
export const active = (a) => a.status === "active" && a.paid_until > Date.now();
export const cookie = (key, value, ttl) =>
  "__Host-" +
  key +
  "=" +
  value +
  "; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=" +
  ttl;
export const read = (req, key) =>
  req.headers
    .get("cookie")
    ?.split(/; */)
    .find((p) => p.startsWith("__Host-" + key + "="))
    ?.split("=")[1];
