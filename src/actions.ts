import type { Config } from "./config.js";
import { rpc } from "./relay.js";
import { withQueue } from "./queue.js";

export async function directory(c: Config, query = "") {
  const contacts = c.relay
    ? await rpc<{ address: string; description: string }[]>(c.relay, "directory")
    : Object.entries(c.contacts ?? {}).map(([address, description]) => ({ address, description }));
  return contacts.filter((a) => (a.address + " " + a.description).toLowerCase().includes(query.toLowerCase()));
}

export function delegate(
  c: Config,
  to: string,
  subject: string,
  body: string,
  id = process.env.INBOXD_RUN_ID,
  session?: string,
) {
  if (session && !process.env.INBOXD_RUN_ID) {
    const job = withQueue(c, (q) => q.start(session, to, subject, body));
    return "Queued " + job + ". End this session. The watcher resumes it on reply and emails the owner.";
  }
  if (process.env.INBOXD_RUN_ID && id !== process.env.INBOXD_RUN_ID) throw new Error("Wrong run_id");
  if (!id) throw new Error("Automatic resumption needs a watcher run_id. For one-way messages use send_email.");
  withQueue(c, (q) => q.stage(id, to, subject, body));
  return "Request staged. End this turn now. The watcher sends after saving the session and resumes it on reply.";
}
