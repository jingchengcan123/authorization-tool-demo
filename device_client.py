"""Non-networking mock adapter for the public portfolio demo.
All device, SSH, upload, network configuration and restart operations are simulated.
"""
import json
from pathlib import Path
BASE_DIR=Path(__file__).resolve().parent
DATA_DIR=BASE_DIR/'data'
SETTINGS_FILE=DATA_DIR/'settings.json'
_GOOD_CREDS={}
DEFAULT_SETTINGS={"ssh_users":[],"ssh_passwords":[],"ssh_port":22,"scan_cidr":"","probe_ports":[],"license_dest":""}
def load_settings():
    d=dict(DEFAULT_SETTINGS)
    try: d.update(json.loads(SETTINGS_FILE.read_text(encoding='utf-8')))
    except (OSError,ValueError): pass
    d['ssh_users']=[]; d['ssh_passwords']=[]
    return d
def save_settings(patch):
    d=load_settings(); d.update({k:v for k,v in patch.items() if k not in ('ssh_users','ssh_passwords')}); d['ssh_users']=[]; d['ssh_passwords']=[]
    DATA_DIR.mkdir(parents=True,exist_ok=True); SETTINGS_FILE.write_text(json.dumps(d,ensure_ascii=False,indent=2),encoding='utf-8'); return d
def local_interfaces(): return [{"ip":"192.0.2.10","net":"192.0.2.0/24","iface":"demo-interface"}]
def resolve_targets(cidr=''): return ['192.0.2.24','192.0.2.28']
def scan(cidr='',settings=None,progress=None,cancel=None):
    rows=[]
    try: rows=json.loads((DATA_DIR/'devices.json').read_text(encoding='utf-8'))
    except (OSError,ValueError): pass
    rows=[dict(x) for x in rows]
    if progress: progress({"total":len(rows),"done":len(rows),"found":len(rows),"message":"演示扫描完成（未发送网络请求）"})
    return {"devices":rows,"total":len(rows),"done":len(rows),"found":len(rows),"skipped":0,"message":"演示扫描完成（未发送网络请求）"}
def read_device_info(ip,settings=None): return {"ip":ip,"ok":False,"error":"公开演示版不会连接设备；请使用示例设备数据。"}
def parse_devinfo_blob(blob): return []
def push_license(ip,filename,data,dest_path='',timeout=0): return {"ip":ip,"ok":False,"error":"公开演示版不会向设备下发文件。"}
def get_network(ip,settings=None): return {"ip":ip,"ok":False,"error":"公开演示版不会读取或修改设备网络。"}
def set_network(ip,params,settings=None): return {"ip":ip,"ok":False,"error":"公开演示版不会读取或修改设备网络。"}
def restart_service(ip,name='',settings=None): return {"ip":ip,"ok":False,"error":"公开演示版不会重启设备或服务。"}
