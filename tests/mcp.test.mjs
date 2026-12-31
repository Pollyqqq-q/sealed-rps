// 起真的服务，用官方客户端走一遍协议。先 npm install && npm run bundle。
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const dir = mkdtempSync(join(tmpdir(), "rps-"));
const UI = { extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } } };
const open = [];
let rps;

async function start(capabilities = UI) {
  const client = new Client({ name: "test", version: "1" }, { capabilities });
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: ["mcp/dist/server.js"], env: { ...process.env, SEALED_RPS_DIR: dir },
  }));
  open.push(client);
  client.play = async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: name === "rps_open" ? { name: "阿蓝", ...args } : args });
    return { ...r.structuredContent, text: r.content[0].text, error: !!r.isError, raw: JSON.stringify(r) };
  };
  return client;
}

before(async () => { rps = await start(); });
after(async () => { await Promise.all(open.map(c => c.close())); rmSync(dir, { recursive: true, force: true }); });

const NO_HAND = /rock|scissors|paper|石头|剪刀|"ai":|"human":|winner/;

test("人先出：小机出拳之前，三种手势看起来一模一样", async () => {
  const seen = new Set();
  for (const move of ["rock", "scissors", "paper"]) {
    const { round_id } = await rps.play("rps_open", { stake: "输的人洗碗" });
    const thrown = await rps.play("rps_table_throw", { round_id, move });
    const peek = await rps.play("rps_check", { round_id });
    const cheat = await rps.play("rps_check", { round_id, human_move: "rock" });
    for (const r of [thrown, peek, cheat]) {
      if (!r.error) assert.doesNotMatch(r.raw, NO_HAND);
      seen.add(r.raw.replaceAll(round_id, "ID"));
    }
  }
  assert.equal(seen.size, 2);   // 出好了、不公平，两种话，都跟手势无关
});

test("人先出，小机出拳当场就开", async () => {
  const { round_id } = await rps.play("rps_open");
  await rps.play("rps_table_throw", { round_id, move: "paper" });
  const r = await rps.play("rps_throw", { round_id, move: "rock" });
  assert.deepEqual([r.state, r.first, r.ai, r.human, r.winner], ["open", "human", "rock", "paper", "human"]);
  assert.match(r.text, /你出石头，对方出布，对方赢了/);
});

test("小机先出：拳桌收到的东西里没有它的手，人出完才有", async () => {
  const opened = await rps.play("rps_open", { stake: "输的人唱歌", number: 100 });   // 余 1，剪刀
  const { round_id } = opened;
  assert.equal(opened.state, "ai_sealed");
  const look = await rps.play("rps_table_look", { round_id });
  assert.doesNotMatch(opened.raw, NO_HAND);
  assert.doesNotMatch(look.raw, NO_HAND);
  const r = await rps.play("rps_table_throw", { round_id, move: "rock" });
  assert.deepEqual([r.state, r.first, r.ai, r.winner], ["open", "ai", "scissors", "human"]);
  assert.match(r.text, /赌注是「输的人唱歌」/);
});

test("出过就不能改", async () => {
  const { round_id } = await rps.play("rps_open", { number: 300 });   // 石头
  assert.equal((await rps.play("rps_throw", { round_id, move: "paper" })).error, true);
  await rps.play("rps_table_throw", { round_id, move: "scissors" });
  const again = await rps.play("rps_table_throw", { round_id, move: "paper" });
  assert.deepEqual([again.ai, again.human, again.winner], ["rock", "scissors", "ai"]);
});

test("对方没出之前，小机不能用 rps_throw 抢着出", async () => {
  const { round_id } = await rps.play("rps_open");
  assert.match((await rps.play("rps_throw", { round_id, move: "rock" })).text, /还没出拳/);
});

test("没有拳桌的软件：小机先扣，人打字出拳", async () => {
  const plain = await start({});
  assert.match((await plain.play("rps_open")).text, /换你先扣/);
  const { round_id, text } = await plain.play("rps_open", { number: 101 });   // 布
  assert.match(text, /打字/);
  const r = await plain.play("rps_check", { round_id, human_move: "scissors" });
  assert.deepEqual([r.ai, r.winner], ["paper", "human"]);
});

test("重启以后还接得上", async () => {
  const { round_id } = await rps.play("rps_open");
  await rps.play("rps_table_throw", { round_id, move: "rock" });
  const later = await start();
  assert.equal((await later.play("rps_throw", { round_id, move: "rock" })).winner, "draw");
});

test("小机自己写名字，每一局都能换", async () => {
  const { round_id, ai_name } = await rps.play("rps_open", { name: " 小蓝 " });
  assert.equal(ai_name, "小蓝");
  assert.equal((await rps.play("rps_table_throw", { round_id, move: "rock" })).ai_name, "小蓝");
  assert.equal((await rps.play("rps_throw", { round_id, move: "rock" })).ai_name, "小蓝");
  assert.equal((await rps.play("rps_open", { name: "" })).ai_name, "小机");
});

test("乱来的编号和手势", async () => {
  for (const round_id of ["../../etc", "zzzzzz", ""]) assert.equal((await rps.play("rps_check", { round_id })).error, true);
  const { round_id } = await rps.play("rps_open");
  assert.equal((await rps.play("rps_table_throw", { round_id, move: "constructor" })).error, true);
});

test("拳桌是独立的一页，专用工具不给模型看", async () => {
  const { tools } = await rps.listTools();
  const forModel = tools.filter(t => (t._meta?.ui?.visibility ?? ["model"]).includes("model")).map(t => t.name);
  assert.deepEqual(forModel, ["rps_open", "rps_throw", "rps_check"]);
  const uri = tools.find(t => t.name === "rps_open")._meta.ui.resourceUri;
  const { contents: [page] } = await rps.readResource({ uri });
  assert.equal(page.mimeType, "text/html;profile=mcp-app");
  assert.doesNotMatch(page.text, /<(script|link|img)[^>]+(src|href)=["']?http/);
});
