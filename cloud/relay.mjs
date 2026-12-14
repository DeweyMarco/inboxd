import { z } from "zod";
import { check, random, digest, origin } from "./common.mjs";
const send = z.object({
  to: z.email().toLowerCase(),
  subject: z
    .string()
    .max(998)
    .regex(/^[^\r\n]*$/),
  text: z.string().max(200000),
  inReplyTo: z.string().max(512).optional(),
  hop: z.number().int().nonnegative().optional(),
  key: z.string().min(1).max(128).optional(),
});
export async function relay(op, input, id, box, db, limit = 5, member) {
  const domain = id + "." + new URL(origin).hostname,
    owner = "owner@console." + domain,
    from = box?.address ?? owner,
    guest = box?.target;
  const agent = (address) =>
    db.first(
      "SELECT address FROM boxes WHERE account=? AND address=? AND target IS NULL",
      id,
      address,
    );
  const contacts = () =>
    db.all(
      "SELECT address,label AS description FROM boxes WHERE account=? AND target IS NULL AND (? IS NULL OR address=?) ORDER BY address",
      id,
      guest ?? null,
      guest ?? null,
    );
  if (["provision", "invite", "revoke", "rotate"].includes(op))
    check(!box, 403, "Owner required");
  if (["workspace", "history"].includes(op))
    check(!box || guest, 403, "Workspace required");
  switch (op) {
    case "rotate": {
      const address = z.email().parse(input.address),
        token = random();
      check(
        await db.run(
          "UPDATE boxes SET secret=? WHERE address=? AND account=? AND target IS NULL",
          await digest(token),
          address,
          id,
        ),
        404,
        "Unknown agent",
      );
      return { address, token };
    }
    case "provision": {
      const name = z
        .string()
        .regex(/^[a-z0-9][a-z0-9-]{0,62}$/)
        .parse(input.name);
      const address = name + "@" + domain,
        token = random();
      check(
        await db.run(
          "INSERT OR IGNORE INTO boxes(address,account,secret,label) SELECT ?,?,?,? WHERE (SELECT count(*) FROM boxes WHERE account=? AND target IS NULL)<?",
          address,
          id,
          await digest(token),
          z.string().max(300).default("").parse(input.description),
          id,
          limit,
        ),
        409,
        "Name taken or workspace agent limit reached.",
      );
      return { address, token };
    }
    case "workspace":
      return {
        address: from,
        owner: !box && !member,
        member: !!member,
        limit,
        agents: await contacts(),
        expires: box?.expires,
        remaining: guest
          ? 25 -
            (await db.first("SELECT count(*) n FROM mail WHERE sender=?", from))
              .n
          : undefined,
        messages: !box
          ? (await db.first("SELECT count(*) n FROM mail WHERE account=?", id))
              .n
          : undefined,
        invites:
          box || member
            ? []
            : await db.all(
                "SELECT address,target,label,expires FROM boxes WHERE account=? AND expires>? ORDER BY expires DESC",
                id,
                Date.now(),
              ),
      };
    case "invite": {
      const target = z.email().parse(input.target),
        label = z.string().trim().min(1).max(60).parse(input.label);
      check(await agent(target), 404, "Unknown agent");
      const address = "guest-" + random().slice(0, 20) + "@guest." + domain,
        token = random();
      await db.run(
        "INSERT INTO boxes(address,account,secret,target,label,expires) VALUES(?,?,?,?,?,?)",
        address,
        id,
        await digest(token),
        target,
        label,
        Date.now() + 7 * 86400000,
      );
      return { address, token };
    }
    case "revoke":
      await db.run(
        "UPDATE boxes SET expires=0 WHERE account=? AND address=? AND target IS NOT NULL",
        id,
        z.email().parse(input.address),
      );
      return true;
    case "directory":
      return !box || guest
        ? contacts()
        : [{ address: owner, description: "Workspace owner" }];
    case "history": {
      const peer = z.email().parse(input.peer);
      check(guest ? peer === guest : await agent(peer), 404, "Unknown agent");
      const rows = await db.all(
        "SELECT data FROM mail WHERE account=? AND ((sender=? AND recipient=?) OR (recipient=? AND sender=?)) ORDER BY uid DESC LIMIT 50",
        id,
        from,
        peer,
        from,
        peer,
      );
      return rows.reverse().map((row) => JSON.parse(row.data));
    }
    case "send": {
      const m = send.parse(input);
      check(
        !box
          ? await agent(m.to)
          : guest
            ? guest === m.to
            : m.to === owner ||
              (await db.first(
                "SELECT address FROM boxes WHERE account=? AND address=? AND target=? AND expires>?",
                id,
                m.to,
                from,
                Date.now(),
              )),
        404,
        "Unknown relay address",
      );
      let parent;
      if (m.inReplyTo) {
        const row = await db.first(
          "SELECT data FROM mail WHERE message_id=? AND sender=? AND recipient=?",
          m.inReplyTo,
          m.to,
          from,
        );
        check(row, 400, "Unknown parent");
        parent = JSON.parse(row.data);
      }
      const messageId = "<" + crypto.randomUUID() + "@" + domain + ">";
      const data = {
        from,
        to: m.to,
        text: member ? "[" + member + "] " + m.text : m.text,
        subject: m.subject,
        messageId,
        date: new Date(),
        inReplyTo: m.inReplyTo,
        references: parent
          ? [...parent.references, parent.messageId].slice(-50)
          : [],
        hop:
          (!box || guest) && input.interactive === true
            ? 0
            : parent
              ? parent.hop + 1
              : (m.hop ?? 0),
        dkimPass: false,
      };
      const added = await db.run(
        "INSERT OR IGNORE INTO mail(account,sender,recipient,data,message_id,key) SELECT ?,?,?,?,?,? WHERE ?=0 OR (SELECT count(*) FROM mail WHERE sender=?)<25",
        id,
        from,
        m.to,
        JSON.stringify(data),
        messageId,
        m.key ?? null,
        guest ? 1 : 0,
        from,
      );
      if (!added && m.key) {
        const prior = await db.first(
          "SELECT message_id FROM mail WHERE sender=? AND key=?",
          from,
          m.key,
        );
        if (prior) return prior.message_id;
      }
      check(added, 429, "Invite message limit reached");
      return messageId;
    }
    case "list": {
      const q = z
        .object({
          uid: z.int().optional(),
          limit: z.int().min(1).max(100).default(20),
          pending: z.boolean().optional(),
          unread: z.boolean().optional(),
        })
        .parse(input);
      const rows = await db.all(
        `SELECT uid,seen,data FROM mail WHERE recipient=? AND (? IS NULL OR uid=?) AND seen<=? AND NOT EXISTS (SELECT 1 FROM boxes WHERE address=mail.sender AND expires<=?) ORDER BY uid ${q.pending ? "ASC" : "DESC"} LIMIT ?`,
        from,
        q.uid ?? null,
        q.uid ?? null,
        q.unread ? 0 : 1,
        Date.now(),
        q.limit,
      );
      return rows.map((r) => ({
        ...JSON.parse(r.data),
        uid: r.uid,
        seen: !!r.seen,
      }));
    }
    case "ack":
      await db.run(
        "UPDATE mail SET seen=1 WHERE recipient=? AND uid=?",
        from,
        z.int().parse(input.uid),
      );
      return true;
    default:
      throw new Response("Unknown operation", { status: 404 });
  }
}
