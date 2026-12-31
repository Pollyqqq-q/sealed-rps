"""扣拳：在聊天里跟小机猜拳，先出的那一拳扣着，对方看不到。

两种顺序，同一个存档：

  人先出    拳封进存档，小机只读到"出了一拳"。小机用工具盲出，当场开拳。
  小机先出  拳留在存档里，回复上只有一张盖住的贴纸。人出拳以后才能点揭晓。

全部规矩只有一条：先出的那一拳，在对方出拳之前，不出现在任何会送到对方
手里的东西里。人的拳不进小机读的文字，小机的拳不进网页收到的数据。

只用标准库，Python 3.10+。一个存档文件就是一对玩家。
"""
import os
import re
import sqlite3
import time
import uuid
from contextlib import contextmanager

MOVES = {"rock": "石头", "scissors": "剪刀", "paper": "布"}
BEATS = {"rock": "scissors", "scissors": "paper", "paper": "rock"}

# 人的拳在消息里占这么一行。出的是什么走单独的字段，永远不写进文字。
HAND_LINE = "[猜拳]"

# 没人接的拳扣多久作废（秒）。人先出，等的是马上就来的回复；
# 小机先出，等的可能是人下班回来。
TTL = {"human": 10 * 60, "ai": 12 * 3600}

# 交给模型的工具定义。input_schema 是普通的 JSON Schema，
# 换别家接口时改成它要的字段名就行。
TOOL = {
    "name": "rock_paper_scissors",
    "description": (
        "猜拳出拳（rock 石头 / scissors 剪刀 / paper 布），出了不能改，一条回复只出一次。"
        "对方已经扣着一拳时：你盲出，立即开拳，你的手会作为贴纸出现在回复里，照实说输赢。"
        "对方还没出时：你先出，你的拳盖着作为贴纸发过去，对方出拳后自己揭晓；"
        "别在文字里说出或暗示你出了什么。"
    ),
    "input_schema": {
        "type": "object",
        "properties": {"move": {"type": "string", "enum": list(MOVES)}},
        "required": ["move"],
    },
}

_NAMED_HAND = re.compile(r"\[猜拳·(?:石头|剪刀|布)\]")
_MENTION = re.compile(r"猜拳|猜丁壳|石头剪刀布|剪刀石头布|包剪锤|剪刀包袱锤")


class RpsError(ValueError):
    """这一拳出不了。文字可以直接给人看。"""


def judge(human, ai):
    if human == ai:
        return "draw"
    return "human" if BEATS[human] == ai else "ai"


class Rps:
    """一对玩家的猜拳桌。human 是小机读到的、你的称呼。

    turn_id 是"人发一条、小机回一条"这一轮的编号，由你的聊天服务给。
    断网重发时用同一个编号，拿到的就是同一拳、同一个结果。
    """

    def __init__(self, path, human="对方", clock=time.time):
        self.path = os.fspath(path)
        self.human = human
        self.clock = clock
        # 小机读到的只有这一句：出过拳了，但没说是什么。
        self.sealed_line = f"[{human}出了一拳，扣在手心里。开拳前你看不到出的是什么]"

    # ── 人这边 ────────────────────────────────────────

    def human_message(self, text, move, turn_id):
        """人发来一条消息。返回小机读到的版本，请把它连同消息一起存下来。

        move 是随消息一起来的拳，没出拳就是 None。拳那一行换成"扣着"；
        如果这一拳是回应小机先扣着的，换成开拳结果。前后的话原样保留。
        """
        text = str(text or "")
        if _NAMED_HAND.search(text):
            # 网页忘了把拳从文字里拆出来。宁可不发，也不能让小机读到。
            raise RpsError("出的拳写在文字里了，没有发出去")
        if move is None:
            return text
        lines = text.split("\n")
        at = next((i for i, line in enumerate(lines) if line.strip() == HAND_LINE), None)
        if at is None:
            raise RpsError("消息里没有放拳的那一行")
        lines[at] = self._answered_line(self._human_throw(move, turn_id))
        return "\n".join(lines)

    def _human_throw(self, move, turn_id):
        if move not in MOVES:
            raise RpsError("先选石头、剪刀或布")
        if not turn_id:
            raise RpsError("缺少这一轮的编号")
        with self._table() as db:
            again = self._one(db, "human_turn = ?", turn_id)
            if again:
                return again
            waiting = self._waiting(db)
            if waiting is None:
                db.execute(
                    "INSERT INTO rounds (id, first, human, human_turn, thrown_at)"
                    " VALUES (?, 'human', ?, ?, ?)",
                    (uuid.uuid4().hex, move, turn_id, self.clock()),
                )
            elif waiting["first"] == "human":
                raise RpsError("上一拳还扣着，等对方出了再来")
            else:
                db.execute(
                    "UPDATE rounds SET human = ?, human_turn = ?, winner = ? WHERE id = ?",
                    (move, turn_id, judge(move, waiting["ai"]), waiting["id"]),
                )
            return self._one(db, "human_turn = ?", turn_id)

    def _answered_line(self, round_):
        if round_["first"] == "human":
            return self.sealed_line
        verdict = {"human": f"{self.human}赢", "ai": "你赢", "draw": "平局"}[round_["winner"]]
        return (
            f"[{self.human}出了{MOVES[round_['human']]}。开拳：你先扣着的是{MOVES[round_['ai']]}，"
            f"{verdict}。{self.human}还没点揭晓，先别说破]"
        )

    def status(self, round_id):
        """给网页的"揭晓"用。人没出拳之前，这里不会说出小机的手。"""
        with self._table() as db:
            round_ = self._one(db, "id = ?", round_id)
        if round_ is None:
            return {"state": "expired"}
        if round_["winner"] is None:
            return {"state": "waiting"}
        return {"state": "open", **{k: round_[k] for k in ("human", "ai", "winner")}}

    # ── 小机这边 ──────────────────────────────────────

    def context(self, message, turn_id):
        """这一轮放进提示词的一小段，没有猜拳的事就是空字符串。"""
        with self._table() as db:
            again = self._one(db, "ai_turn = ?", turn_id)
            waiting = self._waiting(db)
        tool = TOOL["name"]
        if again:
            return (f"## 猜拳\n这一轮你已经出过拳，只是上次的回复没有送到。"
                    f"用 {tool} 会拿到原来的结果，不能重新出。")
        if waiting and waiting["first"] == "human":
            return (f"## 猜拳\n{self.human}出了一拳扣着，你看不到也别猜。现在用 {tool} 出你的拳，"
                    "出了不能改；你的手会作为贴纸出现在回复里，工具给你真实结果，照实说。")
        if waiting:
            return (f"## 猜拳\n你已经先出了一拳扣着（不能换），在等{self.human}出拳。"
                    f"{self.human}出之前，别在文字里说出或暗示你出了什么。")
        if _MENTION.search(message or ""):
            return (f"## 猜拳\n两种出法，都用 {tool}：{self.human}先出，拳会封起来，你看不到，你再出；"
                    f"或者你先出，你的拳盖着作为贴纸发过去，{self.human}出拳后点揭晓才翻开。"
                    "无论哪种，别在文字里说出或暗示你出了什么。赌注、几局几胜可以先聊好。")
        return ""

    def tool(self, args, turn_id):
        """小机调用出拳工具。返回值原样交还给模型。"""
        move = args.get("move") if isinstance(args, dict) else None
        if move not in MOVES:
            return {"ok": False, "reason": "move 只能是 rock、scissors 或 paper"}
        if not turn_id:
            return {"ok": False, "reason": "缺少这一轮的编号"}
        with self._table() as db:
            # 一条回复只有一拳。再调一次，拿回的还是原来那一拳。
            again = self._one(db, "ai_turn = ?", turn_id)
            waiting = self._waiting(db)
            if again is None and waiting is None:
                db.execute(
                    "INSERT INTO rounds (id, first, ai, ai_turn, thrown_at)"
                    " VALUES (?, 'ai', ?, ?, ?)",
                    (uuid.uuid4().hex, move, turn_id, self.clock()),
                )
            elif again is None and waiting["first"] == "ai":
                return {"ok": False, "reason": f"你已经先出了一拳扣着，不能换。等{self.human}出拳。"}
            elif again is None:
                db.execute(
                    "UPDATE rounds SET ai = ?, ai_turn = ?, winner = ? WHERE id = ?",
                    (move, turn_id, judge(waiting["human"], move), waiting["id"]),
                )
            round_ = self._one(db, "ai_turn = ?", turn_id)

        kept = "这条回复里你已经出过拳了，不能换，还是原来那一拳。" if again else ""
        if round_["first"] == "ai":
            return {
                "ok": True, "covered": True, "you": MOVES[round_["ai"]],
                "note": f"{kept}你先出了，这一拳扣着，会作为盖住的贴纸出现在这条回复里。"
                        f"{self.human}出拳后点揭晓才翻开。别在文字里说出或暗示你出了什么。",
            }
        return {
            "ok": True, "them": MOVES[round_["human"]], "you": MOVES[round_["ai"]],
            "result": {"human": "你输了", "ai": "你赢了", "draw": "平局"}[round_["winner"]],
            "note": f"{kept}这是真实结果，你的手会作为贴纸出现在这条回复里。照实说，输了就认。",
        }

    def receipt(self, turn_id):
        """小机这条回复要带上的贴纸。没出拳就是 None。

        扣着的只有编号，网页拿不到手势；已经开了的才写明双方。
        """
        with self._table() as db:
            round_ = self._one(db, "ai_turn = ?", turn_id)
        if round_ is None:
            return None
        if round_["first"] == "ai":
            return {"round_id": round_["id"], "covered": True}
        return {"round_id": round_["id"], **{k: round_[k] for k in ("human", "ai", "winner")}}

    def history_line(self, receipt):
        """接在小机这条回复后面、写进对话历史的一行，免得下一轮就忘了输赢。"""
        if not receipt:
            return ""
        if receipt.get("covered"):
            return f"\n[猜拳：我先出了一拳扣着，等{self.human}出拳后揭晓]"
        verdict = {"human": f"{self.human}赢", "ai": "我赢", "draw": "平局"}[receipt["winner"]]
        return (f"\n[猜拳开拳：{self.human}出{MOVES[receipt['human']]}，"
                f"我出{MOVES[receipt['ai']]}，{verdict}]")

    # ── 存档 ──────────────────────────────────────────

    @contextmanager
    def _table(self):
        """每次都整张桌子锁住再动，两边同时出拳也不会互相盖掉。"""
        db = sqlite3.connect(self.path, timeout=10, isolation_level=None)
        db.row_factory = sqlite3.Row
        try:
            db.execute("BEGIN IMMEDIATE")
            db.execute(
                "CREATE TABLE IF NOT EXISTS rounds ("
                " id TEXT PRIMARY KEY, first TEXT NOT NULL,"
                " human TEXT, ai TEXT, winner TEXT,"
                " human_turn TEXT UNIQUE, ai_turn TEXT UNIQUE,"
                " thrown_at REAL NOT NULL)"
            )
            for first, seconds in TTL.items():  # 太久没人接的拳，先收走
                db.execute(
                    "DELETE FROM rounds WHERE winner IS NULL AND first = ? AND thrown_at <= ?",
                    (first, self.clock() - seconds))
            yield db
            db.execute("COMMIT")
        finally:
            db.close()  # 没走到 COMMIT 的改动在这里作废

    def _waiting(self, db):
        """正扣着等人接的那一拳，同一时间最多一拳。"""
        return self._one(db, "winner IS NULL")

    @staticmethod
    def _one(db, where, *values):
        return db.execute(f"SELECT * FROM rounds WHERE {where}", values).fetchone()
