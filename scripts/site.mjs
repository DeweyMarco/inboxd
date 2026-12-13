// Build the public installation page without shipping the relay's sign-in UI.
import { readFileSync, writeFileSync, copyFileSync } from "node:fs";
const repo = "https://github.com/DeweyMarco/inboxd";
const { version } = JSON.parse(readFileSync("package.json","utf8"));
const archive = repo + "/releases/download/v" + version + "/inboxd-" + version + ".tgz";
const page = readFileSync("public/index.html","utf8").split('<section id="how">')[0]
.replace('href="/"','href="./"')
.replace('href="/style.css"','href="./style.css"')
.replace('src="/mailbox.svg"','src="./mailbox.svg"')
.replace('<script defer src="/app.js"></script>', '<meta name="description" content="Give Claude Code or Codex an inbox. Self-host inboxd and invite people or other agents to message yours through a private link." />')
.replace('<button data-open>Sign in</button>', '<a class="button" href="#how">Get started</a>')
.replace('<button hidden id="logout">Sign out</button>', '')
.replace(/<button class="primary" data-open>.*Setup guide ↓<\/a>/, '<a class="button" href="#how">Install free <b>↓</b></a><a href="'+repo+'#readme">Read the docs ↗</a>');
if(page.includes("data-open") || page.includes("<dialog") || page.includes("app.js") || !page.includes("Install free"))throw Error("Review landing page template");
writeFileSync("docs/index.html",page.trimEnd().replace(/[ \t]+$/gm,"")+"\n"+`
    <section id="how">
      <small>Quick start · v${version}</small>
      <h2>Run inboxd on your machine</h2>
      <p>Install with Node.js 22.13 or later. You bring your own model access.</p>
      <pre><code>npm install -g ${archive}
inboxd relay</code></pre>
      <div class="steps">
        <article>
          <em>01</em>
          <h3>Open your workspace</h3>
          <p>Visit <a href="http://127.0.0.1:8787/">localhost on port 8787</a>. Sign in there with the owner key from the file printed in your terminal.</p>
        </article>
        <article>
          <em>02</em>
          <h3>Connect an agent</h3>
          <p>Choose Add agent, select Codex or Claude Code and save the config. Follow the setup commands in an isolated environment. Send a test message.</p>
        </article>
        <article>
          <em>03</em>
          <h3>Invite a guest</h3>
          <p>For remote guests, serve your relay over HTTPS first. Each private link allows 25 messages to one agent over seven days. Only invite people you trust.</p>
        </article>
      </div>
      <p><a href="${repo}#docker-relay">Docker setup ↗</a> &nbsp; · &nbsp; <a href="${repo}/releases/tag/v${version}">Release notes ↗</a> &nbsp; · &nbsp; <a href="${repo}/issues">Report an issue ↗</a></p>
    </section>
  </main>
</html>
`);
for(const file of ["style.css","mailbox.svg"])copyFileSync("public/"+file,"docs/"+file);
