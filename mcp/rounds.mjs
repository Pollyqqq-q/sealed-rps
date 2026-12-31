// 一局一个文件。规矩只有一条：两边都出完之前，view() 里不会有任何一只手。
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const MOVES = { rock: "石头", scissors: "剪刀", paper: "布" };
const BEATS = { rock: "scissors", scissors: "paper", paper: "rock" };
const KEEP_DAYS = 90;

export class RpsError extends Error {}

// 小机先出时交的是一个数，除以 3 的余数才是手势。工具参数被人瞥见也不会马上看懂。
export const moveFromNumber = n => ["rock", "scissors", "paper"][n % 3];

const winner = (human, ai) => human === ai ? "draw" : BEATS[human] === ai ? "human" : "ai";

export class Rounds {
  constructor(dir = process.env.SEALED_RPS_DIR || join(homedir(), ".sealed-rps")) {
    this.dir = dir;
    mkdirSync(dir, { recursive: true });
  }

  #path(id) {
    if (!/^[a-z0-9]{6}$/.test(id ?? "")) throw new RpsError("没有这一局。");
    return join(this.dir, `${id}.json`);
  }

  #read(id) {
    const path = this.#path(id);
    try {
      return JSON.parse(readFileSync(path, "utf8"));
    } catch {
      throw new RpsError("这一局找不到了，重新开一局吧。");
    }
  }

  #write(round) {
    const path = this.#path(round.id);
    const half = `${path}.${process.pid}.tmp`;
    writeFileSync(half, JSON.stringify(round));
    renameSync(half, path);
    return round;
  }

  #tidy() {
    const before = Date.now() - KEEP_DAYS * 864e5;
    for (const name of readdirSync(this.dir)) {
      if (!/^[a-z0-9]{6}\.json$/.test(name)) continue;
      const path = join(this.dir, name);
      if (statSync(path).mtimeMs < before) unlinkSync(path);
    }
  }

  open({ name = "", stake = "", aiMove = null } = {}) {
    this.#tidy();
    const id = Array.from(randomBytes(6), b => "abcdefghjkmnpqrstuvwxyz23456789"[b % 31]).join("");
    return view(this.#write({ id, name: name.trim(), stake: stake.trim(), first: aiMove && "ai", ai: aiMove, human: null }));
  }

  look(id) {
    return view(this.#read(id));
  }

  // 出过就不能改，再点一次也还是原来那只手。
  human(id, move) {
    if (!Object.hasOwn(MOVES, move)) throw new RpsError("只能出石头、剪刀或布。");
    const round = this.#read(id);
    if (!round.human) this.#write(Object.assign(round, { human: move, first: round.first ?? "human" }));
    return view(round);
  }

  ai(id, move) {
    const round = this.#read(id);
    if (round.ai) throw new RpsError(round.human ? "这一局已经开过了。" : "你已经扣好一拳了，不能改。等对方出。");
    if (!round.human) throw new RpsError("对方还没出拳。等对方出好再出；你想先出，就用 rps_open 带上 number 重开一局。");
    return view(this.#write(Object.assign(round, { ai: move })));
  }
}

// 会离开这个文件的只有这份。state：empty 没人出 / human_sealed / ai_sealed / open
export function view({ id, name, stake, first, ai, human }) {
  const base = { round_id: id, ai_name: name || "小机", stake };
  if (ai && human) return { ...base, state: "open", first, ai, human, winner: winner(human, ai) };
  return { ...base, state: ai ? "ai_sealed" : human ? "human_sealed" : "empty" };
}
