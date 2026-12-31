import assert from "node:assert/strict";
import test from "node:test";
import { placeHand, splitHand } from "../web/rps.js";

test("拳从文字里拆出来，前后的话留着", () => {
  assert.deepEqual(splitHand("输的人洗碗\n[猜拳·剪刀]\n不许耍赖\n"),
    { text: "输的人洗碗\n[猜拳]\n不许耍赖", move: "scissors" });
  assert.deepEqual(splitHand("[猜拳·布]"), { text: "[猜拳]", move: "paper" });
  assert.deepEqual(splitHand("我要出石头啦"), { text: "我要出石头啦", move: null });
  assert.throws(() => splitHand("[猜拳·布]\n[猜拳·石头]"));
});

test("点一只手放在光标处，再点就是换", () => {
  const first = placeHand("输的人洗碗", 5, "rock");
  assert.equal(first.draft, "输的人洗碗\n[猜拳·石头]\n");
  assert.equal(first.caret, first.draft.length);
  assert.equal(placeHand(first.draft, first.caret, "paper").draft, "输的人洗碗\n[猜拳·布]\n");
  assert.equal(placeHand(first.draft, 9, "paper").draft, "输的人洗碗\n[猜拳·布]\n"); // 光标停在拳那一行
  assert.equal(placeHand("", 0, "rock").draft, "[猜拳·石头]\n");
  assert.equal(placeHand("前后", 1, "rock").draft, "前\n[猜拳·石头]\n后");
});
