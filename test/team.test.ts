import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { createRelay, rpc } from "../src/relay.js";
import { loadConfig, type Config } from "../src/config.js";
import { listInbox, sendEmail } from "../src/mail.js";
import { withQueue, Queue } from "../src/queue.js";
import { State } from "../src/state.js";
import { watch } from "../src/watch.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

test("offline handoff → specialist → resumed requester → owner", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "inboxd-team-"));
  const admin = randomUUID();
  const server = createRelay(join(dir, "mail.db"), "team.test", admin);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const port = server.address();
  assert(port && typeof port !== "string");
  const url = "http://127.0.0.1:" + port.port;
  const cli = resolve("dist/cli.js");
  async function register(name: string, command: string) {
    const path = join(dir, name + ".json");
    await promisify(execFile)(
      process.execPath,
      [
        cli,
        "-c",
        path,
        "init",
        "--relay",
        url,
        "--name",
        name,
        "--owner",
        "owner@team.test",
        "--allow",
        "api@team.test,app@team.test",
        "--description",
        name + " engineering",
      ],
      { env: { ...process.env, INBOXD_ADMIN: admin } },
    );
    const config = JSON.parse(readFileSync(path, "utf8"));
    config.agent = { type: "command", command, cwd: dir };
    writeFileSync(path, JSON.stringify(config));
    return loadConfig(path);
  }
  const owner = await register("owner", "false");
  const app = await register(
    "app",
    `set -e
    data=$(cat)
    if [ -z "$INBOXD_SESSION" ]; then
      node "${cli}" delegate --to api@team.test --subject Schema --body "What is the field name?"
      echo INBOXD_SESSION=app-123
    else
      echo "$data" | grep -q account_id
      echo "Use account_id (resumed $INBOXD_SESSION)"
    fi`,
  );
  const api = await register("api", "cat >/dev/null; echo account_id; echo INBOXD_SESSION=api-456");
  await assert.rejects(rpc({ url, token: "wrong" }, "directory"), /Access denied/);
  await assert.rejects(rpc(owner.relay!, "provision", { name: "fake" }), /Access denied/);
  const mcp = new Client({ name: "test", version: "1" });
  await mcp.connect(
    new StdioClientTransport({ command: process.execPath, args: [cli, "-c", app.configPath!, "mcp"] }),
  );
  try {
    const result = await mcp.callTool({ name: "find_agent", arguments: { query: "api" } });
    assert.match(JSON.stringify(result), /api@team.test/);
    assert.equal((await mcp.listTools()).tools.length, 10);
  } finally {
    await mcp.close();
  }
  const message = { to: app.address, subject: "Update client", text: "Which API field?", key: randomUUID() };
  const root = await sendEmail(owner, message);
  assert.equal(await sendEmail(owner, message), root);
  console.log("Owner → app: Which API field?");
  await watch(app, true);
  assert.equal(withQueue(app, (q) => q.status())[0].status, "waiting");
  assert.equal((await listInbox(owner, 10)).length, 0);
  const [req] = await listInbox(api, 10);
  console.log("App → API:", req.text);
  await assert.rejects(
    sendEmail(owner, { to: app.address, text: "fake", subject: "fake", inReplyTo: req.messageId }),
    /Unknown parent/,
  );
  await watch(api, true);
  console.log("API → app:", (await listInbox(app, 10))[0].text);
  await watch(app, true);
  await watch(app, true);
  const answers = await listInbox(owner, 10);
  assert.equal(answers.length, 1);
  assert.equal(answers[0].inReplyTo, root);
  assert.equal(answers[0].text, "Use account_id (resumed app-123)");
  console.log("App → owner:", answers[0].text);
  assert.deepEqual(
    withQueue(app, (q) => q.status().map((x) => x.status)),
    ["done", "answered"],
  );
  const linked = new Client({ name: "linked", version: "1" });
  await linked.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [cli, "-c", app.configPath!, "mcp", "--session", "interactive-987"],
    }),
  );
  try {
    const call = await linked.callTool({
      name: "ask",
      arguments: { to: api.address, subject: "Another question", body: "What field?" },
    });
    assert.match(JSON.stringify(call), /Queued/);
  } finally {
    await linked.close();
  }
  await watch(app, true);
  await watch(api, true);
  await watch(app, true);
  const [linkedAnswer] = await listInbox(owner, 10);
  assert.equal(linkedAnswer.text, "Use account_id (resumed interactive-987)");
  assert.equal(linkedAnswer.inReplyTo, undefined);
});

test("durable retries reuse completed output, isolate senders and stop at the retry limit", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "inboxd-retry-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const c: Config = {
    stateDir: dir,
    address: "app@test.local",
    allowFrom: ["owner@test.local", "other@test.local"],
    agent: {
      type: "command",
      cwd: dir,
      command: "cat >/dev/null; echo ran >> runs; echo ok; echo INBOXD_SESSION=123",
    },
    relay: { url: "http://invalid.example", token: "invalid" },
  };
  const q = new Queue(c),
    state = new State(dir);
  const e = {
    from: "owner@test.local",
    to: c.address,
    subject: "Hi",
    date: new Date(),
    text: "Hello",
    messageId: "<test>",
    uid: 1,
    references: [],
    hop: 0,
    seen: false,
    dkimPass: false,
  };
  assert.equal(q.enqueue({ ...e, from: "nobody@test.local" }), false);
  assert.equal(q.enqueue({ ...e, hop: 7 }), false);
  q.enqueue(e);
  q.enqueue(e);
  const log = t.mock.method(console, "error", () => {});
  for (let i = 0; i < 6; i++) await q.drain(state, Number.MAX_SAFE_INTEGER);
  assert.equal(log.mock.callCount(), 5);
  assert.equal(q.status().length, 1);
  assert.equal(q.status()[0].status, "failed");
  assert.equal(readFileSync(join(dir, "runs"), "utf8"), "ran\n");
  assert.equal(state.session(JSON.stringify([c.address, "other@test.local", e.messageId])), undefined);
  q.close();
  assert.equal(
    withQueue(c, (q) => q.retry(String(q.status()[0].id))),
    1,
  );
});

test("Claude and Codex CLI adapters create and resume with a bound MCP server", async (t) => {
  const { runAgent } = await import("../src/runners.js");
  const dir = mkdtempSync(join(tmpdir(), "inboxd-runners-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const run = randomUUID();
  for (const type of ["claude", "codex"] as const) {
    writeFileSync(
      join(dir, type),
      `#!/usr/bin/env node
const fs=require('node:fs');
const args=process.argv.slice(2);
fs.readFileSync(0);
fs.writeFileSync("args",JSON.stringify(args));
if(process.argv[1].endsWith("claude")){
  console.log(JSON.stringify({session_id:args[args.indexOf(args.includes("--resume")?"--resume":"--session-id")+1],result:"ok"}));
}else{
  fs.writeFileSync(args[args.indexOf("-o")+1],"ok");
  console.log(JSON.stringify({thread_id:"thread-1"}));
}`,
      { mode: 0o755 },
    );
    const env = {
      PATH: dir + ":" + process.env.PATH,
      INBOXD_RUN_ID: run,
      INBOXD_CONFIG: join(dir, "config.json"),
    };
    const agent = { type, cwd: dir };
    const start = await runAgent(agent, "hi", undefined, 5000, env);
    assert.ok(start.sessionId);
    const next = await runAgent(agent, "again", start.sessionId, 5000, env);
    assert.equal(next.sessionId, start.sessionId);
    assert.equal(next.output, "ok");
    const args = JSON.parse(readFileSync(join(dir, "args"), "utf8"));
    assert.ok(args.includes(start.sessionId));
    assert.ok(args.includes(type === "claude" ? "--resume" : "resume"));
    assert.ok(args.join(" ").includes(run));
    assert.ok(args.join(" ").includes(env.INBOXD_CONFIG));
  }
});

test("mail authentication uses the receiver's first result and exact signing domain", async () => {
  const { parseEmail } = await import("../src/mail.js");
  async function check(header: string) {
    const raw = Buffer.from(
      "From: a@example.com\r\nAuthentication-Results: " +
        header +
        "\r\nAuthentication-Results: trusted; dkim=pass header.d=example.com\r\n\r\nhello",
    );
    return (await parseEmail(1, raw, false, "trusted")).dkimPass;
  }
  assert.equal(await check("trusted; dkim=pass header.d=example.com"), true);
  assert.equal(await check("trusted; dkim=fail header.d=example.com"), false);
  assert.equal(await check("unknown; dkim=pass header.d=example.com"), false);
  assert.equal(await check("trusted; dkim=pass header.d=other.test"), false);
});

test("guest access is limited to one agent, expires and can be revoked", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "inboxd-guest-"));
  const token = randomUUID();
  const server = createRelay(":memory:", "team.test", token);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const port = server.address();
  assert(port && typeof port !== "string");
  const url = "http://127.0.0.1:" + port.port;
  const admin = { url, token };
  type Account = { address: string; token: string };
  const create = async (name: string, managed = true) => ({
    url,
    ...(await rpc<Account>(admin, "provision", { name, managed })),
  });
  const target = await create("helper"),
    other = await create("second"),
    internal = await create("private", false);
  const invite = async (address: string) => ({
    url,
    ...(await rpc<Account>(admin, "invite", { target: address, label: "Guest" })),
  });
  await assert.rejects(invite(internal.address), /Unknown/);
  const guest = await invite(target.address);
  const sibling = await invite(target.address);
  const send = (sender: Account & { url: string }, to: string) =>
    rpc(sender, "send", { to, subject: "Help", text: "Hello" });
  assert.deepEqual(await rpc(guest, "directory"), [{ address: target.address, description: "" }]);
  await assert.rejects(rpc(guest, "provision", { name: "fake" }), /Access denied/);
  await assert.rejects(rpc(guest, "invite", { target: target.address, label: "fake" }), /Access denied/);
  for (const recipient of [other, internal, sibling])
    await assert.rejects(send(guest, recipient.address), /Unknown/);
  await assert.rejects(send(other, guest.address), /Unknown/);
  await assert.rejects(send(target, internal.address), /Unknown/);
  const guestPath = join(dir, "guest.json");
  writeFileSync(
    guestPath,
    JSON.stringify({
      address: guest.address,
      relay: { url, token: guest.token },
      allowFrom: [target.address],
      agent: { type: "codex" },
    }),
  );
  const client = new Client({ name: "guest", version: "1" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [resolve("dist/cli.js"), "-c", guestPath, "mcp"],
    }),
  );
  t.after(() => client.close());
  const result = await client.callTool({
    name: "send_email",
    arguments: { to: target.address, subject: "Help", body: "Hello" },
  });
  assert.match(JSON.stringify(result), /sent, message-id/);
  const cfg: Config = {
    address: target.address,
    relay: target,
    stateDir: dir,
    allowFrom: ["*@guest.team.test"],
    configPath: join(dir, "dummy"),
    agent: {
      type: "command",
      command: 'cat >/dev/null; test -z "$INBOXD_CONFIG$INBOXD_RUN_ID" && echo "Hi guest"',
    },
  };
  await watch(cfg, true);
  const received = await client.callTool({ name: "list_inbox", arguments: {} });
  assert.match(JSON.stringify(received), /helper@team.test/);
  const history = await rpc<{ text: string; inReplyTo?: string; messageId: string }[]>(guest, "history", {
    peer: target.address,
  });
  assert.equal(history.length, 2);
  assert.equal(history[1].text, "Hi guest");
  assert.equal(history[1].inReplyTo, history[0].messageId);
  assert.deepEqual(await rpc(sibling, "history", { peer: target.address }), []);
  for (let i = 1; i < 25; i++) await send(guest, target.address);
  await assert.rejects(send(guest, target.address), /limit/);
  await rpc(admin, "revoke", { address: guest.address });
  await assert.rejects(rpc(guest, "workspace"), /Access denied/);
  await assert.rejects(send(target, guest.address), /Unknown/);
  assert.deepEqual(await rpc(target, "list", { unread: true }), []);
  t.mock.method(Date, "now", () => new Date().getTime() + 8 * 86400000);
  await assert.rejects(rpc(sibling, "workspace"), /Access denied/);
});
