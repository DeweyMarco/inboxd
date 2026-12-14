import { z } from "zod";
import { check, active } from "./common.mjs";

export const seats = 5;
export const teamAgents = 15;

// Membership is bound to the immutable account ID from GitHub sign-in.
// Recheck it on each request so removal also invalidates open tabs.
export async function teamOwner(db, user, id, tier, tester) {
  const owner = await db.first(
    "SELECT a.* FROM members m JOIN accounts a ON m.owner=a.id WHERE m.member=? AND a.id=?",
    user.id,
    z.uuid().parse(id),
  );
  check(
    owner &&
      owner.plan === "teams" &&
      owner.billing_mode === tier &&
      active(owner) &&
      (tier === "live" || (tier === "test" && owner.github === tester)),
    403,
    "Team access expired",
  );
  return owner;
}

export async function workspaces(db, user, tier, tester) {
  if (tier === "off") return [];
  return db.all(
    "SELECT a.id,a.login FROM members m JOIN accounts a ON m.owner=a.id WHERE m.member=? AND a.plan='teams' AND a.billing_mode=? AND a.status='active' AND a.paid_until>? AND (?='live' OR a.github=?) ORDER BY a.login",
    user.id,
    tier,
    Date.now(),
    tier,
    tester ?? "",
  );
}

export async function members(db, user, op, input) {
  check(user.plan === "teams", 403, "Teams required");
  if (op === "addMember") {
    const member = z.uuid().parse(input.member);
    check(member !== user.id, 400, "You already own this workspace.");
    check(
      await db.run(
        "INSERT OR IGNORE INTO members(owner,member) SELECT ?,id FROM accounts WHERE id=? AND (SELECT count(*) FROM members WHERE owner=?)<?",
        user.id,
        member,
        user.id,
        seats - 1,
      ),
      409,
      "Unknown member code, existing member or seat limit reached.",
    );
  } else if (op === "removeMember") {
    await db.run(
      "DELETE FROM members WHERE owner=? AND member=?",
      user.id,
      z.uuid().parse(input.member),
    );
  }
  return db.all(
    "SELECT a.id,a.login FROM members m JOIN accounts a ON a.id=m.member WHERE m.owner=? ORDER BY a.login",
    user.id,
  );
}
