"""Portfolio-only authorization demo. Emits a clearly non-production JSON sample."""
import io, json, time
from datetime import datetime, timezone

def build_auth_payload(device_sns, expiry_date, channels, videos, menu_keys, algorithm_keys):
    return {"demo_only": True, "format": "portfolio-demo-v1", "devices": list(device_sns), "expires": expiry_date, "limits": {"channels": int(channels), "videos": int(videos)}, "menus": list(menu_keys), "features": list(algorithm_keys)}

def create_auth_file(payload: dict) -> dict:
    safe = dict(payload)
    safe["demo_only"] = True
    safe["format"] = "portfolio-demo-v1"
    raw = (json.dumps(safe, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    return {"bytes": raw, "filename": "demo-authorization.json", "piece_count": 0, "payload_json": raw.decode("utf-8")}
