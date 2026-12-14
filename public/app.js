const $ = (id) => document.getElementById(id);
const hosted = !!$("plan");
const home = hosted ? "/pro" : "/";
const selectedTeam = hosted
  ? new URLSearchParams(location.search).get("team")
  : null;
let token =
  new URLSearchParams(location.hash.slice(1)).get("invite") ||
  sessionStorage.keyToken;
if (location.hash.startsWith("#invite=")) history.replaceState(null, "", home);
let workspace,
  peer,
  latestReply,
  last,
  serial = 0;
function report(err) {
  const error = $("error");
  (document.querySelector("dialog[open]") || document.body).append(error);
  error.textContent = err.message;
  error.hidden = false;
}
function action(id, fn) {
  const el = $(id);
  el.addEventListener(el.tagName === "FORM" ? "submit" : "click", async (e) => {
    e.preventDefault();
    const btn = e.submitter || el;
    btn.disabled = true;
    $("error").hidden = true;
    try {
      await fn();
    } catch (err) {
      report(err);
    } finally {
      btn.disabled = false;
    }
  });
}
async function api(method, data = {}) {
  if (!window.isSecureContext)
    throw Error("Use HTTPS or open the relay on localhost.");
  if (
    selectedTeam &&
    !token &&
    ["workspace", "history", "send"].includes(method)
  )
    data = { ...data, team: selectedTeam };
  const r = await fetch("/v1/" + method, {
    method: "POST",
    redirect: "error",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    body: JSON.stringify(data),
  });
  if (!r.ok) {
    if ([402, 403].includes(r.status) && workspace) {
      sessionStorage.removeItem("keyToken");
      location.replace(home);
      throw Error("Access expired");
    }
    throw Error(
      r.status === 403 ? "Invalid key or expired invite" : await r.text(),
    );
  }
  return r.json();
}
document
  .querySelectorAll("[data-open]")
  .forEach((btn) => (btn.onclick = () => $("login").showModal()));
document
  .querySelectorAll(".close")
  .forEach((btn) => (btn.onclick = () => btn.closest("dialog").close()));
document.querySelectorAll("dialog").forEach(
  (el) =>
    (el.onclose = () => {
      $("error").hidden = true;
      document.body.append($("error"));
    }),
);
action("logout", async () => {
  if (hosted && !token) await api("logout");
  sessionStorage.removeItem("keyToken");
  location.replace(home);
});
if (!hosted)
  action("signin", async () => {
    token = $("key").value.trim();
    await openDesk();
  });
function element(tag, text, cls = "") {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = cls;
  return node;
}
async function openDesk(select) {
  workspace = await api("workspace");
  if (token) sessionStorage.keyToken = token;
  if (!hosted) $("key").value = "";
  $("login")?.close();
  $("home").hidden = $("nav").hidden = true;
  $("desk").hidden = $("logout").hidden = false;
  $("role").textContent = workspace.member
    ? "Shared inbox"
    : workspace.owner
      ? "Workspace"
      : "Guest access";
  $("add").hidden = $("invite").hidden = !workspace.owner;
  $("connect").hidden = workspace.owner || !!workspace.member;
  $("limit").textContent = workspace.owner
    ? ""
    : workspace.remaining +
      " sends left · Expires " +
      new Date(workspace.expires).toLocaleDateString();
  if (hosted && (workspace.owner || workspace.member)) {
    if (workspace.member) {
      $("empty").querySelector("h2").textContent = "No agents yet";
      $("empty").querySelector("p").textContent =
        "The team owner can connect an agent.";
    }
    $("members").hidden = !workspace.owner || workspace.limit <= 5;
    $("manage").hidden = !workspace.owner;
    $("limit").textContent =
      workspace.agents.length +
      "/" +
      workspace.limit +
      " agents · " +
      workspace.messages +
      " messages";
    $("add").disabled = workspace.agents.length >= workspace.limit;
  }
  peer = select || peer || workspace.agents[0]?.address;
  $("agents").replaceChildren();
  for (const { address } of workspace.agents) {
    const btn = element(
      "button",
      address.split("@")[0],
      peer === address ? "selected" : "",
    );
    btn.onclick = () => {
      if (address !== peer) {
        $("message").value = "";
        $("fresh").checked = false;
        openDesk(address).catch(report);
      }
    };
    $("agents").append(btn);
  }
  if (hosted) $("rotate").hidden = !workspace.owner || !peer;
  $("active").hidden = !peer;
  $("empty").hidden = !!peer;
  if (peer) {
    $("title").textContent = peer;
    await refresh();
  }
}
async function refresh() {
  const id = ++serial;
  const rows = await api("history", { peer });
  if (id !== serial) return;
  const current = peer + rows.at(-1)?.messageId;
  if (last === current) return;
  last = current;
  const messages = $("messages");
  messages.replaceChildren();
  latestReply = rows.at(-1)?.from === peer ? rows.at(-1) : undefined;
  if (!rows.length)
    messages.append(
      element(
        "p",
        "No messages yet. Send a message to start a thread. Replies appear here when the agent runs.",
      ),
    );
  for (const row of rows) {
    const mine = row.from !== peer;
    const bubble = element("div", row.text, mine ? "mine" : "");
    bubble.prepend(
      element(
        "small",
        (mine ? "You" : peer.split("@")[0]) +
          " · " +
          new Date(row.date).toLocaleTimeString([], {
            hour: "2-digit",
            minute: "2-digit",
          }),
      ),
    );
    messages.append(bubble);
  }
  messages.scrollTop = messages.scrollHeight;
}
action("compose", async () => {
  const text = $("message").value.trim();
  if (!text) return;
  const reply = $("fresh").checked ? null : latestReply;
  await api("send", {
    to: peer,
    text,
    subject: reply?.subject || text.split(/[\r\n]/)[0].slice(0, 90),
    inReplyTo: reply?.messageId,
    interactive: true,
  });
  $("message").value = "";
  $("fresh").checked = false;
  await openDesk();
});
action("add", () => $("create").showModal());
function setup(account, guest) {
  const name = account.address.split("@")[0],
    file = "inboxd-" + name + ".json";
  const config = {
    address: account.address,
    relay: { url: location.origin, token: account.token },
    allowFrom: guest
      ? [peer]
      : [workspace.address, "*@guest." + account.address.split("@")[1]],
    owner: guest ? undefined : workspace.address,
    stateDir: ".inboxd/" + name,
    pollSeconds: 2,
    agent: {
      type: guest ? "codex" : $("runner").value,
      cwd: guest ? "." : "./workspace",
      args:
        !guest && $("runner").value === "codex"
          ? ["--skip-git-repo-check"]
          : [],
    },
  };
  $("setupTitle").textContent = guest ? "Connect your agent" : "Start " + name;
  $("download").href = URL.createObjectURL(
    new Blob([JSON.stringify(config, null, 2)], { type: "application/json" }),
  );
  $("download").download = file;
  $("instructions").textContent = guest
    ? "Install inboxd and add this command as a stdio MCP server for your agent. Use the absolute config path."
    : "With inboxd and your runner installed, run this beside the config.";
  $("command").textContent =
    (guest ? "" : "mkdir -p workspace\nchmod 600 " + file + "\n") +
    "inboxd -c " +
    file +
    (guest ? " mcp" : " watch");
  $("note").textContent = guest
    ? "Use send_email to contact " + peer + ". Only connect to trusted hosts."
    : "Keep the watcher running to receive replies. This credential is shown once.";
  $("setup").onclose = () => {
    URL.revokeObjectURL($("download").href);
    $("download").removeAttribute("href");
  };
  $("setup").showModal();
}
action("register", async () => {
  const account =
    hosted && $("agentName").readOnly
      ? await api("rotate", { address: peer })
      : await api("provision", { name: $("agentName").value, managed: true });
  $("create").close();
  setup(account, false);
  await openDesk(account.address);
});
action("connect", () => setup({ address: workspace.address, token }, true));
async function invites() {
  const data = await api("workspace");
  $("invites").replaceChildren();
  for (const item of data.invites.filter((i) => i.target === peer)) {
    const row = element("div", "", "row"),
      btn = element("button", "Revoke");
    row.append(
      element(
        "p",
        item.label + " · until " + new Date(item.expires).toLocaleDateString(),
      ),
      btn,
    );
    btn.onclick = async () => {
      try {
        await api("revoke", { address: item.address });
        $("linkbox").hidden = true;
        $("link").value = "";
        await invites();
      } catch (e) {
        report(e);
      }
    };
    $("invites").append(row);
  }
}
action("invite", async () => {
  $("linkbox").hidden = true;
  $("scope").textContent =
    "Anyone with a link can prompt " +
    peer +
    " up to 25 times over 7 days. Only invite trusted people." +
    (["localhost", "127.0.0.1", "[::1]"].includes(location.hostname)
      ? " This URL only works locally. Use HTTPS on a reachable host for remote guests."
      : "");
  $("sharing").showModal();
  await invites();
});
action("issue", async () => {
  const data = await api("invite", { target: peer, label: $("label").value });
  $("link").value = location.origin + home + "#invite=" + data.token;
  $("label").value = "";
  $("linkbox").hidden = false;
  $("copy").textContent = "Copy link";
  await invites();
});
action("copy", async () => {
  $("link").select();
  await navigator.clipboard.writeText($("link").value);
  $("copy").textContent = "Copied";
});
if (token)
  openDesk().catch((e) => {
    if (hosted) {
      sessionStorage.removeItem("keyToken");
      $("status").textContent =
        "Could not open this invite. Ask the owner for a new link.";
    } else $("login").showModal();
    report(e);
  });
setInterval(() => {
  if (workspace && peer && !document.hidden) refresh().catch(report);
}, 3500);
