import { build } from "esbuild";
import { readFileSync, writeFileSync, cpSync, rmSync } from "node:fs";
const read = (p) => readFileSync(p, "utf8");
rmSync("site", { recursive: true, force: true });
cpSync("../docs", "site", { recursive: true });
writeFileSync(
  "site/index.html",
  read("../docs/index.html")
    .replace('<nav id="nav">', '<nav id="nav"><a href="/pro">Hosted Pro</a>')
    .replace(
      /<a href="https:\/\/github.com\/DeweyMarco\/inboxd#readme">Read the docs ↗<\/a>/,
      '<a href="/pro">Explore Pro →</a>',
    ),
);
const page = read("../public/index.html")
  .replace(/<title>.*<\/title>/, "<title>inboxd Pro · Hosted workspace</title>")
  .replace("</script>", '</script><script defer src="/pro.js"></script>')
  .replace(
    /<nav .*?<\/nav>/s,
    '<nav id="nav"><a href="/#how">Self-host free</a></nav>',
  )
  .replace(/<main id="home">.*?<\/main>/s, read("plan.html"))
  .replace(/<dialog id="login">.*?<\/dialog>/s, "")
  .replace(
    '<p id="limit"></p>',
    '<p id="limit"></p><button hidden id="members">Manage team</button><button hidden id="manage">Manage billing</button><button hidden id="rotate">Replace agent key</button>',
  );
if (
  page.includes("data-open") ||
  !page.includes('id="plan"') ||
  !page.includes('id="manage"')
)
  throw Error("Review workspace template");
writeFileSync(
  "site/pro.html",
  page.replace(/(\/(?:app\.js|pro\.js|style\.css))"/g, '$1?v=2"'),
);
cpSync("../public/app.js", "site/app.js");
cpSync("pro.js", "site/pro.js");
writeFileSync(
  "site/style.css",
  read("../public/style.css") +
    `
#switcher { width:min(1160px,89%); margin:18px auto 0; display:flex; align-items:center; gap:16px; flex-wrap:wrap }
#switcher select { width:auto; max-width:100%; margin:0 }
#roster .row { margin:10px 0; overflow-wrap:anywhere }
#memberDialog p { margin:16px 0 }
#plan { gap: 5vw }
#plan h1 { font-size: clamp(44px,5.2vw,74px) }
#plan article { background:white; border:1px solid #dbdcd3; padding:clamp(18px,3vw,44px); border-radius:20px }
#plan article p { font-size:17px; margin:20px 0 }
#plan .actions { flex-wrap:wrap; margin-top:24px }
#title { overflow-wrap:anywhere; min-width:0 }
`,
);
writeFileSync(
  "site/_headers",
  `/*
  Content-Security-Policy: default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'
  Referrer-Policy: no-referrer
  X-Content-Type-Options: nosniff
`,
);
writeFileSync(
  "site/_routes.json",
  JSON.stringify({ version: 1, include: ["/auth/*", "/v1/*"], exclude: [] }),
);
await build({
  entryPoints: ["worker.mjs"],
  bundle: true,
  platform: "browser",
  conditions: ["worker"],
  format: "esm",
  outfile: "site/_worker.js",
  minify: true,
});
