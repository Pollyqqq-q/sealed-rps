#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { RESOURCE_MIME_TYPE, getUiCapability, registerAppResource, registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import { MOVES, Rounds, RpsError, moveFromNumber } from "./rounds.mjs";
import tableHtml from "./table.html";

const TABLE = "ui://sealed-rps/table.html";
const rounds = new Rounds();

const server = new McpServer({ name: "sealed-rps", version: "1.0.0" }, {
  instructions: "和对方猜拳用这里的工具，不要在文字里喊石头剪刀布：你们的消息一前一后，后出的人看得见先出的。先出的那一拳会扣在布下面，两边都出完才打开。",
});

const hands = r => `你出${MOVES[r.ai]}，对方出${MOVES[r.human]}，${{ draw: "平手", ai: "你赢了", human: "对方赢了" }[r.winner]}。`;
const bet = r => r.stake ? `赌注是「${r.stake}」。` : "";

// 给小机读的话。没开的局只说谁出了，不说出了什么。
function tell(r) {
  if (r.state === "open") return `开了：${hands(r)}${bet(r)}`;
  const seesTable = getUiCapability(server.server.getClientCapabilities())?.mimeTypes?.includes(RESOURCE_MIME_TYPE);
  return `这一局的编号是 ${r.round_id}，只给工具用，别念给对方。${bet(r)}` + {
    empty: seesTable
      ? "拳桌摆好了，请对方在桌上先出。对方出好会说一声，你再用 rps_throw 出。别问对方出的是什么，问了就不公平了。"
      : "这个软件大概显示不了拳桌，对方没法先扣。现在就用 rps_open 带上 number 重开一局，换你先扣。",
    ai_sealed: "你的拳扣好了，请对方出。别说出或暗示你出了什么，可以放狠话。" + (seesTable ? ""
      : "这个软件大概显示不了拳桌，请对方直接打字说石头、剪刀或布，你再用 rps_check 带上 human_move。"),
    human_sealed: "对方已经出好了，扣着，你看不到是什么。现在用 rps_throw 出你的。",
  }[r.state];
}

// 错误也走正常返回，让小机和拳桌都读得到原因。
const answer = act => args => {
  try {
    const r = act(args);
    return { content: [{ type: "text", text: tell(r) }], structuredContent: r };
  } catch (error) {
    if (!(error instanceof RpsError)) throw error;
    return { content: [{ type: "text", text: error.message }], isError: true };
  }
};

const round_id = z.string().describe("rps_open 给的编号");
const move = z.enum(["rock", "scissors", "paper"]);
const quiet = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

registerAppTool(server, "rps_open", {
  title: "开一局猜拳",
  description: "开一局猜拳，在聊天里摆出拳桌。对方想猜拳、想用猜拳打赌或做决定时用。每一局都要重新开。\n"
    + "默认让对方先出：不带 number。你想先出，或者对方叫你先出：心里选好，把手势藏进一个数字，用 number 交上来，它会被布盖住。",
  inputSchema: {
    name: z.string().max(20).describe("你的名字，写在拳桌上。对方平时怎么叫你就写什么，对方要你换就换"),
    stake: z.string().max(60).optional().describe("赌注，比如「输的人洗碗」。说好了才写，没有就不带"),
    number: z.number().int().min(100).max(999).optional().describe(
      "只在你先出时带。随便挑一个三位数，除以 3 余 0 是石头，余 1 是剪刀，余 2 是布。每次换不同的数，别在回复里提到它"),
  },
  annotations: { title: "开一局猜拳", ...quiet },
  _meta: { ui: { resourceUri: TABLE } },
}, answer(({ name, stake, number }) => rounds.open({ name, stake, aiMove: number === undefined ? null : moveFromNumber(number) })));

registerAppTool(server, "rps_throw", {
  title: "出拳",
  description: "对方先出好以后，你用它出拳，当场就开。你看不到对方出了什么，凭感觉出。先出拳，再按结果说话，输了要认。",
  inputSchema: { round_id, move: move.describe("rock 石头，scissors 剪刀，paper 布") },
  annotations: { title: "出拳", ...quiet },
  _meta: { ui: { resourceUri: TABLE } },
}, answer(({ round_id, move }) => rounds.ai(round_id, move)));

server.registerTool("rps_check", {
  title: "看这一局",
  description: "核对一局开了没有、谁赢了。对方看不到拳桌、改成打字出拳时，把对方说的手势放进 human_move；只在你已经先扣好拳时才行。",
  inputSchema: { round_id, human_move: move.optional().describe("对方亲口打出来的手势，不能替对方猜") },
  annotations: { title: "看这一局", ...quiet },
}, answer(({ round_id, human_move }) => {
  const now = rounds.look(round_id);
  if (!human_move || now.state === "open") return now;
  if (now.state !== "ai_sealed") throw new RpsError("你还没扣拳就知道对方出了什么，这样不公平。用 rps_open 带上 number 重开一局，再请对方出。");
  return rounds.human(round_id, human_move);
}));

// 下面两个只给拳桌界面用，模型的工具列表里没有。
registerAppTool(server, "rps_table_throw", {
  description: "拳桌界面专用。",
  inputSchema: { round_id, move },
  _meta: { ui: { resourceUri: TABLE, visibility: ["app"] } },
}, answer(({ round_id, move }) => rounds.human(round_id, move)));

registerAppTool(server, "rps_table_look", {
  description: "拳桌界面专用。",
  inputSchema: { round_id },
  annotations: { readOnlyHint: true },
  _meta: { ui: { resourceUri: TABLE, visibility: ["app"] } },
}, answer(({ round_id }) => rounds.look(round_id)));

registerAppResource(server, "拳桌", TABLE, { description: "盖着布的猜拳桌" }, async () => ({
  contents: [{ uri: TABLE, mimeType: RESOURCE_MIME_TYPE, text: tableHtml, _meta: { ui: { prefersBorder: false } } }],
}));

await server.connect(new StdioServerTransport());
