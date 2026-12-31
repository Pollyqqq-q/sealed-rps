"""演示用的假小机：不联网，随机出拳。

它拿到的和真小机完全一样：对话历史、这一轮的提示、一个出拳工具。
接真模型时，把 reply() 换成你自己的模型调用就行。
"""
import random
import re

MOVES = ("rock", "scissors", "paper")


def reply(history, context, call_tool):
    heard = history[-1]["content"]
    # 除了 [ ] 里的系统说明，都是人自己写的话，比如赌注。
    words = "，".join(re.sub(r"\[[^\]]*\]", "", heard).split())
    bet = f"「{words}」" if words else ""

    if "扣在手心里" in heard:
        seen = call_tool({"move": random.choice(MOVES)})
        if not seen["ok"]:
            return seen["reason"]
        return {
            "你赢了": f"{seen['you']}，我赢了。{bet and bet + '，你自己写的。'}",
            "你输了": f"{seen['you']}……输了。{bet and bet + '，我认。'}",
            "平局": f"都是{seen['you']}，再来一拳。",
        }[seen["result"]]
    if "先别说破" in heard:
        return "你也出了？那你来揭晓，我不说。"
    if re.search(r"你先|你出|先出", heard):
        seen = call_tool({"move": random.choice(MOVES)})
        return "好，我先出，扣着了。该你了。" if seen["ok"] else seen["reason"]
    if context:
        return "来。你先扣一拳，或者说一句「你先出」。"
    return "想赌什么？写在字里，跟拳一起发过来。"
