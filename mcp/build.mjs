// npm run bundle：拳桌打成一个网页，塞进单文件的服务，再包成能双击安装的 sealed-rps.mcpb。
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { build } from "esbuild";

process.chdir(new URL("..", import.meta.url).pathname);
const shared = { bundle: true, metafile: true, minify: true, write: false, logLevel: "warning", legalComments: "none" };

const table = await build({ ...shared, entryPoints: ["mcp/table.js"], format: "esm", target: "es2022", loader: { ".webp": "binary" } });
const script = table.outputFiles[0].text.replaceAll("</script", "<\\/script");
const html = readFileSync("mcp/table.html", "utf8").replace("/*table.js*/", () => script);

const server = await build({
  ...shared, write: true, entryPoints: ["mcp/server.mjs"], outfile: "mcp/dist/server.js",
  platform: "node", format: "esm", target: "node18",
  banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
  plugins: [{ name: "table", setup: b => b.onLoad({ filter: /table\.html$/ }, () => ({ contents: html, loader: "text" })) }],
});

// 打进来的别人的代码，许可证要一起带上。
const packages = new Set([table, server].flatMap(r => Object.keys(r.metafile.inputs)
  .map(path => path.match(/^.*node_modules\/(@[^/]+\/)?[^/]+/)?.[0]).filter(Boolean)));
writeFileSync("mcp/dist/THIRD_PARTY.txt", [...packages].sort().map(dir => {
  const { name, version, license } = JSON.parse(readFileSync(`${dir}/package.json`, "utf8"));
  const file = readdirSync(dir).find(f => /^licen[cs]e/i.test(f));
  return `${name} ${version} (${license})\n\n${file ? readFileSync(`${dir}/${file}`, "utf8").trim() : ""}`;
}).join(`\n\n${"-".repeat(60)}\n\n`) + "\n");

const pack = "mcp/dist/pack";
rmSync(pack, { recursive: true, force: true });
mkdirSync(`${pack}/server`, { recursive: true });
cpSync("mcp/manifest.json", `${pack}/manifest.json`);
cpSync("mcp/icon.png", `${pack}/icon.png`);
cpSync("LICENSE", `${pack}/LICENSE`);
cpSync("mcp/dist/THIRD_PARTY.txt", `${pack}/THIRD_PARTY.txt`);
cpSync("mcp/dist/server.js", `${pack}/server/index.js`);
cpSync("package.json", `${pack}/package.json`);
execFileSync("node_modules/.bin/mcpb", ["pack", pack, "mcp/dist/sealed-rps.mcpb"], { stdio: "inherit" });
rmSync(pack, { recursive: true });
