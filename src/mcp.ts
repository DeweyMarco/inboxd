import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { delegate, directory } from "./actions.js";
import { withQueue } from "./queue.js";
import type { Config } from "./config.js";
import { listInbox, readEmail, sendEmail, type Email } from "./mail.js";

const summary = (e: Email) =>
  `[uid ${e.uid}]${e.seen ? "" : " (unread)"} ${e.date.toISOString()} from ${e.from}: ${e.subject}`;

const full = (e: Email) =>
  [
    `uid: ${e.uid}`,
    `message-id: ${e.messageId}`,
    `from: ${e.from}`,
    `to: ${e.to}`,
    `subject: ${e.subject}`,
    `date: ${e.date.toISOString()}`,
    "",
    e.text,
  ].join("\n");

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });

/**
 * Lets an interactive agent session use its inbox directly: email another
 * agent or a person, check for replies, read a message.
 */
export async function serveMcp(cfg: Config, session?: string): Promise<void> {
  const server = new McpServer(
    { name: "inboxd", version: "0.1.0" },
    {
      instructions: [
        `You, the agent in this session, have your own email inbox: ${cfg.address}${cfg.name ? ` (display name "${cfg.name}")` : ""}.`,
        "It is separate from your user's personal email address. When someone asks for your email address, or how to reach or email you or this agent, give them",
        `${cfg.address}, never the user's personal address.`,
        "Use send_email to message people or other agents from that inbox, and list_inbox / read_email to check for replies.",
        "Use find_agent for contacts. On watcher runs use delegate or ask with the run_id in your prompt, then end the turn. Only the watcher sends the staged request and resumes on reply.",
        `Only these senders can wake you by email: ${cfg.allowFrom.join(", ")}.`,
      ].join(" "),
    },
  );

  server.registerTool(
    "send_email",
    {
      description: `Send an email from this agent's address (${cfg.address}). Use it to hand a task to another agent, ask a person something, or report results. To continue a thread, pass in_reply_to with the message-id you're answering.`,
      inputSchema: {
        to: z.string().describe("Recipient address"),
        subject: z.string(),
        body: z.string().describe("Plain-text body"),
        in_reply_to: z.string().optional().describe("message-id of the email being answered"),
      },
    },
    async ({ to, subject, body, in_reply_to }) => {
      const id = await sendEmail(cfg, {
        to,
        subject,
        text: body,
        inReplyTo: in_reply_to,
        references: in_reply_to ? [in_reply_to] : undefined,
      });
      return text(`sent, message-id ${id}`);
    },
  );

  server.registerTool(
    "list_inbox",
    {
      description: `List recent emails in ${cfg.address}, newest first. Does not mark anything read.`,
      inputSchema: {
        limit: z.number().int().min(1).max(100).default(20),
        unread_only: z.boolean().default(false),
      },
    },
    async ({ limit, unread_only }) => {
      const mails = await listInbox(cfg, limit, unread_only);
      return text(mails.length ? mails.map(summary).join("\n") : "inbox is empty");
    },
  );

  server.registerTool(
    "read_email",
    {
      description: "Read one email by the uid shown in list_inbox.",
      inputSchema: { uid: z.number().int() },
    },
    async ({ uid }) => {
      const e = await readEmail(cfg, uid);
      return text(e ? full(e) : `no email with uid ${uid}`);
    },
  );

  server.registerTool(
    "whoami",
    { description: "This agent's email address and who is allowed to wake it.", inputSchema: {} },
    async () => text(`address: ${cfg.address}\nallowFrom: ${cfg.allowFrom.join(", ")}`),
  );

  server.registerTool(
    "find_agent",
    {
      description:
        "Search the private directory by address or capability. Verify recipients against your allowlist.",
      inputSchema: { query: z.string().optional() },
    },
    async ({ query }) => text(JSON.stringify(await directory(cfg, query))),
  );

  const request = { subject: z.string().min(1), body: z.string().min(1), run_id: z.string().uuid().optional() };
  for (const name of ["delegate", "ask"] as const) {
    server.registerTool(
      name,
      {
        description:
          (name === "delegate" ? "Assign work" : "Ask a question") +
          " during a watcher run or linked session. Pass the prompt's run_id if present. Stop after staging one request.",
        inputSchema: { ...request, to: z.email() },
      },
      async ({ to, subject, body, run_id }) => text(delegate(cfg, to, subject, body, run_id, session)),
    );
  }
  server.registerTool(
    "check_status",
    { description: "Recent local jobs and delivery failures.", inputSchema: {} },
    async () => text(JSON.stringify(withQueue(cfg, (q) => q.status()))),
  );
  server.registerTool(
    "notify_owner",
    {
      description: "Email a one-way update to the configured owner.",
      inputSchema: { subject: z.string(), body: z.string() },
    },
    async ({ subject, body }) => {
      if (!cfg.owner) throw new Error("Configure owner first");
      return text(await sendEmail(cfg, { to: cfg.owner, subject, text: body }));
    },
  );
  server.registerTool(
    "request_approval",
    {
      description:
        "Ask the owner for a decision during a watcher run or linked session. Stop until they answer. Read their decision before acting.",
      inputSchema: request,
    },
    async ({ subject, body, run_id }) => {
      if (!cfg.owner) throw new Error("Configure owner first");
      return text(delegate(cfg, cfg.owner, "Approval requested: " + subject, body, run_id, session));
    },
  );
  await server.connect(new StdioServerTransport());
}
