import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import sealed_rps as r  # noqa: E402
from demo.server import Chat  # noqa: E402

WORDS = [*r.MOVES, *r.MOVES.values()]


class Base(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / "rps.db"
        self.now = 1_800_000_000
        self.game = r.Rps(self.path, human="小雨", clock=lambda: self.now)

    def assertNamesNoHand(self, value):
        text = json.dumps(value, ensure_ascii=False).replace(r.TOOL["name"], "")
        for word in WORDS:
            self.assertNotIn(word, text)


class HumanFirst(Base):
    def test_all_three_hands_look_the_same_to_the_ai(self):
        read = []
        for move in r.MOVES:
            game = r.Rps(self.path.with_name(f"{move}.db"), human="小雨")
            heard = game.human_message("输的人洗碗\n[猜拳]\n不许耍赖", move, "t1")
            self.assertEqual(heard, f"输的人洗碗\n{game.sealed_line}\n不许耍赖")
            self.assertNamesNoHand([heard, game.context(heard, "t1")])
            read.append((heard, game.context(heard, "t1"), game.tool({"move": "蜥蜴"}, "t1")))
        self.assertEqual(read[0], read[1])
        self.assertEqual(read[1], read[2])

    def test_ai_throws_blind_and_the_hands_open_at_once(self):
        self.game.human_message("[猜拳]", "scissors", "t1")
        seen = self.game.tool({"move": "rock"}, "t1")
        self.assertEqual((seen["them"], seen["you"], seen["result"]), ("剪刀", "石头", "你赢了"))
        receipt = self.game.receipt("t1")
        self.assertEqual((receipt["human"], receipt["ai"], receipt["winner"]), ("scissors", "rock", "ai"))
        self.assertEqual(self.game.history_line(receipt), "\n[猜拳开拳：小雨出剪刀，我出石头，我赢]")

    def test_ai_cannot_change_its_hand(self):
        self.game.human_message("[猜拳]", "paper", "t1")
        self.game.tool({"move": "rock"}, "t1")
        again = self.game.tool({"move": "scissors"}, "t1")
        self.assertEqual((again["you"], again["result"]), ("石头", "你输了"))
        self.assertIn("不能换", again["note"])

    def test_one_sealed_hand_at_a_time(self):
        self.game.human_message("[猜拳]", "paper", "t1")
        with self.assertRaises(r.RpsError):
            self.game.human_message("[猜拳]", "rock", "t2")
        # 小机上一轮忘了出，下一轮补上，对的还是那一拳
        self.assertEqual(self.game.human_message("快出呀", None, "t3"), "快出呀")
        self.assertIn("你看不到", self.game.context("快出呀", "t3"))
        self.assertEqual(self.game.tool({"move": "scissors"}, "t3")["them"], "布")

    def test_a_named_hand_in_the_words_is_refused(self):
        for move in (None, "rock"):
            with self.assertRaises(r.RpsError):
                self.game.human_message("[猜拳]\n[猜拳·石头]", move, "t1")
        self.assertIsNone(self.game.receipt("t1"))
        with self.assertRaises(r.RpsError):
            self.game.human_message("没有那一行", "rock", "t1")


class AiFirst(Base):
    def test_covered_until_the_human_throws(self):
        self.assertTrue(self.game.tool({"move": "rock"}, "t1")["covered"])
        receipt = self.game.receipt("t1")
        round_id = receipt["round_id"]
        self.assertEqual(self.game.status(round_id), {"state": "waiting"})
        self.assertNamesNoHand([receipt, self.game.status(round_id), self.game.history_line(receipt),
                                self.game.context("", "t2")])
        self.assertFalse(self.game.tool({"move": "paper"}, "t2")["ok"])

        heard = self.game.human_message("我想好了\n[猜拳]", "paper", "t3")
        self.assertEqual(heard, "我想好了\n[小雨出了布。开拳：你先扣着的是石头，小雨赢。小雨还没点揭晓，先别说破]")
        self.assertEqual(self.game.status(round_id),
                         {"state": "open", "human": "paper", "ai": "rock", "winner": "human"})
        self.assertEqual(self.game.receipt("t1"), receipt)  # 贴纸仍然盖着，等人来点

    def test_expired_hand_frees_the_table(self):
        self.game.tool({"move": "rock"}, "t1")
        round_id = self.game.receipt("t1")["round_id"]
        self.now += r.TTL["ai"]
        self.assertEqual(self.game.status(round_id), {"state": "expired"})
        self.assertEqual(self.game.human_message("[猜拳]", "paper", "t2"), self.game.sealed_line)


class Retries(Base):
    def test_same_turn_same_result(self):
        self.game.human_message("[猜拳]", "paper", "t1")
        first = self.game.tool({"move": "rock"}, "t1")
        receipt = self.game.receipt("t1")
        # 服务重启，网页又发了一遍同一条，还偷偷换了拳
        game = r.Rps(self.path, human="小雨", clock=lambda: self.now)
        self.assertEqual(game.human_message("[猜拳]", "scissors", "t1"), game.sealed_line)
        self.assertIn("原来的结果", game.context("[猜拳]", "t1"))
        self.assertEqual(game.tool({"move": "paper"}, "t1")["result"], first["result"])
        self.assertEqual(game.receipt("t1"), receipt)

    def test_answering_a_covered_hand_twice(self):
        self.game.tool({"move": "rock"}, "t1")
        heard = self.game.human_message("[猜拳]", "paper", "t2")
        self.assertEqual(self.game.human_message("[猜拳]", "scissors", "t2"), heard)


class Rules(Base):
    def test_every_pair(self):
        wins = {("rock", "scissors"), ("scissors", "paper"), ("paper", "rock")}
        for a in r.MOVES:
            for b in r.MOVES:
                expected = "draw" if a == b else "human" if (a, b) in wins else "ai"
                self.assertEqual(r.judge(a, b), expected)

    def test_context_only_speaks_up_for_the_game(self):
        self.assertEqual(self.game.context("今天好累", "t1"), "")
        self.assertIn("两种出法", self.game.context("来玩石头剪刀布", "t1"))


class Demo(Base):
    def test_a_whole_evening(self):
        chat = Chat(self.path)
        mine, theirs = chat.send("输的人洗碗\n[猜拳]", "rock", "a")
        self.assertNamesNoHand(mine["for_ai"])
        self.assertIn("猜拳开拳", theirs["for_ai"])
        self.assertEqual(chat.send("输的人洗碗\n[猜拳]", "rock", "a"), [mine, theirs])
        _, covered = chat.send("这次你先出", None, "b")
        self.assertEqual(set(covered["rps"]), {"round_id", "covered"})
        self.assertNamesNoHand(covered)
        answer, _ = chat.send("[猜拳]", "paper", "c")
        self.assertIn("你先扣着的是", answer["for_ai"])


if __name__ == "__main__":
    unittest.main()
