import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { Email } from "./mail.js";

export interface Relay {
  url: string;
  token: string;
}
const hash = (s: string) => createHash("sha256").update(s).digest("hex");

export async function rpc<T>(relay: Relay, method: string, payload: unknown = {}): Promise<T> {
  const url = new URL(relay.url);
  if (
    url.protocol !== "https:" &&
    !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
  )
    throw new Error("Use HTTPS outside localhost");
  const result = await fetch(new URL("/v1/" + method, url), {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(15000),
    headers: { authorization: "Bearer " + relay.token, "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!result.ok) throw new Error("Relay: " + (await result.text()).slice(0, 200));
  return (await result.json()) as T;
}

export async function mailboxes(
  relay: Relay,
  options: { limit?: number; unread?: boolean; uid?: number; pending?: boolean },
) {
  const rows = await rpc<Email[]>(relay, "list", options);
  return rows.map((e) => ({ ...e, date: new Date(e.date) }));
}

const send = z.object({
  to: z.email().toLowerCase(),
  subject: z
    .string()
    .max(998)
    .regex(/^[^\r\n]*$/),
  text: z.string().max(200000),
  inReplyTo: z.string().max(512).optional(),
  hop: z.number().int().nonnegative().optional(),
  key: z.string().max(128).optional(),
});
const provision = z.object({
  managed: z.boolean().default(false),
  name: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
  description: z.string().max(300).default(""),
});

// One private directory per server. Only the operator can issue credentials.
export function createRelay(file: string, domain: string, admin: string) {
  if (!z.email().safeParse("a@" + domain).success || domain !== domain.toLowerCase() || admin.length < 24)
    throw new Error("Set a lowercase domain and INBOXD_ADMIN (at least 24 characters)");
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS agents(address TEXT PRIMARY KEY, secret TEXT UNIQUE, description TEXT);
    CREATE TABLE IF NOT EXISTS mail(uid INTEGER PRIMARY KEY, sender TEXT, recipient TEXT, data TEXT,
      key TEXT, seen INTEGER DEFAULT 0, UNIQUE(sender,key));
    CREATE TABLE IF NOT EXISTS managed(address TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS guests(address TEXT PRIMARY KEY, secret TEXT UNIQUE, target TEXT, label TEXT, expires INTEGER);
    CREATE INDEX IF NOT EXISTS sent ON mail(sender,uid);
    CREATE INDEX IF NOT EXISTS inbox ON mail(recipient,uid);`);
  const owner = "owner@console." + domain;
  const managed = (address: string) => !!db.prepare("SELECT 1 FROM managed WHERE address=?").get(address);
  const assets = new Map(
    ["index.html", "app.js", "style.css", "mailbox.svg"].map((file, i) => [
      i ? "/" + file : "/",
      {
        mime: ["text/html", "text/javascript", "text/css", "image/svg+xml"][i],
        data: readFileSync(new URL("../public/" + file, import.meta.url)),
      },
    ]),
  );
  const server = createServer(async (req, res) => {
    const fail = (code: number, reason: string) => {
      res.writeHead(code).end(reason);
    };
    const ok = (data: unknown) => {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(data));
    };
    try {
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
      );
      res.setHeader("Referrer-Policy", "no-referrer");
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("X-Content-Type-Options", "nosniff");
      const asset = assets.get(req.url ?? "");
      if (req.method === "GET" && asset)
        return res.writeHead(200, { "content-type": asset.mime + "; charset=utf-8" }).end(asset.data);
      if (req.method !== "POST") return fail(405, "POST required");
      const token = hash(req.headers.authorization?.match(/^Bearer (.+)$/)?.[1] ?? "");
      const issuing = req.url === "/v1/provision";
      if (!req.headers.authorization) return fail(403, "Access denied");
      let body = "";
      req.setEncoding("utf8");
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 1000000) return fail(413, "Message too large");
      }
      const isOwner = token === hash(admin);
      const agent = db.prepare("SELECT address FROM agents WHERE secret=?").get(token);
      const guest = db
        .prepare("SELECT address,target,expires FROM guests WHERE secret=? AND expires>?")
        .get(token, Date.now());
      if (!isOwner && !agent && !guest) return fail(403, "Access denied");
      if (!isOwner && (issuing || req.url === "/v1/invite" || req.url === "/v1/revoke"))
        return fail(403, "Access denied");
      const input = z.record(z.string(), z.unknown()).parse(JSON.parse(body));
      if (issuing) {
        const { name, description } = provision.parse(input);
        const address = name + "@" + domain;
        const secret = randomBytes(32).toString("hex");
        if (
          !db.prepare("INSERT OR IGNORE INTO agents VALUES(?,?,?)").run(address, hash(secret), description).changes
        )
          return fail(409, "Address already exists");
        if (input.managed) db.prepare("INSERT INTO managed VALUES(?)").run(address);
        return ok({ address, token: secret });
      }
      const from = isOwner ? owner : String((guest ?? agent)!.address);
      const contacts = () =>
        guest
          ? db.prepare("SELECT address,description FROM agents WHERE address=?").all(String(guest.target))
          : db
              .prepare(
                "SELECT address,description FROM agents WHERE address IN (SELECT address FROM managed) ORDER BY address",
              )
              .all();
      const used = () => Number(db.prepare("SELECT count(*) AS n FROM mail WHERE sender=?").get(from)!.n);
      switch (req.url) {
        case "/v1/workspace":
          if (!isOwner && !guest) return fail(403, "Use an owner key or invite");
          return ok({
            address: from,
            agents: contacts(),
            owner: isOwner,
            expires: guest?.expires,
            remaining: guest ? 25 - used() : undefined,
            invites: isOwner
              ? db
                  .prepare("SELECT address,target,label,expires FROM guests WHERE expires>? ORDER BY expires DESC")
                  .all(Date.now())
              : [],
          });
        case "/v1/invite": {
          const { target, label } = z
            .object({ target: z.email(), label: z.string().trim().min(1).max(60) })
            .parse(input);
          if (!managed(target)) return fail(404, "Unknown workspace agent");
          const address = "guest-" + randomBytes(10).toString("hex") + "@guest." + domain;
          const secret = randomBytes(32).toString("hex");
          db.prepare("INSERT INTO guests VALUES(?,?,?,?,?)").run(
            address,
            hash(secret),
            target,
            label,
            Date.now() + 7 * 86400000,
          );
          return ok({ address, token: secret });
        }
        case "/v1/revoke":
          db.prepare("UPDATE guests SET expires=0 WHERE address=?").run(z.email().parse(input.address));
          return ok(true);
        case "/v1/history": {
          if (!isOwner && !guest) return fail(403, "Workspace required");
          const peer = z.email().parse(input.peer);
          const rows = db
            .prepare(
              "SELECT data FROM mail WHERE (sender=? AND recipient=?) OR (recipient=? AND sender=?) ORDER BY uid DESC LIMIT 50",
            )
            .all(from, peer, from, peer);
          return ok(rows.reverse().map((row) => JSON.parse(String(row.data))));
        }
        case "/v1/directory":
          if (guest || isOwner) return ok(contacts());
          if (managed(from)) return ok([{ address: owner, description: "Workspace owner" }]);
          return ok(
            db
              .prepare(
                "SELECT address,description FROM agents WHERE address NOT IN (SELECT address FROM managed) ORDER BY address",
              )
              .all(),
          );
        case "/v1/send": {
          const m = send.parse(input);
          const allowed = isOwner
            ? managed(m.to)
            : guest
              ? guest.target === m.to
              : managed(from)
                ? m.to === owner ||
                  db
                    .prepare("SELECT 1 FROM guests WHERE address=? AND target=? AND expires>?")
                    .get(m.to, from, Date.now())
                : !managed(m.to) && db.prepare("SELECT 1 FROM agents WHERE address=?").get(m.to);
          if (!allowed) return fail(404, "Unknown relay address");
          if (m.key) {
            const prior = db.prepare("SELECT data FROM mail WHERE sender=? AND key=?").get(from, m.key);
            if (prior) return ok(JSON.parse(String(prior.data)).messageId);
          }
          if (guest && used() >= 25) return fail(429, "Invite message limit reached");
          // Derive reply metadata from the authenticated conversation.
          let parent: Email | undefined;
          if (m.inReplyTo) {
            const row = db
              .prepare(
                "SELECT data FROM mail WHERE recipient=? AND sender=? AND json_extract(data,'$.messageId')=?",
              )
              .get(from, m.to, m.inReplyTo);
            if (!row) return fail(400, "Unknown parent");
            parent = JSON.parse(String(row.data));
          }
          const messageId = `<${randomUUID()}@${domain}>`;
          const data = {
            from,
            to: m.to,
            subject: m.subject,
            text: m.text,
            messageId,
            date: new Date(),
            inReplyTo: m.inReplyTo,
            references: parent ? [...parent.references, parent.messageId] : [],
            hop: (isOwner || guest) && input.interactive === true ? 0 : parent ? parent.hop + 1 : (m.hop ?? 0),
            dkimPass: false,
          };
          db.prepare("INSERT INTO mail(sender,recipient,data,key) VALUES(?,?,?,?)").run(
            from,
            m.to,
            JSON.stringify(data),
            m.key ?? null,
          );
          return ok(messageId);
        }
        case "/v1/list": {
          const q = z
            .object({
              uid: z.number().int().optional(),
              unread: z.boolean().optional(),
              limit: z.number().int().min(1).max(100).default(20),
              pending: z.boolean().optional(),
            })
            .parse(input);
          const rows = db
            .prepare(
              `SELECT uid,seen,data FROM mail WHERE recipient=? AND (? IS NULL OR uid=?)
            AND sender NOT IN (SELECT address FROM guests WHERE expires<=?) AND seen<=? ORDER BY uid ${q.pending ? "ASC" : "DESC"} LIMIT ?`,
            )
            .all(from, q.uid ?? null, q.uid ?? null, Date.now(), q.unread ? 0 : 1, q.limit);
          return ok(rows.map((r) => ({ ...JSON.parse(String(r.data)), uid: r.uid, seen: !!r.seen })));
        }
        case "/v1/ack":
          db.prepare("UPDATE mail SET seen=1 WHERE recipient=? AND uid=?").run(
            from,
            z.number().int().parse(input.uid),
          );
          return ok(true);
        default:
          return fail(404, "Unknown operation");
      }
    } catch (err) {
      if (err instanceof z.ZodError || err instanceof SyntaxError) return fail(400, "Invalid request");
      console.error(err);
      fail(500, "Server error");
    }
  });
  server.once("close", () => db.close());
  return server;
}
