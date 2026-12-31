// 扣拳的网页部分。不依赖任何框架，三件事：
//   pickHand      点一只手，往输入框里放一行 [猜拳·剪刀]，前后照样可以打字
//   splitHand     发送前把这一拳从文字里拆出来，文字里只剩 [猜拳]
//   coveredHand   小机先出时那张盖住的贴纸，人出拳后长出"揭晓"

export const MOVES = { rock: "石头", scissors: "剪刀", paper: "布" };
export const HAND_LINE = "[猜拳]";
const RESULT = { human: "你赢了", ai: "小机赢了", draw: "平局" };
const NAMED = /^\s*\[猜拳·(石头|剪刀|布)\]\s*$/;
const HANDS = new URL("./hands/", import.meta.url);
const OPENED_KEY = "sealed-rps-opened";

/** who 是 "human" 或 "ai"；move 是三种手势，或 "covered"。 */
export function handImage(who, move) {
  const img = document.createElement("img");
  img.className = "rps-hand";
  img.src = new URL(`${who}-${move}.webp`, HANDS).href;
  img.alt = move === "covered" ? "盖着的一拳" : MOVES[move];
  return img;
}

/** 一条消息只有一拳：再点另一只手就是换。返回新的草稿和光标位置。 */
export function placeHand(draft, caret, move) {
  const others = lines => lines.filter(line => !NAMED.test(line));
  const lines = draft.split("\n");
  const row = draft.slice(0, caret).split("\n").length - 1;
  const column = caret - (draft.lastIndexOf("\n", caret - 1) + 1);
  const head = lines.slice(0, row);
  const tail = lines.slice(row + 1);
  if (!NAMED.test(lines[row])) {
    if (column) head.push(lines[row].slice(0, column));
    tail.unshift(lines[row].slice(column));
  }
  const top = [...others(head), `[猜拳·${MOVES[move]}]`, ""].join("\n");
  return { draft: top + others(tail).join("\n"), caret: top.length };
}

export function pickHand(input, move) {
  const next = placeHand(input.value, input.selectionStart ?? input.value.length, move);
  input.value = next.draft;
  input.setSelectionRange(next.caret, next.caret);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

/** 草稿 → { text, move }。text 里不再有出了什么，move 单独发给服务器。 */
export function splitHand(draft) {
  const lines = draft.replace(/\r\n?/g, "\n").trim().split("\n");
  const at = lines.flatMap((line, i) => (NAMED.test(line) ? [i] : []));
  if (at.length > 1) throw new Error("一条消息只能出一拳");
  if (!at.length) return { text: lines.join("\n"), move: null };
  const name = lines[at[0]].match(NAMED)[1];
  lines[at[0]] = HAND_LINE;
  return { text: lines.join("\n"), move: Object.keys(MOVES).find(key => MOVES[key] === name) };
}

// ── 小机先出：盖住的贴纸 ──────────────────────────────

const waiting = new Map(); // 局号 → 还没能揭晓的贴纸

function opened() {
  try { return JSON.parse(localStorage.getItem(OPENED_KEY)) || {}; } catch { return {}; }
}

function open(card, round) {
  card.replaceChildren(handImage("ai", round.ai));
  const result = document.createElement("span");
  result.className = "rps-result";
  result.textContent = RESULT[round.winner];
  card.append(result);
  card.classList.add("rps-open");
}

export function coveredHand(roundId) {
  const card = document.createElement("div");
  card.className = "rps-covered";
  const before = opened()[roundId];
  if (before) {
    open(card, before);
  } else {
    card.append(handImage("ai", "covered"));
    waiting.set(roundId, card);
  }
  return card;
}

/** 人发出一拳之后、页面重新打开时各调一次。fetchRound(id) 返回 status() 的结果。 */
export async function checkCovered(fetchRound) {
  for (const [roundId, card] of [...waiting]) {
    const round = await fetchRound(roundId).catch(() => null);
    if (!round || round.state === "waiting" || !waiting.has(roundId)) continue;
    waiting.delete(roundId);
    if (round.state === "expired") {
      const note = document.createElement("span");
      note.className = "rps-result";
      note.textContent = "放太久，这拳不算了";
      card.append(note);
      continue;
    }
    const button = document.createElement("button");
    button.type = "button";
    button.className = "rps-reveal";
    button.textContent = "揭晓";
    button.addEventListener("click", () => {
      try {
        localStorage.setItem(OPENED_KEY, JSON.stringify({ ...opened(), [roundId]: round }));
      } catch { /* 存不下就下次再点一次 */ }
      open(card, round);
    });
    card.append(button);
  }
}
