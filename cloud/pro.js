for (const [button, op] of [
  ["checkout", "checkout"],
  ["portal", "portal"],
  ["manage", "portal"],
]) {
  action(button, async () => location.assign((await api(op)).url));
}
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
