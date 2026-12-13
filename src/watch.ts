import type { ImapFlow } from "imapflow";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import type { Config } from "./config.js";
import { imapClient, parseEmail, type Email } from "./mail.js";
import { State } from "./state.js";
import { Queue } from "./queue.js";
import { mailboxes, rpc } from "./relay.js";
export { buildPrompt } from "./queue.js";

export async function handleEmail(cfg: Config, state: State, e: Email) {
  const q = new Queue(cfg);
  try {
    q.enqueue(e);
    await q.drain(state);
  } finally {
    q.close();
  }
}

async function collect(client: ImapFlow, queue: Queue, state: State) {
  const lock = await client.getMailboxLock("INBOX");
  try {
    const uids = await client.search({ seen: false }, { uid: true });
    for (const uid of uids || []) {
      let msg = await client.fetchOne(String(uid), { source: true }, { uid: true });
      if (!msg || !msg.source) {
        await client.mailboxOpen("INBOX");
        msg = await client.fetchOne(String(uid), { source: true }, { uid: true });
      }
      if (!msg || !msg.source) continue;
      const mail = await parseEmail(uid, msg.source, false, queue.cfg.authservId);
      if (!state.isProcessed(mail.messageId) && queue.enqueue(mail))
        await client.messageFlagsAdd(String(uid), ["\\Seen"], { uid: true });
    }
  } finally {
    lock.release();
  }
}

export async function collectRelay(queue: Queue) {
  const relay = queue.cfg.relay!;
  const messages = await mailboxes(relay, { unread: true, pending: true, limit: 50 });
  for (const e of messages) {
    queue.enqueue(e);
    await rpc(relay, "ack", { uid: e.uid });
  }
}

export async function watch(cfg: Config, once = false) {
  const state = new State(cfg.stateDir);
  const lock = new DatabaseSync(join(cfg.stateDir, "watch.lock"));
  try {
    lock.exec("BEGIN EXCLUSIVE");
  } catch {
    lock.close();
    throw new Error("A watcher already owns this state directory");
  }
  const q = new Queue(cfg);
  q.recover();
  // Finish interrupted sends before collecting their replies. Relay retries
  // return the original message ID, so the waiting link can be restored.
  if (cfg.relay) await q.drain(state);
  let client: ImapFlow | undefined;
  let collecting = false,
    again = false,
    next = 0;
  async function drain(force = false) {
    if (force) next = 0;
    if (collecting) {
      again = true;
      return;
    }
    collecting = true;
    try {
      do {
        again = false;
        if (Date.now() >= next) {
          next = Date.now() + (cfg.pollSeconds ?? 300) * 1000;
          try {
            if (cfg.relay) await collectRelay(q);
            else {
              if (!client) {
                const connection = imapClient(cfg);
                client = connection;
                connection.on("exists", () => void drain(true).catch(console.error));
                connection.on("error", (err) => console.error("IMAP", err.message));
                connection.on("close", () => {
                  if (client === connection) {
                    client = undefined;
                    next = 0;
                  }
                });
                await connection.connect();
                await connection.mailboxOpen("INBOX");
              }
              if (client) await collect(client, q, state);
            }
          } catch (err) {
            client?.close();
            client = undefined;
            next = Date.now() + 10000;
            if (once) throw err;
            console.error("Collection failed", err);
          }
        }
        await q.drain(state);
      } while (again && !once);
    } finally {
      collecting = false;
    }
  }
  console.error("Watching", cfg.address);
  if (once) {
    try {
      await drain();
    } finally {
      await client?.logout();
      q.close();
      lock.close();
    }
    return;
  }
  await drain();
  setInterval(() => void drain().catch(console.error), 1000);
}
