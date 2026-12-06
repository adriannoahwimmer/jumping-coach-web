// Copy the files the site needs into dist/ (what is uploaded to Cloudflare Pages).
//   node tools/build.mjs && npx wrangler pages deploy dist --project-name jumping-coach --branch main
import { cpSync, mkdirSync, rmSync } from "node:fs";

const PUBLIC = ["index.html", "favicon.svg", "_headers", "css", "js", "models", "vendor"];
rmSync("dist", { recursive: true, force: true });
mkdirSync("dist");
for (const path of PUBLIC) cpSync(path, `dist/${path}`, { recursive: true });
console.log("dist/ ready:", PUBLIC.join(", "));
