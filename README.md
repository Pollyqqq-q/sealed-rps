# 扣拳 sealed-rps

在聊天里跟你家小机猜拳。先出的那一拳会扣住，对方看不到，所以可以放心打赌。

![左边是你看到的，右边是小机读到的](demo/screenshot.webp)

左边是你看到的聊天。右边是同一段聊天里小机那一边：虚线框里是它真正读到的文字，盖布是画给人看的。

> **English:** Rock-paper-scissors inside a chat with your AI companion. Whoever throws first is sealed on the server, so neither side can peek. You can write your bet in the same message as your hand. One stdlib-only Python file, a small framework-free JS module and a runnable demo.

## 先玩一下

```bash
python3 demo/server.py
```

打开 <http://127.0.0.1:8899>。需要 Python 3.10 以上，不用装别的，也不用 API key。演示里的小机是随机出拳的假小机。右上角可以切到「小机读到的」。

## 为什么要扣住

直接在聊天里猜拳没法玩。你打出「石头」，小机读完才回，它想赢就能赢。让它先说也一样，你看完再出，赢的就是你。

所以先出的那一拳要交给服务器保管，等另一边也出了才打开。谁先都行：

| | 你先出 | 小机先出 |
|---|---|---|
| 先出的拳放在哪 | 封进服务器的存档 | 留在服务器的存档 |
| 另一边看到什么 | 小机读到「出了一拳，扣在手心里」 | 你看到一张盖着布的贴纸 |
| 什么时候打开 | 小机用工具出拳的那一刻 | 你出拳之后，点「揭晓」 |
| 能不能反悔 | 不能 | 不能 |

小机先出的时候，你看到的是这样：

![小机先出时盖着布，你出拳后可以揭晓，点开才看到它的手](demo/hidden.webp)

全部规矩只有一条：**先出的拳，在对方出拳之前，不出现在任何会送到对方手里的东西里。**

## 出拳的时候可以说话

拳在消息里只占一行，前后照样打字，一起发出去：

```
输的人洗碗
[猜拳·剪刀]
不许耍赖
```

点「发送」时，网页把这一拳拆出来单独交给服务器。小机读到的是：

```
输的人洗碗
[对方出了一拳，扣在手心里。开拳前你看不到出的是什么]
不许耍赖
```

赌注和拳在同一条消息里，小机是先读完赌注，再盲出。输了就赖不掉，因为结果会写进它的对话历史。

文字里也可以骗它，比如写「我肯定出石头」。它不知道你说的是不是真话，信不信由它。

## 接到你自己的小机

你需要有自己的聊天服务和网页，模型要支持工具调用。拿走 `sealed_rps.py` 和 `web/` 文件夹，然后接四处。[demo/server.py](demo/server.py) 里标着 ①②③④，可以对着看。

```python
from sealed_rps import Rps, TOOL

game = Rps("data/rps.db", human="小雨")   # 小雨是小机对你的称呼
```

**① 收到你的消息**，先封拳，再做别的。

```python
for_ai = game.human_message(text, move, turn_id)   # 没出拳时 move 是 None
```

`for_ai` 是小机读的版本，和原消息一起存下来，以后拼历史都用它。`turn_id` 是这一轮的编号，断网重发要用同一个，这样结果不会变。拳出不了时会抛 `RpsError`，里面的话可以直接给人看。

**② 调用模型**，加一小段提示和一个工具。

```python
hint = game.context(text, turn_id)         # 跟猜拳无关时是空字符串
tools = [TOOL]                             # name / description / input_schema
result = game.tool(tool_args, turn_id)     # 模型调用工具时执行，把结果还给它
```

**③ 发出小机的回复**，带上贴纸。存历史时多接一行，它才记得输赢。

```python
receipt = game.receipt(turn_id)                    # 没出拳是 None
history_text = reply + game.history_line(receipt)
```

**④ 加一个揭晓接口**，返回 `game.status(round_id)`。你还没出拳时，它只会说 `waiting`。

网页这边用 [web/rps.js](web/rps.js)，不依赖框架：

| 函数 | 什么时候用 |
|---|---|
| `pickHand(输入框, "rock")` | 点了一只手 |
| `splitHand(草稿)` | 发送前，得到 `{ text, move }` |
| `handImage("ai", receipt.ai)` | 画一只打开的手 |
| `coveredHand(receipt.round_id)` | `receipt.covered` 为真时，画盖住的贴纸 |
| `checkCovered(查询函数)` | 你出拳后、页面打开时，看能不能揭晓 |

用 Claude Agent SDK 的话，工具这样包：

```python
import json
from claude_agent_sdk import create_sdk_mcp_server, tool

def rps_server(turn_id):
    @tool(TOOL["name"], TOOL["description"], TOOL["input_schema"])
    async def throw(args):
        result = game.tool(args, turn_id)
        return {"content": [{"type": "text", "text": json.dumps(result, ensure_ascii=False)}]}
    return create_sdk_mcp_server(name="rps", tools=[throw])
```

### 让你的编程助手来接

把这个文件夹给它，再发这段：

> 读 sealed-rps 的 README 和 demo/server.py，把猜拳接进我的聊天。四处接入点都要接：封拳、提示和工具、贴纸和历史、揭晓接口。接完检查三件事：我先出拳时，发给模型的全部内容里没有我出的手势；小机先出时，网页收到的数据里没有它的手势；重启服务以后，小机还记得上一局的输赢。

## 容易漏的地方

- **思考过程和工具参数会露馅。** 小机先出时，它的手势会出现在思考和工具调用里。如果你的网页会显示这些，这一拳要遮住，或者自觉不看。
- **小机能读文件的话，** 别把 `rps.db` 放在它够得到的文件夹。
- **日志也算。** 如果小机能翻日志或调试记录，别把收到的 `move` 原样写进去。
- **别只给工具，不给提示。** 没有那段 `context`，小机容易自己编规则，或者直接在文字里喊「石头」。
- **小机忘了出拳也没关系。** 你的拳会继续扣着，下一轮 `context` 会再提醒它。没人接的话，你的拳 10 分钟后作废，它的拳 12 小时后作废，时间在 `TTL` 里改。
- **一个存档文件就是一对玩家。** 有几个小机，就开几个 `Rps`。

它防的是偷看和反悔，不防你自己打开存档文件。这个游戏本来就是跟信得过的小机玩的。

## 换成你们的样子

贴纸在 `web/hands/`，八张 `.webp`，同名替换就行：`human-` 是你的手，`ai-` 是小机的手，`-covered` 是盖住的样子。自带的是中性的毛毡手套，两边同一双手，只有颜色不同。小机读到的话都在 `sealed_rps.py` 里，可以改成你们平时的语气。

## 测试

```bash
python3 -m unittest discover -s tests
```

```bash
node --test tests/rps.test.mjs
```

## 许可

MIT，代码和贴纸都可以随便用、随便改。
