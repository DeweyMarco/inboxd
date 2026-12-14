for (const [button, op] of [
  ["portal", "portal"],
  ["manage", "portal"],
]) {
  action(button, async () => location.assign((await api(op)).url));
}
for (const [button, plan] of [
  ["checkout", "pro"],
  ["teamsCheckout", "teams"],
])
  action(button, async () =>
    location.assign((await api("checkout", { plan })).url),
  );

action("sync", async () => {
  await api("sync");
  location.replace(home);
});
async function startPro() {
  if (token) return;
  const status = $("status");
  if (new URLSearchParams(location.search).has("complete")) {
    history.replaceState(null, "", home);
    $("sync").hidden = false;
    await api("sync");
  }
  const user = await api("account");
  $("logout").hidden = !user.login;
  $("teamsOffer").hidden = !user.teamsAvailable;
  if (user.login && (user.teamsAvailable || user.teams.length)) {
    $("switcher").hidden = false;
    action("memberCode", async () => {
      await navigator.clipboard.writeText(user.memberCode);
      $("copied").textContent = "Copied. Share with your team owner.";
    });
    const picker = $("workspaceChoice");
    picker.add(new Option("Personal · " + user.login, ""));
    for (const team of user.teams)
      picker.add(new Option("Team · " + team.login, team.id));
    picker.value = selectedTeam || "";
    picker.onchange = () =>
      location.assign(home + (picker.value ? "?team=" + picker.value : ""));
    if (selectedTeam && picker.value === selectedTeam) return openDesk();
  }
  if (selectedTeam) return location.replace(home);
  if (user.active) return openDesk();
  if (!user.login && user.configured) {
    $("github").hidden = false;
    status.textContent =
      user.mode === "live"
        ? "Sign in to set up your workspace."
        : "Private preview · Sign in for approved accounts.";
    return;
  }
  if (user.mode === "off") {
    status.textContent = "Pro is in preview. Paid signup isn’t open yet.";
    return;
  }
  const test = user.mode === "test";
  const available = ["new", "inactive"].includes(user.status);
  status.textContent =
    (test ? "Stripe test mode · " : "") +
    "Signed in as " +
    user.login +
    (available
      ? " · Monthly subscription, cancel anytime."
      : " · Subscription " +
        user.status +
        ". Check billing or refresh your status.");
  $("checkout").hidden = !available;
  $("teamsCheckout").hidden = !available || !user.teamsAvailable;
  if (test) $("teamsCheckout").textContent = "Try Teams test checkout";
  if (test) $("checkout").textContent = "Try test checkout";
  $("portal").hidden = $("sync").hidden = !user.customer;
}
startPro().catch((e) => {
  $("status").textContent = "Unable to load your workspace. Please retry.";
  report(e);
});

action("rotate", () => {
  if (!peer || !workspace.owner) return;
  $("agentName").value = peer.split("@")[0];
  $("agentName").readOnly = true;
  $("create").querySelector("h2").textContent = "Replace agent key";
  $("register").querySelector("button").textContent =
    "Invalidate old key and download new config";
  $("create").showModal();
});
$("create").addEventListener("close", () => {
  $("agentName").readOnly = false;
  $("agentName").value = "";
  $("create").querySelector("h2").textContent = "Add agent";
  $("register").querySelector("button").textContent = "Create address →";
});

function roster(rows) {
  $("roster").replaceChildren();
  $("seatCount").textContent =
    rows.length + 1 + " of 5 seats used, including you";
  $("addMember").hidden = rows.length >= 4;
  for (const person of rows) {
    const row = element("div", "", "row");
    const remove = element("button", "Remove");
    remove.onclick = async () => {
      try {
        roster(await api("removeMember", { member: person.id }));
      } catch (error) {
        report(error);
      }
    };
    row.append(element("span", "@" + person.login), remove);
    $("roster").append(row);
  }
}
action("members", async () => {
  roster(await api("members"));
  $("memberDialog").showModal();
});
action("addMember", async () => {
  roster(await api("addMember", { member: $("newMember").value.trim() }));
  $("newMember").value = "";
});
