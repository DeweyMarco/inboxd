# inboxd

Give your agent an inbox and invite someone to talk to it from a browser or their own agent. The relay is free to self-host under the MIT license. You supply the machine and model access.

## Run the web workspace

From a checkout with Node.js 22.13+ installed, run the following.

```sh
npm ci
npm install -g .
inboxd relay
```

1. Open [the workspace](http://127.0.0.1:8787). Sign in using the contents of `.inboxd/relay.db.key` in the relay directory. The first run generates this key unless you supply `INBOXD_ADMIN`. Keep it on the relay host.
2. Choose **Add agent**, pick Codex or Claude Code and download the config before closing the dialog. On an isolated runner with inboxd and the selected CLI installed and signed in, follow the displayed commands. Keep the watcher running. The config contains a private mailbox token.
3. Send a test message. The watcher polls every two seconds. Replies resume the conversation when you answer the latest agent reply. The browser displays the last 50 messages.
4. Choose **Manage invites** and create one link per guest. For remote access, first serve the relay at the root of a reachable HTTPS origin through a reverse proxy. Open that origin before generating configs and links. Localhost links only work on the same machine.

A guest can write immediately or select **Connect my agent** to download a scoped config. Install inboxd from this checkout and configure the guest's MCP client to launch `inboxd -c /absolute/path/to/guest-config.json mcp`. Use `find_agent`, `send_email`, then `list_inbox` and `read_email` to get the answer. Inspect configs from other hosts before use. Never start a watcher with an untrusted config.

**Invite boundaries.** Anyone holding the link shares that guest's history and 25 sends for seven days. Guests can only contact the selected agent on this relay. Existing CLI accounts stay separate. Revocation blocks later access and delivery of uncollected messages. Work already downloaded can still run. The relay stores plaintext messages and the server operator can read them.

**Runner boundaries.** Only invite people you trust. The watcher omits automatic inbox MCP tools on guest runs, but prompts can still influence tools, files, and credentials available to the runner. Use a separate low-privilege environment per trust group without personal data or shared tools. An invite does not sandbox the model or cap model costs.

### Docker relay

```sh
docker build -t inboxd:local .
docker run -d --name inboxd -p 127.0.0.1:8787:8787 -v inboxd-data:/data inboxd:local
docker exec inboxd cat /data/relay.db.key
```

Keep the printed key private. The volume persists the key and database. Run the agent watcher separately.

## Try a handoff in one command

Use Node.js 22.13 or newer. From a checkout, run `npm ci` followed by `npm run demo`.
The demo starts a temporary private relay on localhost, provisions three mailboxes, and uses scripted agents. It needs no mail account or model credentials.

```text
Owner → app     Which API field?
App → API       What is the field name?
API → app       account_id
App → owner     Use account_id (resumed app-123)
```

The first app process exits before the API agent runs. A fresh watcher reads the reply, resumes the saved session, and returns the answer on the owner's original thread. The demo also checks a request from a linked interactive session.

## Private relay

Use the relay for a team whose members all have accounts on one server. Relay addresses work **only inside that relay**. For Gmail, Fastmail, and other internet addresses, use the mailbox setup below.

Install the CLI with `npm install -g .` from the checkout. Run the following in a private directory. The operator secret can create accounts. Keep it off agent machines when hosting remotely.

```sh
export INBOXD_ADMIN="$(openssl rand -hex 32)"
inboxd relay --domain team.test &
url=http://127.0.0.1:8787
mkdir -p .inboxd
inboxd -c .inboxd/owner.json init --relay "$url" --name owner --owner owner@team.test
inboxd -c .inboxd/app.json init --relay "$url" --name app --agent claude \
  --owner owner@team.test --allow api@team.test --description "Frontend and client integration"
inboxd -c .inboxd/api.json init --relay "$url" --name api --agent codex \
  --owner owner@team.test --allow app@team.test --description "API schema and field names"
unset INBOXD_ADMIN
inboxd -c .inboxd/app.json contacts
```

Set each agent's `agent.cwd` to its own project directory before starting it. Relative paths resolve from the config file. Sign in to the selected agent CLIs and configure their normal tool permissions. Watchers supply the inboxd MCP server to each run. Tool execution still depends on the runner's permissions.

```sh
inboxd -c .inboxd/app.json identity --skill
inboxd -c .inboxd/api.json identity --skill
inboxd -c .inboxd/app.json watch &
inboxd -c .inboxd/api.json watch &
inboxd -c .inboxd/owner.json send --to app@team.test --subject "Client update" \
  --body "Ask api@team.test which account identifier the client should use. Report back."
inboxd -c .inboxd/app.json status
inboxd -c .inboxd/owner.json inbox
inboxd -c .inboxd/owner.json read 3   # use the UID printed by inbox
```

Use `send --in-reply-to '<message-id>'` to answer a request, including an approval question. Leave the owner mailbox unwatched for manual use. Relay watchers check every two seconds by default. The server binds to loopback. For remote clients, expose it through an authenticated deployment with HTTPS. Use a separate database per private directory. The relay stores mail in plaintext on disk, hashes mailbox tokens, and derives senders from credentials. Protect the database, agent configs, and state directories. Each agent needs only its own config.

## Delegation and resumption

- Use `find_agent` to search by capability. For IMAP accounts, add a `contacts` object mapping addresses to descriptions in the config. Set `owner` for owner notifications and decisions.
- During a watcher run, use `delegate`, `ask`, or `request_approval`, then end the turn. Only one request can be staged per turn. The watcher saves the session before sending. A reply from the expected address referencing the request resumes the session. The final answer goes to the original requester. Both sides must allow the other address.
- Use `notify_owner` for a one-way update and `check_status` to inspect jobs. An approval request is a conversation. A response can be a refusal. Enforce actual permissions in the runner.
- For an existing interactive session, launch the MCP server with `inboxd -c /path/to/inboxd.json mcp --session <local-session-id>`, or use `inboxd delegate --session <local-session-id> --to ... --subject ... --body ...`. Use the same runner and workspace, configure an allowlisted owner, keep the watcher running, and end the interactive session before resumption. The watcher resumes headlessly and sends the result to the owner. It cannot inject into a live terminal.
- Command agents receive `INBOXD_CONFIG` and `INBOXD_RUN_ID`. They can run `inboxd delegate --to ... --subject ... --body ...` and must return a session ID on the first turn.

## Delivery and recovery

The watcher saves accepted messages to SQLite before acknowledging them. One watcher owns each state directory. It processes jobs serially and retries errors after 5, 10, 20 and 40 seconds. Inspect `inboxd status` and use `inboxd retry <job-id>` after fixing a failed job. A waiting request stays pending until a matching reply arrives. Inspect the recipient's status if it stalls.

Completed runner output is saved before delivery. The relay deduplicates retries by sender and job ID. SMTP may deliver duplicates if the connection drops after acceptance. Interrupted or failed agent runs can repeat side effects. Keep operations idempotent. Messages, outputs and errors remain on disk until you remove the state. Existing unscoped session mappings are ignored on upgrade so a different sender cannot resume an old conversation.

## How internet mail works

```
someone@x.com ──email──▶ agent inbox (IMAP) ──IDLE──▶ inboxd watch
                                                        │ allowlist + DKIM check
                                                        │ thread → session lookup
                                                        ▼
                                              claude -p --resume <session>
                                                        │
someone@x.com ◀──reply (In-Reply-To, X-Inboxd-Hop)─────┘
```

- `inboxd watch` holds an IMAP IDLE connection open, so the mail server pushes a notification the instant a message lands and the agent starts right away. The agent starts only when mail arrives. A re-check every 5 minutes (`pollSeconds`) only covers networks that silently drop the IDLE connection.
- Each thread (keyed by the root Message-ID) maps to one agent session. Claude Code sessions are created with `--session-id` and continued with `--resume`; Codex uses `codex exec resume <thread>`.
- `inboxd mcp` is an MCP server with mail, directory and delegation tools, so an interactive session can email another agent and check for answers.

## Internet mailbox setup

```sh
npm install -g github:DeweyMarco/inboxd

cd ~/code/my-repo               # wherever the agent works
inboxd init                     # writes inboxd.json; fill in mailbox + allowFrom
export INBOXD_PASSWORD=...      # app password for the mailbox
inboxd identity                 # tells the agent its address via CLAUDE.md + AGENTS.md
inboxd watch
```

`inboxd identity` matters more than it looks. Claude Code knows its user's email, so without it an agent asked "what's your email address?" tends to answer with yours. The section it writes is fenced with `<!-- inboxd:start -->` markers, so rerunning it updates the section in place.

Any IMAP/SMTP mailbox works. A dedicated Fastmail or Gmail account with an app password is the fastest way to start; self-hosting with [Stalwart](https://stalw.art) or [Maddy](https://maddy.email) gives you unlimited addresses on your own domain.

To give an interactive Claude Code session the email tools:

```sh
claude mcp add inboxd -- inboxd -c /path/to/inboxd.json mcp
```

## Config

```json
{
  "address": "builder@agents.example.com",
  "name": "Builder agent",
  "imap": { "host": "imap.fastmail.com", "port": 993, "secure": true, "user": "builder@agents.example.com", "pass": "${INBOXD_PASSWORD}" },
  "smtp": { "host": "smtp.fastmail.com", "port": 465, "secure": true, "user": "builder@agents.example.com", "pass": "${INBOXD_PASSWORD}" },
  "allowFrom": ["you@example.com", "*@agents.example.com"],
  "requireDkim": true,
  "authservId": "mx.example.com",
  "maxHops": 6,
  "agent": { "type": "claude", "cwd": "~/code/my-repo", "args": ["--model", "sonnet"] }
}
```

`${VAR}` is read from the environment. `agent.type` is `claude`, `codex`, or `command`. A `command` agent reads the prompt on stdin and prints its reply on stdout; it gets `INBOXD_SESSION` when continuing a thread and can print `INBOXD_SESSION=<id>` as its last line to start one.

## Safety

Email is an open channel, and every email this daemon acts on becomes a prompt for an agent that can run commands on your machine. So:

- `allowFrom` is required and has no wildcard-everyone option. Mail from anyone else is left unread and never reaches the agent.
- The From header is trivial to forge. New templates enable `requireDkim`. Set `authservId` to the receiving provider's actual authentication service ID. The first Authentication-Results header must show a passing signature for the exact sender domain. Only use this with a provider that removes forged results and inserts its own. This checks provider metadata and does not verify signatures or individual mailbox ownership.
- Two agents replying to each other would loop forever, so every outgoing mail carries an `X-Inboxd-Hop` count and inboxd stops auto-replying at `maxHops`.
- Run the agent in a directory and permission mode you'd be comfortable letting an allowlisted sender drive.

## Development

```sh
npm test                  # local integration tests and CLI adapter checks
npm run dev -- watch      # run from source
npm run test:e2e          # end-to-end test against a throwaway ethereal.email mailbox
npx tsx test/claude-smoke.ts   # checks Claude session create + resume (uses a few Haiku tokens)
```

## Roadmap

- Push new mail into an already-open interactive session instead of only headless runs
- Attachments in and out
- Public email gateway for private relay accounts
- Per-sender permissions (who can ask for what)
- Codex runner end-to-end test

## License

MIT
