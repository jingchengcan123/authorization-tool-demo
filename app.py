"""独立授权模块：设备扫描、远程运维、授权生成与下发全部在本进程内完成。

不依赖其他系统（既不读外部接口，也不要求其他服务在线）。
运行：python app.py --port 5010
"""

import argparse
import json
import re
import secrets
import socket
import threading
import time
import urllib.request
import webbrowser
from datetime import datetime
from difflib import SequenceMatcher
from pathlib import Path

from flask import Flask, jsonify, request, send_file, send_from_directory

import device_client as dc
from auth_core import build_auth_payload, create_auth_file
from device_import import parse_device_text, read_text_file

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
LICENSE_DIR = BASE_DIR / "licenses"
TEMPLATES_FILE = DATA_DIR / "templates.json"
LICENSES_FILE = DATA_DIR / "licenses.json"
DEVICES_FILE = DATA_DIR / "devices.json"

app = Flask(__name__, static_folder="static", static_url_path="/static")
app.config["JSON_AS_ASCII"] = False
app.config["SEND_FILE_MAX_AGE_DEFAULT"] = 0  # 静态资源不缓存，改完刷新即生效


# ---------------------------------------------------------------- 基础存储

def read_json(path: Path, default):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default


def write_json(path: Path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(path)


def load_algorithms() -> dict:
    return read_json(DATA_DIR / "algorithms.json", {})


def load_menus() -> list:
    return read_json(DATA_DIR / "menus.json", [])


def load_templates() -> list:
    return read_json(TEMPLATES_FILE, [])


def load_licenses() -> list:
    return read_json(LICENSES_FILE, [])


# ---------------------------------------------------------------- 设备台账

def load_devices() -> list:
    rows = read_json(DEVICES_FILE, [])
    return rows if isinstance(rows, list) else []


def save_devices(rows: list):
    write_json(DEVICES_FILE, rows)


def normalize_mac(value: str) -> str:
    return re.sub(r"[^0-9A-Fa-f]", "", value or "").upper()


def format_mac(value: str) -> str:
    """授权工具里的 MAC 统一为 AA:BB:CC:DD:EE:FF 形式。"""
    raw = normalize_mac(value)
    if len(raw) != 12:
        return raw
    return ":".join(raw[i:i + 2] for i in range(0, 12, 2))


def _row_from_info(info: dict, old: dict = None) -> dict:
    """把 SSH 读回的设备信息整理成台账行。"""
    old = old or {}
    now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    return {
        "ip": info.get("ip") or old.get("ip", ""),
        "sn": info.get("sn") or old.get("sn", ""),
        "mac": normalize_mac(info.get("mac1") or old.get("mac", "")),
        "chip": info.get("chip") or old.get("chip", ""),
        "model": old.get("model", ""),
        "note": old.get("note", ""),
        "hostname": info.get("hostname") or old.get("hostname", ""),
        "online": bool(info.get("online", True)),
        "deploy_status": "deployed" if info.get("deployed") else old.get("deploy_status", "pending"),
        "vendor": old.get("vendor", "演示厂商"),
        "first_seen_at": old.get("first_seen_at") or now,
        "updated_at": now,
    }


def merge_devices(incoming: list) -> list:
    """把扫描/刷新结果并进台账：同 IP 更新，其余保留。"""
    rows = load_devices()
    index = {row["ip"]: row for row in rows if row.get("ip")}
    for info in incoming:
        ip = info.get("ip")
        if not ip:
            continue
        index[ip] = _row_from_info(info, index.get(ip))
    merged = sorted(
        index.values(),
        key=lambda row: tuple(int(p) for p in row["ip"].split(".")) if re.fullmatch(r"\d+(\.\d+){3}", row.get("ip", "")) else (999,),
    )
    save_devices(merged)
    return merged


def device_counts(rows: list) -> dict:
    deployed = sum(1 for row in rows if row.get("deploy_status") == "deployed")
    return {"deployed": deployed, "pending": len(rows) - deployed, "total": len(rows)}


# ---------------------------------------------------------------- 扫描状态

_SCAN = {
    "running": False, "total": 0, "done": 0, "found": 0, "ready": 0, "skipped": 0,
    "message": "", "error": "", "started_at": 0, "finished_at": 0, "devices": [], "cidr": "",
}
_CANCEL = {"flag": False}
_SCAN_LOCK = threading.Lock()


def _scan_worker(cidr: str):
    def progress(state):
        with _SCAN_LOCK:
            _SCAN.update({k: state.get(k) for k in ("total", "done", "found", "message") if k in state})

    try:
        result = dc.scan(cidr, progress=progress, cancel=lambda: _CANCEL["flag"])
        devices = result.get("devices", [])
        if devices:
            merge_devices(devices)
        with _SCAN_LOCK:
            _SCAN.update(
                running=False,
                total=result.get("total", 0),
                done=result.get("done", 0),
                found=result.get("found", 0),
                ready=len(devices),
                skipped=result.get("skipped", 0),
                message=result.get("message", "扫描完成"),
                devices=devices,
                finished_at=time.time(),
            )
    except Exception as exc:  # noqa: BLE001
        with _SCAN_LOCK:
            _SCAN.update(running=False, error=f"扫描失败：{exc}", message="扫描失败", finished_at=time.time())


# ---------------------------------------------------------------- 本地文件解析

def _entries_from_bin(blob: bytes) -> list:
    """设备信息文件（.bin，演示加密格式）：解出 {sn, mac1, mac2, model} 的设备列表。"""
    rows = []
    for item in dc.parse_devinfo_blob(blob):
        mac1 = format_mac(item.get("mac1", ""))
        rows.append(
            {
                "ip": "",
                "sn": str(item.get("sn") or "").strip(),
                "mac1": mac1,
                "mac2": format_mac(item.get("mac2", "")),
                "chip": "",
                "model": str(item.get("model") or "").strip(),
                "note": "",
                "found_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
                "online": None,
            }
        )
    return rows


def parse_device_bytes(name: str, blob: bytes) -> dict:
    """按文件类型解析设备信息：.bin 走 RSA 解密，其余按文本解析。"""
    suffix = Path(name or "").suffix.lower()
    if suffix in (".bin", ".dat") and blob[:1] != b"{":
        try:
            entries = _entries_from_bin(blob)
            if entries:
                return {"filename": name, "format": "设备信息 BIN", "entries": entries}
        except Exception as exc:  # noqa: BLE001
            raise ValueError(f"BIN 解密失败（{exc}）")
    for enc in ("utf-8-sig", "gbk", "utf-8"):
        try:
            text = blob.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    else:
        text = blob.decode("utf-8", "replace")
    return parse_device_text(text, name)


# ---------------------------------------------------------------- 接口：健康与设置

@app.get("/api/health")
def health():
    with _SCAN_LOCK:
        scan = {"running": _SCAN["running"], "message": _SCAN["message"]}
    return jsonify({"ok": True, "time": datetime.now().isoformat(timespec="seconds"), "scan": scan})


@app.get("/api/config")
def config():
    settings = dc.load_settings()
    return jsonify(
        {
            "defaults": {"expiry": "2099-12-31", "channels": 16, "videos": 8},
            "settings": {
                "ssh_users": settings.get("ssh_users", []),
                "ssh_passwords": settings.get("ssh_passwords", []),
                "ssh_port": settings.get("ssh_port", 22),
                "scan_cidr": settings.get("scan_cidr", ""),
                "license_dest": settings.get("license_dest", "demo/license.bin"),
            },
        }
    )


@app.get("/api/settings")
def get_settings():
    settings = dc.load_settings()
    return jsonify(
        {
            "ok": True,
            "ssh_users": settings.get("ssh_users", []),
            "ssh_passwords": settings.get("ssh_passwords", []),
            "ssh_port": settings.get("ssh_port", 22),
            "scan_cidr": settings.get("scan_cidr", ""),
            "license_dest": settings.get("license_dest", "demo/license.bin"),
            "interfaces": dc.local_interfaces(),
        }
    )


@app.post("/api/settings")
def update_settings():
    body = request.get_json(silent=True) or {}
    patch = {}
    if "ssh_users" in body:
        users = [str(u).strip() for u in re.split(r"[,，\s]+", str(body.get("ssh_users") or "")) if str(u).strip()]
        if users:
            patch["ssh_users"] = users
    if "ssh_passwords" in body:
        pwds = [p.strip() for p in str(body.get("ssh_passwords") or "").split(",") if p.strip()]
        if pwds:
            patch["ssh_passwords"] = pwds
    if "ssh_port" in body:
        patch["ssh_port"] = int(re.sub(r"\D", "", str(body.get("ssh_port") or 22)) or 22)
    if "scan_cidr" in body:
        patch["scan_cidr"] = str(body.get("scan_cidr") or "").strip()
    if "license_dest" in body:
        patch["license_dest"] = str(body.get("license_dest") or "").strip()
    settings = dc.save_settings(patch)
    dc._GOOD_CREDS.clear()
    return jsonify({"ok": True, "settings": {k: settings[k] for k in ("ssh_users", "ssh_port", "scan_cidr", "license_dest")}})


@app.get("/api/interfaces")
def interfaces():
    nets = dc.local_interfaces()
    return jsonify({"ok": True, "interfaces": nets, "targets": dc.resolve_targets("")})


# ---------------------------------------------------------------- 接口：设备

@app.get("/api/devices")
def devices():
    rows = load_devices()
    return jsonify({"ok": True, "devices": rows, "counts": device_counts(rows), "source": "local"})


@app.post("/api/scan/start")
def scan_start():
    with _SCAN_LOCK:
        if _SCAN["running"]:
            return jsonify({"ok": False, "error": "扫描正在进行中"}), 409
    body = request.get_json(silent=True) or {}
    cidr = str(body.get("cidr") or "").strip()
    if not dc.resolve_targets(cidr):
        return jsonify({"ok": False, "error": "没有可扫描的网段，请先填写 IP 范围或选择网卡"}), 400
    _CANCEL["flag"] = False
    with _SCAN_LOCK:
        _SCAN.update(
            running=True, total=0, done=0, found=0, ready=0, skipped=0,
            message="正在准备扫描", error="", started_at=time.time(), finished_at=0,
            devices=[], cidr=cidr,
        )
    threading.Thread(target=_scan_worker, args=(cidr,), daemon=True).start()
    return jsonify({"ok": True})


@app.post("/api/scan/cancel")
def scan_cancel():
    _CANCEL["flag"] = True
    return jsonify({"ok": True})


@app.get("/api/scan/status")
def scan_status():
    with _SCAN_LOCK:
        state = dict(_SCAN)
    return jsonify(
        {
            "ok": True,
            "running": state["running"],
            "error": state.get("error") or "",
            "message": state.get("message", ""),
            "progress": {"total": state["total"], "done": state["done"], "found": state["found"]},
            "result": {
                "matched": state.get("ready", 0),
                "skipped": state.get("skipped", 0),
                "devices": state.get("devices", []),
                "networks": [state.get("cidr", "")],
            },
        }
    )


def _read_many(ips: list, workers: int = 8) -> tuple:
    """并发按 IP 读设备信息，返回 (成功列表, 失败列表)。"""
    import concurrent.futures

    settings = dc.load_settings()
    rows, errors = [], []
    if not ips:
        return rows, errors

    def worker(ip):
        if not re.fullmatch(r"\d{1,3}(\.\d{1,3}){3}", ip):
            return {"ip": ip, "ok": False, "error": "IP 格式不正确"}
        info = dc.read_device_info(ip, settings)
        if not info.get("ok"):
            info["error"] = info.get("error") or "读取设备信息失败（SSH 不通或账号密码不对）"
        return info

    with concurrent.futures.ThreadPoolExecutor(max_workers=min(workers, max(1, len(ips)))) as pool:
        for info in pool.map(worker, ips):
            if info.get("ok"):
                rows.append(info)
            else:
                errors.append({"ip": info.get("ip"), "error": info.get("error")})
    return rows, errors


def _export_rows(infos: list) -> list:
    out = []
    for info in infos:
        out.append(
            {
                "ip": info.get("ip", ""),
                "sn": info.get("sn", ""),
                "mac1": format_mac(info.get("mac1", "")),
                "mac2": format_mac(info.get("mac2", "")),
                "chip": info.get("chip", ""),
                "vendor": "演示厂商",
                "note": "",
                "found_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
                "online": True,
                "source": "SSH 读取",
            }
        )
    return out


@app.post("/api/devices/export")
def export_devices():
    body = request.get_json(silent=True) or {}
    ips = [str(ip).strip() for ip in body.get("ips", []) if str(ip).strip()]
    if not ips:
        return jsonify({"ok": False, "error": "请先选择或输入设备 IP"}), 400
    infos, errors = _read_many(ips)
    if infos:
        merge_devices(infos)
    return jsonify({"ok": True, "rows": _export_rows(infos), "errors": errors})


@app.post("/api/devices/refresh")
def refresh_devices():
    """重新读一遍台账里所有设备（或指定 IP）的 SN/MAC/芯片/在线状态。"""
    body = request.get_json(silent=True) or {}
    ips = [str(ip).strip() for ip in body.get("ips", []) if str(ip).strip()]
    if not ips:
        ips = [row["ip"] for row in load_devices() if row.get("ip")]
    if not ips:
        return jsonify({"ok": False, "error": "台账里还没有设备，先扫描或导入"}), 400
    infos, errors = _read_many(ips, workers=6)
    rows = load_devices()
    index = {row["ip"]: row for row in rows}
    for ip in ips:  # 没读到的标成离线，不删记录
        if ip in index and not any(info["ip"] == ip for info in infos):
            index[ip]["online"] = False
            index[ip]["updated_at"] = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    save_devices(list(index.values()))
    if infos:
        merge_devices(infos)
    rows = load_devices()
    return jsonify({"ok": True, "devices": rows, "counts": device_counts(rows), "errors": errors})


@app.get("/api/devices/chip-options")
def chip_options():
    chips = {row.get("chip") for row in load_devices() if row.get("chip")}
    base = ["SOC-A", "SOC-B", "SOC-C", "未知"]
    ordered = base + sorted(c for c in chips if c and c not in base)
    return jsonify({"ok": True, "chips": ordered})


@app.post("/api/devices/net/get")
def device_net_get():
    body = request.get_json(silent=True) or {}
    ip = str(body.get("ip") or "").strip()
    if not re.fullmatch(r"\d{1,3}(\.\d{1,3}){3}", ip):
        return jsonify({"ok": False, "error": "IP 格式不正确"}), 400
    result = dc.get_network(ip)
    return jsonify(result)


@app.post("/api/devices/net/set")
def device_net_set():
    body = request.get_json(silent=True) or {}
    ip = str(body.get("ip") or "").strip()
    if not re.fullmatch(r"\d{1,3}(\.\d{1,3}){3}", ip):
        return jsonify({"ok": False, "error": "IP 格式不正确"}), 400
    result = dc.set_network(ip, body)
    return jsonify(result)


@app.post("/api/devices/service")
def device_service():
    body = request.get_json(silent=True) or {}
    ip = str(body.get("ip") or "").strip()
    name = str(body.get("name") or "demo-agent").strip()
    if not re.fullmatch(r"\d{1,3}(\.\d{1,3}){3}", ip):
        return jsonify({"ok": False, "error": "IP 格式不正确"}), 400
    return jsonify(dc.restart_service(ip, name))


@app.post("/api/devices/device-json")
def device_json():
    """导出一份与授权工具兼容的设备信息 JSON。"""
    body = request.get_json(silent=True) or {}
    row = body.get("device") or {}
    if not row.get("sn") or not row.get("mac1"):
        return jsonify({"ok": False, "error": "设备缺少 SN 或 MAC"}), 400
    return jsonify({"ok": True, "json": {"sn": row["sn"], "mac1": row["mac1"], "mac2": row.get("mac2", "")}})


@app.post("/api/devices/parse-path")
def parse_device_path():
    body = request.get_json(silent=True) or {}
    raw_path = str(body.get("path", "")).strip().strip('"').strip("'")
    if not raw_path:
        return jsonify({"ok": False, "error": "请填写或选择本地文件路径"}), 400
    target = Path(raw_path).expanduser()
    if not target.exists():
        return jsonify({"ok": False, "error": f"文件不存在：{target}"}), 404
    if target.is_dir():
        return jsonify({"ok": False, "error": "这是一个文件夹，请选择具体文件"}), 400
    try:
        result = parse_device_bytes(target.name, target.read_bytes())
    except Exception as exc:  # noqa: BLE001
        return jsonify({"ok": False, "error": f"解析失败：{exc}"}), 400
    if not result["entries"]:
        return jsonify({"ok": False, "error": "文件里没有识别到设备信息（需要包含 IP / MAC / SN 中至少一个）"}), 400
    return jsonify({"ok": True, "path": str(target), **result})


@app.post("/api/devices/parse-upload")
def parse_device_upload():
    upload = request.files.get("file")
    if upload is None or not upload.filename:
        return jsonify({"ok": False, "error": "没有收到文件"}), 400
    try:
        result = parse_device_bytes(upload.filename, upload.read())
    except Exception as exc:  # noqa: BLE001
        return jsonify({"ok": False, "error": f"解析失败：{exc}"}), 400
    if not result["entries"]:
        return jsonify({"ok": False, "error": "文件里没有识别到设备信息（需要包含 IP / MAC / SN 中至少一个）"}), 400
    return jsonify({"ok": True, **result})



# ---------------------------------------------------------------- 算法

_ALGO_SUFFIXES = ("监测", "检测", "识别", "预警", "分析")


def _squash(text: str) -> str:
    """去掉空格、连字符、下划线，统一小写，便于比较。"""
    return re.sub(r"[\s\-_·．.]+", "", str(text)).lower()


def algorithm_score(token: str, key: str, desc: str) -> float:
    """0~1 的匹配分：越靠前说明越「像同一个算法」。"""
    token_s, key_s, desc_s = _squash(token), _squash(key), _squash(desc)
    if not token_s:
        return 0.0
    if token_s == desc_s or token_s == key_s:
        return 1.0
    # 只差「监测 / 识别」这类后缀，视为基本一致
    for suffix in _ALGO_SUFFIXES:
        if desc_s == token_s + suffix:
            return 0.97
        if token_s == desc_s + suffix:
            return 0.96
    # 一方是另一方的前缀：安全帽 → 安全帽佩戴检测
    if desc_s.startswith(token_s) or token_s.startswith(desc_s):
        short, long_ = min(len(token_s), len(desc_s)), max(len(token_s), len(desc_s))
        if short >= 2:
            return 0.90 + 0.06 * (short / long_)
    # 包含关系：越线 出现在「人员越线检测」里
    if (len(token_s) >= 2 and token_s in desc_s) or (len(desc_s) >= 2 and desc_s in token_s):
        return 0.86
    return SequenceMatcher(None, token_s, desc_s).ratio() * 0.85


def _suggestions(token: str, catalog: list, limit: int = 3) -> list:
    """没达到匹配线时，也给几条最像的候选，方便用户纠正错字。"""
    token_s = _squash(token)
    scored = []
    for item in catalog:
        desc_s = _squash(item["desc"])
        ratio = SequenceMatcher(None, token_s, desc_s).ratio()
        prefix = 0
        while prefix < min(len(token_s), len(desc_s)) and token_s[prefix] == desc_s[prefix]:
            prefix += 1
        # 前缀权重高，长度只作微弱加权：同样像时优先更具体的算法（安全帽佩戴检测 优于 安全帽检测）
        weight = ratio + prefix / max(len(token_s), 1) * 1.2 + len(desc_s) * 0.05
        scored.append((weight, ratio, item))
    scored.sort(key=lambda triple: triple[0], reverse=True)
    return [{**item, "score": 0.0, "ratio": round(ratio, 3)} for _, ratio, item in scored[:limit]]


@app.post("/api/algorithms/parse")
def parse_algorithms():
    text = (request.get_json(silent=True) or {}).get("text", "")
    tokens = [token.strip() for token in re.split(r"[,，;；\n\r\t]+", text) if token.strip()]
    if not tokens:
        return jsonify({"ok": True, "matched": [], "ambiguous": [], "unmatched": []})

    algorithms = load_algorithms()
    matched, ambiguous, unmatched = [], [], []
    catalog = [{"key": key, "desc": desc} for key, desc in algorithms.items()]
    used = {}  # algorithm key -> 已占用它的原始名称

    for token in tokens:
        scored = []
        for item in catalog:
            score = algorithm_score(token, item["key"], item["desc"])
            if score >= 0.6:
                scored.append({**item, "score": round(score, 3)})
        scored.sort(key=lambda item: item["score"], reverse=True)

        if not scored:
            # 一条都不到线：给出最像的几条，让用户判断是不是打错字了
            suggestions = _suggestions(token, catalog)
            best_ratio = suggestions[0]["ratio"] if suggestions else 0.0
            if best_ratio >= 0.5:
                # 长得足够像，按「疑似打错字」让用户确认，而不是直接丢掉
                ambiguous.append({"token": token, "reason": "fuzzy", "candidates": suggestions})
            else:
                unmatched.append({"token": token, "suggestions": suggestions})
            continue

        best = scored[0]
        close = [c for c in scored if best["score"] - c["score"] < 0.05]

        # best 已经被前面的名称占用，不能悄悄丢掉，必须询问
        if best["key"] in used:
            pool = scored[:5] + [c for c in _suggestions(token, catalog) if c["key"] not in {s["key"] for s in scored[:5]}]
            ambiguous.append({
                "token": token,
                "reason": "conflict",
                "conflict_with": used[best["key"]],
                "candidates": [{**c, "used": c["key"] in used} for c in pool],
            })
            continue

        # 只是差个「监测/识别」后缀或完全一致：直接认定，不再打扰用户
        if best["score"] >= 0.96:
            used[best["key"]] = token
            matched.append({"token": token, **best})
            continue

        # 相似候选挤在一起，或者整体把握不大：交给用户确认
        if len(close) > 1:
            ambiguous.append({"token": token, "reason": "similar", "candidates": close[:6]})
            continue
        if best["score"] < 0.90:
            pool = scored[:4] + [c for c in _suggestions(token, catalog) if c["key"] not in {s["key"] for s in scored[:4]}]
            ambiguous.append({
                "token": token,
                "reason": "fuzzy",
                "candidates": [{**c, "used": c["key"] in used} for c in pool[:5]],
            })
            continue

        used[best["key"]] = token
        matched.append({"token": token, **best})

    return jsonify({
        "ok": True,
        "total": len(tokens),
        "matched": matched,
        "ambiguous": ambiguous,
        "unmatched": unmatched,
    })


@app.get("/api/algorithms")
def algorithms():
    items = [{"key": key, "desc": desc} for key, desc in load_algorithms().items()]
    return jsonify({"ok": True, "algorithms": items})


@app.post("/api/algorithms")
def create_algorithm():
    """新增算法。支持单条 {key, desc} 与批量 {items: [{key, desc}]}。"""
    body = request.get_json(silent=True) or {}
    batch = body.get("items")
    single = batch is None
    if single:
        raw_items = [{"key": body.get("key", ""), "desc": body.get("desc", "")}]
    elif isinstance(batch, list):
        raw_items = batch
    else:
        return jsonify({"ok": False, "error": "items 必须是数组"}), 400
    if not raw_items:
        return jsonify({"ok": False, "error": "请至少填写一个算法"}), 400

    catalog = load_algorithms()
    added, failed = [], []
    for item in raw_items:
        if not isinstance(item, dict):
            failed.append({"key": "", "desc": "", "error": "数据格式错误"})
            continue
        key = str(item.get("key", "")).strip()
        desc = str(item.get("desc", "")).strip()
        if not key:
            failed.append({"key": key, "desc": desc, "error": "英文标识不能为空"})
            continue
        if not desc:
            failed.append({"key": key, "desc": desc, "error": "中文描述不能为空"})
            continue
        if not re.fullmatch(r"[A-Za-z0-9_.\-]{1,64}", key):
            failed.append({"key": key, "desc": desc, "error": "英文标识只能用字母、数字、下划线、点或短横线"})
            continue
        if key in catalog:
            failed.append({"key": key, "desc": desc, "error": f"算法标识「{key}」已存在"})
            continue
        if any(desc == value for value in catalog.values()):
            failed.append({"key": key, "desc": desc, "error": f"算法名称「{desc}」已存在"})
            continue
        catalog[key] = desc
        added.append({"key": key, "desc": desc})

    if added:
        write_json(DATA_DIR / "algorithms.json", catalog)

    if single:
        if failed:
            error = failed[0]["error"]
            return jsonify({"ok": False, "error": error}), (409 if "已存在" in error else 400)
        return jsonify({"ok": True, "algorithm": added[0], "total": len(catalog)})

    return jsonify({
        "ok": True,
        "algorithms": added,
        "failed": failed,
        "total": len(catalog),
    })


@app.delete("/api/algorithms")
def delete_algorithms():
    body = request.get_json(silent=True) or {}
    keys = [str(key) for key in body.get("keys", [])]
    catalog = load_algorithms()
    removed = [key for key in keys if key in catalog]
    for key in removed:
        catalog.pop(key, None)
    write_json(DATA_DIR / "algorithms.json", catalog)
    return jsonify({"ok": True, "removed": removed})


# ---------------------------------------------------------------- 算法模板

@app.get("/api/templates")
def templates():
    return jsonify({"ok": True, "templates": load_templates()})


@app.post("/api/templates")
def save_template():
    body = request.get_json(silent=True) or {}
    name = str(body.get("name", "")).strip()
    keys = [str(k) for k in body.get("keys", [])]
    if not name:
        return jsonify({"ok": False, "error": "模板名称不能为空"}), 400
    if not keys:
        return jsonify({"ok": False, "error": "模板至少包含一个算法"}), 400
    rows = load_templates()
    if any(row["name"] == name for row in rows):
        return jsonify({"ok": False, "error": "模板名称已存在"}), 409
    row = {
        "id": secrets.token_hex(4),
        "name": name,
        "keys": keys,
        "created_at": datetime.now().isoformat(timespec="seconds"),
        "updated_at": datetime.now().isoformat(timespec="seconds"),
    }
    rows.append(row)
    write_json(TEMPLATES_FILE, rows)
    return jsonify({"ok": True, "template": row})


@app.put("/api/templates/<template_id>")
def update_template(template_id):
    body = request.get_json(silent=True) or {}
    name = str(body.get("name", "")).strip()
    rows = load_templates()
    row = next((item for item in rows if item["id"] == template_id), None)
    if not row:
        return jsonify({"ok": False, "error": "模板不存在"}), 404
    if name and name != row["name"]:
        if any(item["name"] == name for item in rows):
            return jsonify({"ok": False, "error": "模板名称已存在"}), 409
        row["name"] = name
    if "keys" in body:
        row["keys"] = [str(k) for k in body["keys"]]
    row["updated_at"] = datetime.now().isoformat(timespec="seconds")
    write_json(TEMPLATES_FILE, rows)
    return jsonify({"ok": True, "template": row})


@app.delete("/api/templates/<template_id>")
def delete_template(template_id):
    rows = load_templates()
    kept = [item for item in rows if item["id"] != template_id]
    if len(kept) == len(rows):
        return jsonify({"ok": False, "error": "模板不存在"}), 404
    write_json(TEMPLATES_FILE, kept)
    return jsonify({"ok": True})


# ---------------------------------------------------------------- 界面模块（只读）

@app.get("/api/menus")
def menus():
    return jsonify({"ok": True, "menus": load_menus()})


@app.post("/api/menus")
def save_menus():
    """保存界面模块开关：body {selected: [key, ...]}，写进 menus.json 的 Selected。"""
    body = request.get_json(silent=True) or {}
    selected = body.get("selected")
    if not isinstance(selected, list):
        return jsonify({"ok": False, "error": "selected 必须是数组"}), 400
    wanted = {str(key) for key in selected}

    catalog = load_menus()
    known = {str(item.get("Key")) for item in catalog}
    unknown = sorted(wanted - known)
    if unknown:
        return jsonify({"ok": False, "error": f"未知界面模块：{', '.join(unknown)}"}), 400

    for item in catalog:
        item["Selected"] = str(item.get("Key")) in wanted
    write_json(DATA_DIR / "menus.json", catalog)
    return jsonify({
        "ok": True,
        "menus": catalog,
        "enabled": [item["Key"] for item in catalog if item.get("Selected")],
    })


# ---------------------------------------------------------------- 授权生成与下发

@app.get("/api/licenses")
def licenses():
    rows = load_licenses()
    return jsonify({"ok": True, "licenses": list(reversed(rows))})


@app.post("/api/licenses/generate")
def generate_license():
    body = request.get_json(silent=True) or {}
    devices = body.get("devices") or []
    algorithm_keys = [str(k) for k in body.get("algorithm_keys", [])]
    expiry = str(body.get("expiry", "")).strip()
    channels = body.get("channels", 16)
    videos = body.get("videos", 8)

    if not devices:
        return jsonify({"ok": False, "error": "请至少选择一台设备"}), 400
    if not algorithm_keys:
        return jsonify({"ok": False, "error": "请至少授权一个算法"}), 400
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", expiry):
        return jsonify({"ok": False, "error": "授权期限格式应为 YYYY-MM-DD"}), 400

    serials = []
    clean_devices = []
    for device in devices:
        sn = str(device.get("sn", "")).strip()
        mac1 = format_mac(device.get("mac1") or device.get("mac"))
        mac2 = format_mac(device.get("mac2"))
        if not sn or not mac1:
            return jsonify({"ok": False, "error": "设备信息缺少 SN 或 MAC"}), 400
        serials.append(f"{sn}+{mac1}+{mac2}")
        clean_devices.append({"ip": device.get("ip", ""), "sn": sn, "mac1": mac1, "mac2": mac2})

    known = load_algorithms()
    unknown = [key for key in algorithm_keys if key not in known]
    if unknown:
        return jsonify({"ok": False, "error": f"未知算法：{', '.join(unknown)}"}), 400

    menu_keys = [item["Key"] for item in load_menus() if item.get("Selected")]
    payload = build_auth_payload(serials, expiry, channels, videos, menu_keys, algorithm_keys)
    bundle = create_auth_file(payload)

    LICENSE_DIR.mkdir(parents=True, exist_ok=True)
    target = LICENSE_DIR / bundle["filename"]
    target.write_bytes(bundle["bytes"])

    record = {
        "id": secrets.token_hex(6),
        "filename": bundle["filename"],
        "created_at": datetime.now().isoformat(timespec="seconds"),
        "expiry": expiry,
        "channels": int(channels),
        "videos": int(videos),
        "piece_count": bundle["piece_count"],
        "algorithm_keys": algorithm_keys,
        "devices": clean_devices,
        "serials": serials,
        "payload": payload,
        "size": len(bundle["bytes"]),
    }
    rows = load_licenses()
    rows.append(record)
    write_json(LICENSES_FILE, rows)

    return jsonify(
        {
            "ok": True,
            "license": record,
            "download_url": f"/api/licenses/{record['id']}/download",
        }
    )


@app.get("/api/licenses/<license_id>/download")
def download_license(license_id):
    record = next((row for row in load_licenses() if row["id"] == license_id), None)
    if not record:
        return jsonify({"ok": False, "error": "授权记录不存在"}), 404
    path = LICENSE_DIR / record["filename"]
    if not path.exists():
        return jsonify({"ok": False, "error": "授权文件已丢失"}), 404
    return send_file(path, as_attachment=True, download_name=record["filename"])


@app.post("/api/licenses/push")
def push_license():
    body = request.get_json(silent=True) or {}
    license_id = str(body.get("license_id", "")).strip()
    ips = [str(ip).strip() for ip in body.get("ips", []) if str(ip).strip()]
    if not license_id or not ips:
        return jsonify({"ok": False, "error": "缺少授权文件或目标设备"}), 400

    record = next((row for row in load_licenses() if row["id"] == license_id), None)
    if not record:
        return jsonify({"ok": False, "error": "授权记录不存在"}), 404
    path = LICENSE_DIR / record["filename"]
    if not path.exists():
        return jsonify({"ok": False, "error": "授权文件已丢失"}), 404

    import concurrent.futures

    data = path.read_bytes()
    dest = str(body.get("dest_path") or "").strip()

    def worker(ip):
        if not re.fullmatch(r"\d{1,3}(\.\d{1,3}){3}", ip):
            return {"ip": ip, "ok": False, "error": "IP 格式不正确"}
        return dc.push_license(ip, record["filename"], data, dest)

    with concurrent.futures.ThreadPoolExecutor(max_workers=min(8, max(1, len(ips)))) as pool:
        results = list(pool.map(worker, ips))

    return jsonify({"ok": True, "results": results})


# ---------------------------------------------------------------- 页面

@app.get("/")
def index():
    return send_from_directory(app.static_folder, "index.html")


@app.after_request
def add_headers(response):
    if request.path.startswith("/api/"):
        response.headers["Access-Control-Allow-Origin"] = "*"
        response.headers["Cache-Control"] = "no-store"
    return response


def _port_busy(port, host="127.0.0.1"):
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.settimeout(0.35)
        return s.connect_ex((host, port)) == 0


def _is_our_service(port):
    """端口上跑的如果就是本模块（/api/health 返回 ok），视为已在运行。"""
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=1.0) as r:
            return bool(json.loads(r.read().decode("utf-8")).get("ok"))
    except Exception:
        return False


def _open_browser_later(url, delay=1.2):
    def run():
        time.sleep(delay)
        try:
            webbrowser.open(url)
        except Exception:
            pass

    threading.Thread(target=run, daemon=True).start()


def main():
    parser = argparse.ArgumentParser(description="独立授权模块（本地运行）")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=5010)
    parser.add_argument("--no-browser", action="store_true", help="启动后不自动打开浏览器")
    args = parser.parse_args()

    port = args.port
    if _port_busy(port):
        if _is_our_service(port):
            url = f"http://127.0.0.1:{port}"
            print(f"授权模块已经在运行：{url}")
            print("无需重复启动，已为你打开页面。要重启请先关闭原来的窗口。")
            if not args.no_browser:
                webbrowser.open(url)
            return
        # 被别的程序占用，自动顺延端口，避免直接崩掉
        for candidate in range(port + 1, port + 11):
            if not _port_busy(candidate):
                print(f"端口 {port} 已被占用，改用 {candidate}")
                port = candidate
                break
        else:
            print(f"端口 {port}~{port + 10} 都被占用，请用 --port 换一个")
            return

    url = f"http://127.0.0.1:{port}"
    print(f"授权模块: {url}")
    print(f"局域网访问: http://<本机IP>:{port}")
    print("设备扫描/远程操作: 本进程内完成")
    if not args.no_browser:
        _open_browser_later(url)

    try:
        app.run(host=args.host, port=port, debug=False, threaded=True)
    except OSError as exc:
        print(f"启动失败：{exc}")
        print("如果提示端口被占用，请关闭已运行的窗口，或用 --port 5011 指定别的端口。")


if __name__ == "__main__":
    main()

