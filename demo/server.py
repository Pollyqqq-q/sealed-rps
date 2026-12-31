"""扣拳演示：python3 demo/server.py，然后打开 http://127.0.0.1:8899

只用标准库，也是一份接入示范。标了 ①②③④ 的四处就是要接进你自己
聊天服务的全部。对话只在内存里，关掉就没了。
"""
import json
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from demo.opponent import reply as model_reply  # noqa: E402
from sealed_rps import Rps, RpsError  # noqa: E402

FILES = {"/": ROOT / "demo/index.html"}
FILES |= {f"/web/{p.relative_to(ROOT / 'web').as_posix()}": p
          for p in (ROOT / "web").rglob("*") if p.is_file()}
TYPES = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
         ".css": "text/css; charset=utf-8", ".webp": "image/webp"}


class Chat:
    def __init__(self, path):
        self.game = Rps(path)
        self.log = []
        self.lock = threading.Lock()

    def send(self, text, move, turn_id):
        with self.lock:
            done = [e for e in self.log if e["turn_id"] == turn_id]
            if done:  # 断网重发：把那一轮原样还给网页
                return done

            # ① 人的消息进来：先把拳封好，拿到小机读的版本
            for_ai = self.game.human_message(text, move, turn_id)
            mine = {"turn_id": turn_id, "role": "user", "text": text, "hand": move, "for_ai": for_ai,
                    "sealed": self.game.sealed_line in for_ai}

            # ② 调模型：历史用 for_ai，提示词里带上这一轮的说明，给它出拳工具
            history = [{"role": e["role"], "content": e["for_ai"]} for e in [*self.log, mine]]
            words = model_reply(history, self.game.context(text, turn_id),
                                lambda args: self.game.tool(args, turn_id))

            # ③ 回复出去：带上贴纸；存历史时多接一行，下一轮才记得输赢
            receipt = self.game.receipt(turn_id)
            theirs = {"turn_id": turn_id, "role": "assistant", "text": words, "rps": receipt,
                      "for_ai": words + self.game.history_line(receipt)}
            self.log += [mine, theirs]
            return [mine, theirs]


def make_handler(chat):
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            path = self.path.split("?")[0]
            if path == "/api/messages":
                return self.send_json(chat.log)
            if path.startswith("/api/rps/round/"):
                # ④ 揭晓：人没出拳之前，这里只会说 waiting
                return self.send_json(chat.game.status(path.rsplit("/", 1)[1]))
            if path not in FILES:
                return self.send_json({"error": "没有这个页面"}, 404)
            self.send_bytes(FILES[path].read_bytes(), TYPES.get(FILES[path].suffix, "text/plain"))

        def do_POST(self):
            if self.path != "/api/chat":
                return self.send_json({"error": "没有这个接口"}, 404)
            try:
                body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)))
                self.send_json(chat.send(str(body["text"]), body.get("move"), str(body["turn_id"])))
            except RpsError as exc:
                self.send_json({"error": str(exc)}, 409)
            except (KeyError, TypeError, AttributeError, ValueError):
                self.send_json({"error": "消息格式不对"}, 400)

        def send_json(self, data, status=200):
            self.send_bytes(json.dumps(data, ensure_ascii=False).encode(),
                            "application/json; charset=utf-8", status)

        def send_bytes(self, data, kind, status=200):
            self.send_response(status)
            self.send_header("Content-Type", kind)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)

        def log_message(self, *args):
            pass  # 默认日志不会写出拳，这里图个清静

    return Handler


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8899
    with tempfile.TemporaryDirectory() as folder:
        server = ThreadingHTTPServer(("127.0.0.1", port), make_handler(Chat(Path(folder) / "rps.db")))
        print(f"扣拳演示：http://127.0.0.1:{port}  （Ctrl+C 结束）", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
