import { App, applyDocumentTheme, applyHostStyleVariables } from "@modelcontextprotocol/ext-apps";
import aiRock from "../web/hands/ai-rock.webp";
import aiScissors from "../web/hands/ai-scissors.webp";
import aiPaper from "../web/hands/ai-paper.webp";
import aiCovered from "../web/hands/ai-covered.webp";
import humanRock from "../web/hands/human-rock.webp";
import humanScissors from "../web/hands/human-scissors.webp";
import humanPaper from "../web/hands/human-paper.webp";
import humanCovered from "../web/hands/human-covered.webp";

const NAMES = { rock: "石头", scissors: "剪刀", paper: "布", covered: "盖着布的手" };
const ART = {
  ai: { rock: aiRock, scissors: aiScissors, paper: aiPaper, covered: aiCovered },
  human: { rock: humanRock, scissors: humanScissors, paper: humanPaper, covered: humanCovered },
};
const $ = selector => document.querySelector(selector);
const [table, stake, say, choose, picks, words, throwButton, after, oops] =
  ["main", ".stake", ".say", ".choose", ".picks", "input", ".row .main", ".after", ".oops"].map($);

const app = new App({ name: "sealed-rps", version: "1.0.0" });
let round;          // 服务那边给的这一局，两边都出完才有手势
let mine = null;    // 自己刚选的手，只留在这张桌子上
let hiding = false; // 已经开了，但还没点揭晓
let poll;

// 有的软件不让拳桌放图片，内嵌的也不行，所以自己画在画布上。
async function unpack(hands) {
  for (const move in hands) hands[move] = await createImageBitmap(new Blob([hands[move]], { type: "image/webp" }));
}

function hand(side, move) {
  const canvas = document.createElement("canvas");
  const art = ART[side][move];
  [canvas.width, canvas.height] = [art.width, art.height];
  canvas.getContext("2d").drawImage(art, 0, 0);
  return canvas;
}

function put(side, move, motion) {
  const mat = document.getElementById(side);
  if (mat.dataset.move === (move ?? "")) return;
  mat.dataset.move = move ?? "";
  mat.className = `mat ${motion}`;
  const canvas = move && hand(side, move);
  canvas?.setAttribute("role", "img");
  canvas?.setAttribute("aria-label", NAMES[move]);
  mat.replaceChildren(...canvas ? [canvas] : []);
}

function draw() {
  const { state, ai_name: name } = round;
  const open = state === "open" && !hiding;
  const choosing = state === "empty" || state === "ai_sealed";
  table.hidden = false;
  stake.hidden = !round.stake;
  stake.textContent = `赌注：${round.stake}`;
  $("#ai-name").textContent = name;
  put("ai", open ? round.ai : state === "ai_sealed" || hiding ? "covered" : null, open ? "flip" : "drop");
  put("human", state === "open" ? round.human : mine ?? (state === "human_sealed" ? "covered" : null), "drop");
  say.classList.toggle("result", open);
  say.textContent = open ? { human: "你赢了", ai: `${name}赢了`, draw: "平手" }[round.winner]
    : hiding ? "两边都出好了"
    : { empty: `你先出，${name}看不到你出了什么`, ai_sealed: `${name}出好了，盖着呢。轮到你`,
        human_sealed: `扣好了。${name}没动静的话，跟它说一声「出好了」` }[state];
  choose.hidden = !choosing;
  throwButton.textContent = state === "empty" ? "扣下" : "出拳";
  throwButton.disabled = !mine;
  for (const button of picks.children) button.setAttribute("aria-pressed", button.dataset.move === mine);
  after.hidden = state !== "open";
  after.textContent = hiding ? "揭晓" : "再来一局";
  clearInterval(poll);
  if (state === "human_sealed") poll = setInterval(look, 3000);
}

function complain(text) {
  oops.textContent = text;
  oops.hidden = !text;
}

async function call(name, args = {}) {
  const result = await app.callServerTool({ name, arguments: { round_id: round.round_id, ...args } });
  if (result.isError) throw new Error(result.content?.[0]?.text);
  return result;
}

// 在聊天里替你说话。不同软件会直接发出、先问一句，或者放进输入框等你按发送。
const speak = line => app.sendMessage({ role: "user", content: [{ type: "text", text: line }] }).catch(() => {});
const withWords = line => [words.value.trim(), line].filter(Boolean).join("\n");

async function look() {
  if (document.hidden) return;
  try {
    const { structuredContent } = await call("rps_table_look");
    if (structuredContent.state !== round.state) {
      round = structuredContent;
      draw();
    }
  } catch { /* 下一次再看 */ }
}

function layOut(move) {
  const button = Object.assign(document.createElement("button"), { type: "button" });
  button.dataset.move = move;
  button.append(hand("human", move), NAMES[move]);
  button.onclick = () => { mine = move; draw(); };
  picks.append(button);
}

// 不用表单：有的软件不许拳桌提交表单。
words.onkeydown = event => { if (event.key === "Enter" && !event.isComposing) throwButton.click(); };

throwButton.onclick = async () => {
  throwButton.disabled = true;
  complain("");
  try {
    const { structuredContent, content } = await call("rps_table_throw", { move: mine });
    round = structuredContent;
    hiding = round.state === "open";
    draw();
    if (hiding) app.updateModelContext({ content }).catch(() => {});
    else speak(withWords("[猜拳] 我出好了，扣着呢，轮到你。"));
  } catch (error) {
    throwButton.disabled = false;
    complain(/局/.test(error?.message) ? error.message : `没出成，再点一次。还不行就直接打字跟${round.ai_name}说。`);
  }
};

after.onclick = () => {
  if (!hiding) return speak("再来一局！");
  hiding = false;
  draw();
  const result = { human: "我赢了", ai: "你赢了", draw: "平手" }[round.winner];
  speak(withWords(`[猜拳] 揭晓：你出${NAMES[round.ai]}，我出${NAMES[round.human]}，${result}。`));
};

app.ontoolresult = result => {
  if (!result.structuredContent?.round_id) {
    table.hidden = false;
    $(".mats").hidden = true;
    say.textContent = "这一拳没出成，看看它怎么说。";
    return;
  }
  round = result.structuredContent;
  draw();
  if (round.state !== "open") look();   // 翻回旧聊天时，这一局可能已经往下走了
};

function dress({ theme, styles } = {}) {
  if (theme) applyDocumentTheme(theme);
  if (styles?.variables) applyHostStyleVariables(styles.variables);
}
app.onhostcontextchanged = dress;

await Promise.all([unpack(ART.ai), unpack(ART.human)]);
["rock", "scissors", "paper"].forEach(layOut);
await app.connect();
dress(app.getHostContext());
