# -*- coding: utf-8 -*-
"""把 MVU 卡剥成可被 tavern_test_response 放行的测试副本。

判定链（v3.3.0 实测）：
  card-response-test.js:132  create(mode='story')
  -> gameplay-api.js:53       requiresBrowser = chat.mode !== 'card' && deps.requiresBrowser(chat)
  -> index.js:4340            hasTavernScriptRuntime(chat, helperScripts)
  -> tavern-helper-scripts.js:49-52   chat.mvu.enabled === true || 卡自带脚本数 > 0
  -> conversation-initialization.js:146-149  开场文案匹配 MVU 正则即置 mvu.enabled
所以：开场里的 <initvar> / <mvu-status/>、世界书 [initvar] [mvu_update]、状态面板正则，全部要剥掉。

用法：
  python mvu-strip-for-test.py <源卡文件名或路径> [--out 输出文件名]
"""
import argparse
import json
import re
import sys
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")

CARDS = Path.home() / ".dsh" / "profile-data" / "tavern" / "data" / "resources" / "cards"

# conversation-initialization.js:148 使用的判定正则（原样抄，改这里就等于改闸门）
MVU_TRIGGER = re.compile(
    r"<(?:initvar|json_?patch)>|_\.(?:set|insert|assign|remove|unset|delete|add)\(",
    re.I,
)
INITVAR_BLOCK = re.compile(r"<initvar>[\s\S]*?</initvar>", re.I)
MVU_STATUS = re.compile(r"<mvu-status\s*/>", re.I)
MVU_ENTRY = re.compile(r"^\s*\[(?:initvar|mvu_update)\]", re.I)
MVU_REGEX_HINT = re.compile(r"mvu-status|<initvar>|状态面板", re.I)


def entries_of(book):
    """本插件的 character_book.entries 可能是 list，也可能是 dict（按序号）。"""
    entries = (book or {}).get("entries")
    if isinstance(entries, list):
        return list(entries), list
    if isinstance(entries, dict):
        return list(entries.values()), dict
    return [], type(None)


def write_entries(book, rows, kind):
    if kind is list:
        book["entries"] = rows
    elif kind is dict:
        book["entries"] = {str(i): e for i, e in enumerate(rows)}


def strip_opening(text):
    t = INITVAR_BLOCK.sub("", text or "")
    t = MVU_STATUS.sub("", t)
    return re.sub(r"\n{3,}", "\n\n", t).strip()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("source")
    ap.add_argument("--out", default="")
    args = ap.parse_args()

    src = Path(args.source)
    if not src.exists():
        src = CARDS / args.source
    if not src.exists():
        sys.exit(f"找不到卡：{args.source}")
    dst = src.with_name(args.out or (src.stem + "-测试.json"))
    if dst == src:
        sys.exit("输出不能覆盖源卡，请换一个 --out")

    obj = json.loads(src.read_text(encoding="utf-8"))
    box = obj.get("raw") if isinstance(obj.get("raw"), dict) and "data" in obj["raw"] else obj
    d = box["data"] if "data" in box and isinstance(box.get("data"), dict) else box

    greetings = [d.get("first_mes") or ""] + list(d.get("alternate_greetings") or [])
    before_hits = sum(1 for t in greetings if MVU_TRIGGER.search(t))
    d["first_mes"] = strip_opening(d.get("first_mes"))
    if isinstance(d.get("alternate_greetings"), list):
        d["alternate_greetings"] = [strip_opening(t) for t in d["alternate_greetings"]]

    book = d.get("character_book") or {}
    rows, kind = entries_of(book)
    kept = [e for e in rows if not MVU_ENTRY.match(str((e or {}).get("comment") or (e or {}).get("name") or ""))]
    write_entries(book, kept, kind)
    d["character_book"] = book

    ext = d.setdefault("extensions", {})
    regexes = ext.get("regex_scripts") or []
    kept_regex = [r for r in regexes if not MVU_REGEX_HINT.search(json.dumps(r, ensure_ascii=False))]
    ext["regex_scripts"] = kept_regex

    scripts = (ext.get("tavern_helper") or {}).get("scripts") or []
    dst.write_text(json.dumps(obj, ensure_ascii=False, indent=2), encoding="utf-8")

    after_hits = sum(1 for t in [d["first_mes"]] + list(d.get("alternate_greetings") or []) if MVU_TRIGGER.search(t))
    chars_before = sum(len(t) for t in greetings)
    chars_after = len(d["first_mes"]) + sum(len(t) for t in (d.get("alternate_greetings") or []))
    print(f"源卡     : {src.name}")
    print(f"测试副本 : {dst.name}  ({dst.stat().st_size:,} 字节)")
    print(f"开场     : {len(greetings)} 个，触发 MVU 判定 {before_hits} -> {after_hits}，字数 {chars_before:,} -> {chars_after:,}")
    print(f"世界书   : {len(rows)} -> {len(kept)} 条（容器 {'list' if kind is list else 'dict' if kind is dict else '无'}）")
    print(f"正则     : {len(regexes)} -> {len(kept_regex)} 条")
    print(f"卡自带脚本: {len(scripts)} 个")
    verdict = "放行（不会 requiresBrowser）" if after_hits == 0 and not scripts else "仍会被拦：开场命中或卡自带脚本未清除"
    print(f"闸门预判 : {verdict}")


if __name__ == "__main__":
    main()

