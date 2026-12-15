"""本地设备信息文件解析（JSON / CSV / TXT，以及按 MAC 记备注的 device_notes.json）。"""

import csv
import io
import json
import re
from pathlib import Path

FIELD_ALIASES = {
    "ip": {"ip", "ip地址", "ipaddr", "ipaddress", "address", "addr", "地址"},
    "sn": {"sn", "sn号", "sn码", "设备sn", "serial", "serialnumber", "serialno", "序列号"},
    "mac1": {"mac", "mac1", "mac地址", "macaddress", "主mac", "mac1地址"},
    "mac2": {"mac2", "副mac", "mac2地址"},
    "chip": {"chip", "chipmodel", "芯片", "芯片型号", "型号", "model", "soc"},
    "vendor": {"vendor", "厂商", "厂家", "manufacturer", "品牌"},
    "model": {"model", "devicemodel", "productmodel", "型号", "设备型号", "产品型号", "机型"},
    "note": {"note", "notes", "备注", "remark", "remarks", "desc", "说明", "标签"},
    "found_at": {"updatedat", "updated_at", "更新时间", "发现时间", "first_seen_at", "time", "时间", "日期"},
    "online": {"online", "状态", "status", "在线"},
}

# 演示用芯片标识映射，可按自己的设备命名规则调整
_CHIP_HINTS = (
    (r"soc[-_ ]?a", "SOC-A"),
    (r"soc[-_ ]?b", "SOC-B"),
    (r"soc[-_ ]?c", "SOC-C"),
)


def _norm_key(text: str) -> str:
    return re.sub(r"[\s_\-]", "", str(text or "")).lower()


def _pick(item: dict, field: str) -> str:
    aliases = FIELD_ALIASES[field]
    for raw_key, value in item.items():
        if _norm_key(raw_key) in aliases and value not in (None, ""):
            return str(value).strip()
    return ""


# 「备注」用中文字段名，其余（notes / 标签 等）视为设备型号，与 device_notes.json 的语义一致
NOTE_KEYS = {"备注", "remark", "remarks", "desc", "说明"}


def _split_model_note(item: dict):
    model, note = "", ""
    for raw_key, value in item.items():
        if value in (None, ""):
            continue
        key = _norm_key(raw_key)
        text = str(value).strip()
        if key in NOTE_KEYS and not note:
            note = text
        elif key in FIELD_ALIASES["model"] or key in FIELD_ALIASES["note"]:
            if not model:
                model = text
    return model, note


def format_mac(value: str) -> str:
    raw = re.sub(r"[^0-9A-Fa-f]", "", value or "").upper()
    if len(raw) != 12:
        return raw
    return ":".join(raw[i:i + 2] for i in range(0, 12, 2))


def guess_chip(*texts: str) -> str:
    blob = " ".join(t for t in texts if t).lower()
    for pattern, chip in _CHIP_HINTS:
        if re.search(pattern, blob):
            return chip
    return ""


def _online(value: str):
    if not value:
        return None
    return value.strip().lower() in {"1", "true", "yes", "on", "在线", "正常", "已部署"}


def _entry(raw: dict) -> dict:
    mac1 = format_mac(_pick(raw, "mac1"))
    mac2 = format_mac(_pick(raw, "mac2"))
    model, note = _split_model_note(raw)
    chip = _pick(raw, "chip")
    if chip and not re.search(r"[A-Za-z]", chip):
        chip = guess_chip(chip, model) or chip
    entry = {
        "ip": _pick(raw, "ip"),
        "sn": _pick(raw, "sn"),
        "mac1": mac1,
        "mac2": mac2,
        "chip": chip,
        "vendor": _pick(raw, "vendor"),
        "model": model,
        "note": note,
        "found_at": _pick(raw, "found_at"),
        "online": _online(_pick(raw, "online")),
    }
    if not chip:
        entry["chip_guess"] = guess_chip(model, note)
    return entry


def _from_json(data):
    if isinstance(data, dict):
        for key in ("devices", "rows", "items", "data", "list"):
            if isinstance(data.get(key), list):
                data = data[key]
                break
        else:
            # 形如 {"AA:BB:CC:DD:EE:FF": "SOC-A"} 的字典
            pairs = [(k, v) for k, v in data.items() if isinstance(v, str)]
            if pairs and all(re.search(r"[0-9A-Fa-f]{2}[:-]", k) for k, _ in pairs):
                return [{"mac": k, "note": v} for k, v in pairs]
            data = [data]
    if not isinstance(data, list):
        return []
    return [item for item in data if isinstance(item, dict)]


def _from_delimited(text: str):
    sample = text[:2000]
    delimiter = max((",", "\t", ";"), key=lambda d: sample.count(d))
    rows = list(csv.reader(io.StringIO(text), delimiter=delimiter))
    rows = [r for r in rows if any(cell.strip() for cell in r)]
    if not rows:
        return [], 0
    header, body, used = None, rows, 0
    for idx, row in enumerate(rows[:3]):
        keys = [_norm_key(c) for c in row]
        if any(k in FIELD_ALIASES["mac1"] or k in FIELD_ALIASES["ip"] for k in keys):
            header, body, used = row, rows[idx + 1:], idx + 1
            break
    items = []
    if header:
        names = [h.strip() for h in header]
        for row in body:
            items.append({names[i]: row[i] for i in range(min(len(names), len(row)))})
    else:
        for row in body:
            item = {}
            if len(row) > 0:
                item["ip"] = row[0]
            if len(row) > 1:
                item["mac"] = row[1]
            if len(row) > 2:
                item["sn"] = row[2]
            items.append(item)
    return items, used


def _from_lines(text: str):
    mac_re = re.compile(r"(?:[0-9A-Fa-f]{2}[:\-]){5}[0-9A-Fa-f]{2}|[0-9A-Fa-f]{12}")
    ip_re = re.compile(r"\b\d{1,3}(?:\.\d{1,3}){3}\b")
    items = []
    for line in text.splitlines():
        if not line.strip():
            continue
        ips = ip_re.findall(line)
        macs = [m for m in mac_re.findall(line) if len(re.sub(r"[^0-9A-Fa-f]", "", m)) == 12]
        if not ips and not macs:
            continue
        item = {}
        if ips:
            item["ip"] = ips[0]
        if macs:
            item["mac"] = macs[0]
            if len(macs) > 1:
                item["mac2"] = macs[1]
        sns = [
            token for token in re.findall(r"\b[A-Za-z][A-Za-z0-9]{11,}\b", line)
            if token.upper() not in {re.sub(r"[^0-9A-Za-z]", "", m).upper() for m in macs}
            and re.search(r"\d", token)
        ]
        if sns:
            item["sn"] = sns[0]
        items.append(item)
    return items


def parse_device_text(text: str, filename: str = "") -> dict:
    text = text.lstrip("\ufeff").strip()
    if not text:
        return {"entries": [], "format": "空文件", "matched": 0}

    fmt = "文本"
    raw_items = []
    if text[0] in "[{":
        try:
            raw_items = _from_json(json.loads(text))
            fmt = "JSON"
        except ValueError:
            raw_items = []
    if not raw_items and ("," in text.splitlines()[0] or "\t" in text.splitlines()[0] or ";" in text.splitlines()[0]):
        raw_items, _ = _from_delimited(text)
        fmt = "表格"
    if not raw_items:
        raw_items = _from_lines(text)
        fmt = "文本"

    entries, seen = [], set()
    for raw in raw_items:
        entry = _entry(raw)
        if not entry["mac1"] and not entry["ip"] and not entry["sn"]:
            continue
        key = entry["mac1"] or entry["ip"] or entry["sn"]
        if key in seen:
            continue
        seen.add(key)
        entries.append(entry)

    return {
        "entries": entries,
        "format": fmt,
        "filename": filename,
        "matched": len(entries),
    }


def read_text_file(path: Path) -> str:
    raw = path.read_bytes()
    for encoding in ("utf-8-sig", "utf-8", "gbk", "latin-1"):
        try:
            return raw.decode(encoding)
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", "replace")

