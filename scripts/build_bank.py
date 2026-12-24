#!/usr/bin/env python3
"""Parse 2026 Labor Education Word exercises, deduplicate identical questions, and emit JSON & JS."""

from __future__ import annotations

import json
import re
import zipfile
import xml.etree.ElementTree as ET
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BASE_DIR / "data"
OUT_JSON = DATA_DIR / "questions.json"
OUT_JS = DATA_DIR / "questions.js"

W_NS = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}

UNITS = [
    {
        "id": 1,
        "file": "2026劳动教育课程课后习题1.docx",
        "name": "习题1 · 身心健康",
        "fullName": "职业健康与医学生身心健康",
    },
    {
        "id": 2,
        "file": "2026劳动教育课程课后习题2.docx",
        "name": "习题2 · 安全伦理与能力",
        "fullName": "劳动安全、医学伦理与职业能力",
    },
    {
        "id": 3,
        "file": "2026劳动教育课程课后习题3.docx",
        "name": "习题3 · 能力法律与劳动观",
        "fullName": "医学职业能力、法律保障与劳动观",
    },
    {
        "id": 4,
        "file": "2026劳动教育课程课后习题4.docx",
        "name": "习题4 · 劳动与医学发展",
        "fullName": "劳动与医学发展",
    },
]

# Accepted equivalent answers per (sourceSet, sourceNum) -> list of alias lists (one per blank)
BLANK_ALIASES: dict[tuple[int, int], list[list[str]]] = {
    (3, 51): [["中华人民共和国民法典", "民法典"]],
    (3, 52): [["20年", "20", "二十年", "二十"]],
    (3, 53): [["D", "不适用诉讼时效的规定", "不适用诉讼时效"]],
    (3, 55): [["1年", "1", "一年"]],
    (3, 58): [["30", "30日", "30天", "三十", "三十日", "三十天"]],
    (3, 61): [["4", "4个", "四", "四个"]],
    (4, 20): [["数字", "数字化"]],
    (4, 22): [["岗位胜任力", "岗位"]],
}

# Multi-blank questions whose blanks are unordered/parallel
UNORDERED_BLANKS: set[tuple[int, int]] = {
    (2, 37),
    (2, 38),
    (2, 41),
    (4, 21),
}


def read_paragraphs(docx_path: Path) -> list[str]:
    with zipfile.ZipFile(docx_path) as zf:
        root = ET.fromstring(zf.read("word/document.xml"))
    body = root.find("w:body", W_NS)
    if body is None:
        raise ValueError(f"Missing w:body in {docx_path}")
    paras: list[str] = []
    for child in body:
        tag = child.tag.split("}")[-1]
        if tag == "p":
            txt = "".join(t.text or "" for t in child.findall(".//w:t", W_NS)).strip()
            if txt:
                paras.append(txt)
    return paras


def norm_text(text: str) -> str:
    return re.sub(
        r"[\s\(\)（）\[\]【】《》\.,，。、；;：:？\?！!“”‘’\"'\-—_]+",
        "",
        str(text or ""),
    ).lower()


def parse_options(opt_lines: list[str]) -> list[dict[str, str]]:
    joined = "\n".join(line.strip() for line in opt_lines if line.strip())
    parts = re.split(r"(?:^|\s|　)([A-F])\.\s*", " " + joined)
    options: list[dict[str, str]] = []
    for i in range(1, len(parts), 2):
        key = parts[i].strip().upper()
        val = re.sub(r"\s+", " ", parts[i + 1]).strip()
        options.append({"key": key, "text": val})
    return options


def parse_blanks(raw_answer: str) -> list[str]:
    # Format: "第1空 xxx" or "第1空 xxx　第2空 yyy"
    matches = list(re.finditer(r"第\s*\d+\s*空\s*", raw_answer))
    if not matches:
        val = raw_answer.strip()
        return [val] if val else []
    blanks: list[str] = []
    for i, m in enumerate(matches):
        start = m.end()
        end = matches[i + 1].start() if i + 1 < len(matches) else len(raw_answer)
        val = re.sub(r"\s+", " ", raw_answer[start:end]).strip()
        blanks.append(val)
    return blanks


def clean_special_question(item: dict) -> None:
    key = (item["sourceSet"], item["sourceNum"])
    stem = item["stem"]

    if key == (3, 20):
        # Original printed "(D)" inside stem — strip to avoid spoiling the answer
        stem = re.sub(r"[（(]\s*D\s*[）)]", "(  )", stem)
        extra = "原题干括号内误印有 D，刷题时已隐藏。"
        if extra not in item["tip"]:
            item["tip"] = (item["tip"] + "\n" if item["tip"] else "") + extra

    if key in ((2, 35), (2, 36)):
        stem = re.sub(r"\s*正确答案为\s*$", " ____", stem).strip()

    if key == (3, 53):
        # Separate inline A/B/C/D options from the stem cleanly for readability
        m = re.search(r"A1年\s*B3年\s*C20年\s*D不适用诉讼时效的规定", stem)
        if m:
            before = stem[: m.start()].rstrip()
            stem = f"{before}\nA. 1年　B. 3年　C. 20年　D. 不适用诉讼时效的规定"

    item["stem"] = stem


def parse_unit(unit: dict) -> list[dict]:
    docx_path = BASE_DIR / unit["file"]
    if not docx_path.exists():
        raise FileNotFoundError(f"Missing source file: {docx_path}")

    paras = read_paragraphs(docx_path)
    qtype: str | None = None
    raw_items: list[dict] = []
    cur: dict | None = None

    for line in paras[3:]:
        if line == "查验资料":
            break
        if re.match(r"^[一二三四五]、", line):
            if "单选" in line:
                qtype = "single"
            elif "多选" in line:
                qtype = "multi"
            elif "填空" in line:
                qtype = "blank"
            elif "判断" in line:
                qtype = "judge"
            else:
                raise ValueError(f"Unknown section heading in {unit['file']}: {line}")
            continue

        m = re.match(r"^(\d+)\.\s*(.+)$", line)
        if m and (cur is None or cur["raw_answer"] is not None):
            if qtype is None:
                raise ValueError(f"Question before section heading in {unit['file']}: {line}")
            source_num = int(m.group(1))
            cur = {
                "rawId": f"s{unit['id']}-q{source_num}",
                "sourceSet": unit["id"],
                "sourceNum": source_num,
                "sourceLabel": f"习题{unit['id']} #{source_num}",
                "unit": unit["id"],
                "unitName": unit["name"],
                "unitFullName": unit["fullName"],
                "type": qtype,
                "stem": m.group(2).strip(),
                "opt_lines": [],
                "raw_answer": None,
                "notes": [],
            }
            raw_items.append(cur)
        elif line.startswith("答案"):
            if cur is None:
                raise ValueError(f"Answer without question in {unit['file']}: {line}")
            cur["raw_answer"] = line[2:].strip()
        elif cur is not None:
            if cur["raw_answer"] is None:
                cur["opt_lines"].append(line)
            else:
                cur["notes"].append(line)

    parsed: list[dict] = []
    for it in raw_items:
        assert it["raw_answer"] is not None, f"Missing answer for {it['rawId']}"
        tip = "\n".join(n.strip() for n in it["notes"] if n.strip())
        qtype = it["type"]

        entry: dict = {
            "rawId": it["rawId"],
            "sourceSet": it["sourceSet"],
            "sourceNum": it["sourceNum"],
            "sourceLabel": it["sourceLabel"],
            "unit": it["unit"],
            "unitName": it["unitName"],
            "unitFullName": it["unitFullName"],
            "type": qtype,
            "stem": it["stem"],
            "tip": tip,
        }

        if qtype in ("single", "multi"):
            options = parse_options(it["opt_lines"])
            ans = "".join(sorted(set(re.findall(r"[A-F]", it["raw_answer"].upper()))))
            opt_keys = {o["key"] for o in options}
            assert len(options) >= 2, f"Too few options for {it['rawId']}: {options}"
            assert all(o["text"] for o in options), f"Empty option text for {it['rawId']}"
            assert ans and all(ch in opt_keys for ch in ans), (
                f"Invalid answer {ans} for {it['rawId']} (keys={opt_keys})"
            )
            entry["options"] = options
            entry["answer"] = ans
        elif qtype == "judge":
            raw_ans = it["raw_answer"]
            if "对" in raw_ans:
                ans = "A"
            elif "错" in raw_ans:
                ans = "B"
            else:
                raise ValueError(f"Invalid judge answer for {it['rawId']}: {raw_ans}")
            entry["options"] = [
                {"key": "A", "text": "对"},
                {"key": "B", "text": "错"},
            ]
            entry["answer"] = ans
        elif qtype == "blank":
            blanks = parse_blanks(it["raw_answer"])
            assert blanks and all(b for b in blanks), f"Invalid blanks for {it['rawId']}: {it['raw_answer']}"
            entry["options"] = []
            entry["blanks"] = blanks
            entry["answer"] = " / ".join(blanks)
            aliases = BLANK_ALIASES.get((it["sourceSet"], it["sourceNum"]))
            if aliases:
                assert len(aliases) == len(blanks), f"Alias count mismatch for {it['rawId']}"
                entry["blankAliases"] = aliases
            else:
                entry["blankAliases"] = [[b] for b in blanks]
            if (it["sourceSet"], it["sourceNum"]) in UNORDERED_BLANKS:
                entry["unorderedBlanks"] = True
        else:
            raise ValueError(f"Unsupported type: {qtype}")

        clean_special_question(entry)
        assert entry["stem"], f"Empty stem for {it['rawId']}"
        parsed.append(entry)

    return parsed


def make_dedup_fingerprint(q: dict) -> tuple:
    t = q["type"]
    ns = norm_text(q["stem"])
    if t in ("single", "multi"):
        opt_texts = frozenset(norm_text(o["text"]) for o in q["options"])
        ans_texts = frozenset(norm_text(o["text"]) for o in q["options"] if o["key"] in q["answer"])
        return (t, ns, opt_texts, ans_texts)
    if t == "judge":
        return (t, ns, q["answer"])
    if t == "blank":
        return (t, ns, tuple(norm_text(b) for b in q["blanks"]))
    raise ValueError(f"Unknown type: {t}")


def deduplicate(raw_questions: list[dict]) -> tuple[list[dict], dict[str, dict], list[dict]]:
    seen: dict[tuple, dict] = {}
    unique_list: list[dict] = []
    duplicate_map: dict[str, dict] = {}
    merged_records: list[dict] = []

    for q in raw_questions:
        fp = make_dedup_fingerprint(q)
        if fp not in seen:
            canon = {
                **q,
                "mergedSources": [],
                "mergedIds": [],
                "mergedRawIds": [],
            }
            seen[fp] = canon
            unique_list.append(canon)
        else:
            canon = seen[fp]
            # Merge tip if canonical lacks one
            if q["tip"] and q["tip"] not in canon["tip"]:
                canon["tip"] = (canon["tip"] + "\n" if canon["tip"] else "") + q["tip"]
            canon["mergedSources"].append(q["sourceLabel"])
            canon["mergedRawIds"].append(q["rawId"])
            merged_records.append({"dup": q, "canon": canon})

    # Order: single -> multi -> judge -> blank (matches 2025 PDF 综合版), preserving unit/num order within type
    type_order = {"single": 0, "multi": 1, "judge": 2, "blank": 3}
    unique_list.sort(key=lambda item: (type_order[item["type"]], item["sourceSet"], item["sourceNum"]))

    type_counters = {"single": 0, "multi": 0, "judge": 0, "blank": 0}
    canon_by_raw_id: dict[str, dict] = {}
    final_questions: list[dict] = []

    for idx, q in enumerate(unique_list, start=1):
        t = q["type"]
        type_counters[t] += 1
        qid = f"{t}-{type_counters[t]}"
        clean_q = {
            "id": qid,
            "index": idx,
            "type": t,
            "num": type_counters[t],
            "unit": q["unit"],
            "unitName": q["unitName"],
            "unitFullName": q["unitFullName"],
            "sourceSet": q["sourceSet"],
            "sourceNum": q["sourceNum"],
            "sourceLabel": q["sourceLabel"],
            "stem": q["stem"],
            "options": q["options"],
            "answer": q["answer"],
            "tip": q["tip"],
            "mergedSources": q["mergedSources"],
            "mergedIds": list(q["mergedRawIds"]),
        }
        if t == "blank":
            clean_q["blanks"] = q["blanks"]
            clean_q["blankAliases"] = q["blankAliases"]
            if q.get("unorderedBlanks"):
                clean_q["unorderedBlanks"] = True
        canon_by_raw_id[q["rawId"]] = clean_q
        final_questions.append(clean_q)

    dup_summary: list[dict] = []
    for rec in merged_records:
        dup = rec["dup"]
        canon = canon_by_raw_id[rec["canon"]["rawId"]]
        key_map: dict[str, str | None] = {}
        raw_options: dict[str, str] = {}
        if dup["type"] in ("single", "multi", "judge"):
            canon_opt_by_text = {norm_text(o["text"]): o["key"] for o in canon["options"]}
            for opt in dup["options"]:
                raw_options[opt["key"]] = opt["text"]
                key_map[opt["key"]] = canon_opt_by_text.get(norm_text(opt["text"]))
        duplicate_map[dup["rawId"]] = {
            "target": canon["id"],
            "dupLabel": dup["sourceLabel"],
            "dupNum": dup["sourceNum"],
            "keyMap": key_map,
            "rawOptions": raw_options,
        }
        dup_summary.append(
            {
                "duplicate": dup["sourceLabel"],
                "keptAs": canon["id"],
                "keptSource": canon["sourceLabel"],
                "type": dup["type"],
                "stem": dup["stem"],
            }
        )

    return final_questions, duplicate_map, dup_summary


def main() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    raw_questions: list[dict] = []
    unit_raw_counts: dict[int, int] = {}

    for unit in UNITS:
        items = parse_unit(unit)
        unit_raw_counts[unit["id"]] = len(items)
        raw_questions.extend(items)

    questions, duplicate_map, dup_summary = deduplicate(raw_questions)

    single_count = sum(1 for q in questions if q["type"] == "single")
    multi_count = sum(1 for q in questions if q["type"] == "multi")
    judge_count = sum(1 for q in questions if q["type"] == "judge")
    blank_count = sum(1 for q in questions if q["type"] == "blank")

    # Strong integrity assertions
    assert len(raw_questions) == 224, f"Expected 224 raw questions, got {len(raw_questions)}"
    assert len(questions) == 221, f"Expected 221 deduped questions, got {len(questions)}"
    assert len(duplicate_map) == 3, f"Expected 3 duplicates merged, got {len(duplicate_map)}"
    assert single_count == 94, f"Expected 94 single, got {single_count}"
    assert multi_count == 37, f"Expected 37 multi, got {multi_count}"
    assert judge_count == 55, f"Expected 55 judge, got {judge_count}"
    assert blank_count == 35, f"Expected 35 blank, got {blank_count}"

    units_meta = []
    for u in UNITS:
        uid = u["id"]
        u_qs = [q for q in questions if q["unit"] == uid]
        units_meta.append(
            {
                "id": uid,
                "name": u["name"],
                "fullName": u["fullName"],
                "rawCount": unit_raw_counts[uid],
                "dedupCount": len(u_qs),
                "mergedCount": unit_raw_counts[uid] - len(u_qs),
            }
        )

    meta = {
        "title": "2026劳动教育课程综合题库（已去重）",
        "total": len(questions),
        "rawTotal": len(raw_questions),
        "mergedCount": len(duplicate_map),
        "singleCount": single_count,
        "multiCount": multi_count,
        "judgeCount": judge_count,
        "blankCount": blank_count,
        "units": units_meta,
        "duplicates": dup_summary,
    }

    payload = {
        "meta": meta,
        "questions": questions,
        "duplicateMap": duplicate_map,
    }
    OUT_JSON.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")

    js_lines = [
        "// Auto-generated by scripts/build_bank.py — do not edit manually.",
        f"window.BANK_META = {json.dumps(meta, ensure_ascii=False, indent=2)};",
        f"window.QUESTION_BANK = {json.dumps(questions, ensure_ascii=False, indent=2)};",
        f"window.DUPLICATE_MAP = {json.dumps(duplicate_map, ensure_ascii=False, indent=2)};",
        "",
    ]
    OUT_JS.write_text("\n".join(js_lines), encoding="utf-8")

    print(
        f"Generated {len(questions)} deduped questions "
        f"({single_count} single + {multi_count} multi + {judge_count} judge + {blank_count} blank), "
        f"merged {len(duplicate_map)} duplicates from {len(raw_questions)} raw."
    )
    for d in dup_summary:
        print(f"  Merged {d['duplicate']} -> {d['keptAs']} ({d['keptSource']}): {d['stem']}")


if __name__ == "__main__":
    main()
