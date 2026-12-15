const S = {
  config: {},
  devices: [],
  algorithms: [],
  menus: [],
  templates: [],
  authorized: new Map(),
  checked: new Set(),
  rightChecked: new Set(),
  algoFilter: [],
  authFilter: [],
  pastedLeft: false, // 上一次输入来自「粘贴多名称」，只有这种情况回车才做批量勾选
  matchGroups: [],
  delFilter: "",
  tplPicker: { id: null, checked: new Set() },
  exported: new Map(),
  picked: new Set(),
  pushIps: new Set(),
  license: null,
  licenses: [],
  devPage: 1,
  devPageSize: 7,
  pendingFile: null,
  scanRunning: false,
  netIp: "",
};

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[ch]));
}

// 接口前缀自动识别：独立部署在 / 时为空；被嵌到 /auth/ 这类子路径时自动带上，
// 也可以在页面里先定义 window.AUTH_API_BASE = "/auth" 手动指定。
const API_BASE = (() => {
  if (typeof window !== "undefined" && typeof window.AUTH_API_BASE === "string") {
    return window.AUTH_API_BASE.replace(/\/+$/, "");
  }
  const dir = location.pathname.replace(/[^/]*$/, "").replace(/\/+$/, "");
  return dir;
})();

async function api(path, options = {}) {
  const opts = { ...options, headers: { "Content-Type": "application/json", ...(options.headers || {}) } };
  if (opts.body && typeof opts.body !== "string") opts.body = JSON.stringify(opts.body);
  const res = await fetch(API_BASE + path, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) throw new Error(data.error || `请求失败 (${res.status})`);
  return data;
}

function toast(message, type = "") {
  const node = document.createElement("div");
  node.className = `toast ${type}`;
  node.textContent = message;
  $("#toast-wrap").appendChild(node);
  setTimeout(() => node.remove(), 3200);
}

function switchTab(name) {
  $$(".tab").forEach((tab) => tab.classList.toggle("is-on", tab.dataset.tab === name));
  $$(".panel").forEach((panel) => panel.classList.toggle("is-on", panel.id === `panel-${name}`));
  if (name === "auth") renderAuth();
}

function openModal(id) { $(`#${id}`).hidden = false; }
function closeModal(id) { $(`#${id}`).hidden = true; }

/* ------------------------------------------------------------ 设备 */

function loadDevices() {
  api("/api/devices").then((data) => {
    S.devices = data.devices || [];
    const pill = $("#workbench-pill");
    if (!S.scanRunning) {
      pill.textContent = S.devices.length ? `本机台账 · ${S.devices.length} 台` : "本机扫描 · 未开始";
      pill.classList.remove("is-bad");
    }
    const counts = data.counts || {};
    $("#device-count-hint").textContent = S.devices.length
      ? `台账 ${counts.total || S.devices.length} 台 · 已部署 ${counts.deployed || 0} 台 · 待部署 ${counts.pending || 0} 台`
      : "还没有设备，先扫描或导入";
    if (!S.exported.size && S.devices.length) {
      S.devices.forEach((row) => putRow({
        ip: row.ip || "",
        sn: row.sn || "",
        mac1: formatMacText(row.mac),
        mac2: "",
        chip: row.chip || "",
        model: row.model || "",
        note: row.note || "",
        found_at: row.first_seen_at || row.updated_at || "",
        online: row.online,
        source: "本机扫描",
      }));
      saveExported();
      renderDevices();
    }
    renderDevicePicker();
    renderPushPicker();
    updateOpLabel();
  }).catch((err) => {
    $("#workbench-pill").textContent = "读取台账失败";
    $("#workbench-pill").classList.add("is-bad");
    $("#device-count-hint").textContent = err.message;
  });
}

function formatMacText(value) {
  const raw = normMac(value);
  if (raw.length !== 12) return raw;
  return raw.match(/.{2}/g).join(":");
}

function updateOpLabel() {
  const ip = currentOpIp();
  $("#remote-ops").hidden = !ip;
  $("#op-ip").textContent = ip || "—";
}

function renderDevicePicker() {
  $("#device-ip-list").innerHTML = S.devices
    .map((d) => `<option value="${esc(d.ip)}">${esc(d.sn ? `${d.sn} · ${d.chip || ""}` : d.ip)}</option>`)
    .join("");
  $("#device-chips").innerHTML = S.devices.map((d) => {
    const on = S.picked.has(d.ip) ? " is-on" : "";
    return `<button class="chip${on}" type="button" data-pick-ip="${esc(d.ip)}">${esc(d.ip)}${d.online === false ? " · 离线" : ""}</button>`;
  }).join("");
  const picked = $("#picked-hint");
  if (picked) picked.textContent = S.picked.size ? `已选 ${S.picked.size} 台` : "";
}

function saveAuthorized() {
  try {
    localStorage.setItem("auth.authorized", JSON.stringify(Array.from(S.authorized.keys())));
  } catch (err) { /* 忽略存储失败 */ }
}

function restoreAuthorized() {
  try {
    const keys = JSON.parse(localStorage.getItem("auth.authorized") || "[]");
    keys.forEach((key) => {
      const algo = S.algorithms.find((a) => a.key === key);
      if (algo) S.authorized.set(key, algo);
    });
  } catch (err) { /* 忽略损坏的缓存 */ }
}

function saveExported() {
  try {
    localStorage.setItem("auth.exported", JSON.stringify(Array.from(S.exported.values())));
  } catch (err) { /* 忽略存储失败 */ }
}

function restoreExported() {
  try {
    const rows = JSON.parse(localStorage.getItem("auth.exported") || "[]");
    rows.forEach((row) => {
      if (!row || (!row.ip && !row.mac1)) return;
      row.mac2 = "";
      row.key = rowKey(row);
      S.exported.set(row.key, row);
    });
  } catch (err) { /* 忽略损坏的缓存 */ }
}

function putRow(row) {
  row.mac2 = "";
  row.key = rowKey(row);
  if (!row.key) return null;
  S.exported.set(row.key, row);
  return row;
}

function normMac(value) {
  return String(value || "").replace(/[^0-9A-Fa-f]/g, "").toUpperCase();
}

function rowKey(row) {
  return row.key || row.ip || (row.mac1 ? `mac:${normMac(row.mac1)}` : "") || row.sn || "";
}

function deviceState(row) {
  if (!row.sn || !row.mac1) return `<span class="dot-pill is-warn">待补全</span>`;
  if (row.online === false) return `<span class="dot-pill is-off">离线</span>`;
  if (row.online === null) return `<span class="dot-pill">状态未知</span>`;
  return `<span class="dot-pill is-on">在线</span>`;
}

function deviceRowHtml(row) {
  const key = esc(rowKey(row));
  return `
    <tr>
      <td class="mono">${row.ip ? esc(row.ip) : `<span class="muted">未填 IP</span>`}</td>
      <td><input class="cell-input mono" data-sn="${key}" value="${esc(row.sn || "")}" placeholder="待补 SN" autocomplete="off"></td>
      <td class="mono">${esc(row.mac1 || "—")}</td>
      <td class="muted">${esc(row.chip || "未知")}</td>
      <td><input class="cell-input" data-note="${key}" value="${esc(row.note || "")}" placeholder="备注" autocomplete="off"></td>
      <td>${deviceState(row)}</td>
      <td class="muted mono nowrap">${esc(row.found_at || "—")}</td>
      <td class="col-action action-group">
        <button class="icon-btn" data-net-ip="${esc(row.ip || "")}" title="网络配置" type="button">
          <svg viewBox="0 0 18 18" fill="none" aria-hidden="true"><circle cx="9" cy="9" r="2.2"/><path d="M9 2.4v2.2M9 13.4v2.2M2.4 9h2.2M13.4 9h2.2M4.3 4.3l1.6 1.6M12.1 12.1l1.6 1.6M13.7 4.3l-1.6 1.6M5.9 12.1l-1.6 1.6"/></svg>
        </button>
        <button class="icon-btn" data-remove-device="${key}" title="移除" type="button">
          <svg viewBox="0 0 18 18" fill="none" aria-hidden="true"><path d="M4.6 4.6l8.8 8.8M13.4 4.6l-8.8 8.8"/></svg>
        </button>
      </td>
    </tr>`;
}

function updateDeviceHint() {
  const rows = Array.from(S.exported.values());
  const ready = rows.filter((row) => row.sn && row.mac1).length;
  $("#device-table-hint").textContent = rows.length
    ? `${rows.length} 台 · 可授权 ${ready} 台${ready < rows.length ? ` · 待补全 ${rows.length - ready} 台` : ""}`
    : "";
}

function renderDevices() {
  const rows = Array.from(S.exported.values());
  $("#device-empty").hidden = rows.length > 0;

  const size = S.devPageSize || 7;
  const total = rows.length;
  const pages = Math.max(1, Math.ceil(total / size));
  S.devPage = Math.min(Math.max(1, S.devPage), pages);
  const start = (S.devPage - 1) * size;
  const pageRows = rows.slice(start, start + size);

  $("#device-body").innerHTML = pageRows.map(deviceRowHtml).join("");
  $("#page-info").textContent = total ? `${start + 1}-${Math.min(start + size, total)}/${total}` : "0-0/0";
  $("#page-prev").disabled = S.devPage <= 1;
  $("#page-next").disabled = S.devPage >= pages;

  updateDeviceHint();
  renderAuth();
}

/* ---- 本地文件解析 ---- */

async function parseLocalFile() {
  const pathInput = $("#file-path");
  const button = $("#parse-file");
  const hint = $("#parse-result");
  const path = pathInput.value.trim();
  if (!path && !S.pendingFile) { toast("请先选择文件，或填写文件路径", "bad"); pathInput.focus(); return; }

  button.disabled = true;
  const label = button.textContent;
  button.textContent = "解析中…";
  hint.textContent = "";
  try {
    let data;
    if (S.pendingFile && (!path || path === S.pendingFile.name)) {
      const form = new FormData();
      form.append("file", S.pendingFile);
      const res = await fetch(`${API_BASE}/api/devices/parse-upload`, { method: "POST", body: form });
      data = await res.json().catch(() => ({}));
      if (!res.ok || data.ok === false) throw new Error(data.error || `解析失败 (${res.status})`);
    } else {
      data = await api("/api/devices/parse-path", { method: "POST", body: { path } });
    }
    const stat = mergeImport(data);
    hint.textContent = `${data.filename || path} · ${data.format}格式 · 读到 ${stat.total} 条：补充 ${stat.updated} 台、新增 ${stat.added} 台、未匹配 ${stat.skipped} 条`;
    toast(`解析完成，已合并 ${stat.updated + stat.added} 台设备信息`, "ok");
  } catch (err) {
    hint.textContent = err.message;
    toast(err.message, "bad");
  } finally {
    button.disabled = false;
    button.textContent = label;
  }
}

function mergeImport(data) {
  const entries = data.entries || [];
  const byMac = new Map();
  S.exported.forEach((row) => { if (row.mac1) byMac.set(normMac(row.mac1), row); });

  let updated = 0, added = 0, skipped = 0;
  entries.forEach((entry) => {
    const mac = normMac(entry.mac1);
    const hit = mac ? byMac.get(mac) : null;
    if (hit) {
      let touched = false;
      if (entry.model && entry.model !== hit.model) { hit.model = entry.model; touched = true; }
      if (entry.note && entry.note !== hit.note) { hit.note = entry.note; touched = true; }
      if (!hit.chip && (entry.chip || entry.chip_guess)) { hit.chip = entry.chip || entry.chip_guess; touched = true; }
      if (!hit.sn && entry.sn) { hit.sn = entry.sn; touched = true; }
      if (!hit.ip && entry.ip) { hit.ip = entry.ip; hit.key = rowKey(hit); touched = true; }
      if (!hit.found_at && entry.found_at) hit.found_at = entry.found_at;
      if (touched) updated += 1;
      return;
    }
    const key = entry.ip || (mac ? `mac:${mac}` : entry.sn);
    if (!key || S.exported.has(key)) { skipped += 1; return; }
    putRow({
      ip: entry.ip || "",
      sn: entry.sn || "",
      mac1: entry.mac1 || "",
      mac2: "",
      chip: entry.chip || entry.chip_guess || "",
      model: entry.model || "",
      note: entry.note || "",
      found_at: entry.found_at || "",
      online: entry.ip ? true : null,
      source: data.filename || "本地文件",
    });
    added += 1;
  });

  saveExported();
  renderDevices();
  renderPushPicker();
  return { total: entries.length, updated, added, skipped };
}

function splitIps(text) {
  return String(text || "").split(/[,，、;；\s]+/).map((s) => s.trim()).filter(Boolean);
}

async function exportDevice() {
  const input = $("#device-ip-input");
  const ips = Array.from(new Set([...S.picked, ...splitIps(input.value)]));
  if (!ips.length) { toast("请先点选已扫描设备，或输入 IP"); return; }
  const button = $("#export-device");
  button.disabled = true;
  button.textContent = `导出中… (${ips.length})`;
  try {
    const data = await api("/api/devices/export", { method: "POST", body: { ips } });
    (data.rows || []).forEach((row) => putRow(row));
    (data.errors || []).forEach((err) => toast(`${err.ip}：${err.error}`, "bad"));
    if ((data.rows || []).length) {
      toast(`已导出 ${data.rows.length} 台设备信息`, "ok");
      input.value = "";
      S.picked.clear();
      renderDevicePicker();
    }
    saveExported();
    renderDevices();
    renderPushPicker();
  } catch (err) {
    toast(err.message, "bad");
  } finally {
    button.disabled = false;
    button.textContent = "导出设备信息";
  }
}


let scanTimer = null;

async function startScan() {
  if (scanTimer) return;
  const cidr = $("#scan-cidr").value.trim();
  const button = $("#start-scan");
  const cancel = $("#scan-cancel");
  const status = $("#scan-status");
  button.disabled = true;
  button.textContent = "扫描中…";
  cancel.hidden = false;
  status.textContent = "";
  S.scanRunning = true;
  try {
    const data = await api("/api/scan/start", { method: "POST", body: { cidr } });
    if (!data.ok) throw new Error(data.error || "启动扫描失败");
    scanTimer = setInterval(async () => {
      try {
        const result = await api("/api/scan/status");
        status.textContent = result.message || "正在扫描…";
        if (result.running) {
          const found = (result.progress && result.progress.found) || 0;
          $("#workbench-pill").textContent = `扫描中 · 已发现 ${found} 台`;
          return;
        }
        clearInterval(scanTimer);
        scanTimer = null;
        S.scanRunning = false;
        button.disabled = false;
        button.textContent = "开始扫描";
        cancel.hidden = true;
        if (result.error) {
          status.textContent = result.error;
          toast(result.error, "bad");
        } else {
          const res = result.result || {};
          status.textContent = `识别 ${res.matched || 0} 台 · 跳过 ${res.skipped || 0} 台`;
          toast(result.message || "扫描完成", "ok");
          loadDevices();
        }
      } catch (err) {
        clearInterval(scanTimer);
        scanTimer = null;
        S.scanRunning = false;
        button.disabled = false;
        button.textContent = "开始扫描";
        cancel.hidden = true;
        status.textContent = err.message;
      }
    }, 1200);
  } catch (err) {
    S.scanRunning = false;
    button.disabled = false;
    button.textContent = "开始扫描";
    cancel.hidden = true;
    status.textContent = err.message;
    toast(err.message, "bad");
  }
}

async function cancelScan() {
  try {
    await api("/api/scan/cancel", { method: "POST", body: {} });
    $("#scan-status").textContent = "正在取消…";
  } catch (err) {
    toast(err.message, "bad");
  }
}

/* ---- 扫描设置 ---- */

async function loadSettings() {
  try {
    const data = await api("/api/settings");
    $("#scan-cidr").value = data.scan_cidr || "";
    const select = $("#iface-select");
    const list = data.interfaces || [];
    select.innerHTML = list.length
      ? list.map((item) => `<option value="${esc(item.net)}">${esc(item.iface)} · ${esc(item.ip)} · ${esc(item.net)}</option>`).join("")
      : `<option value="">未检测到可用网卡</option>`;
    if (!data.scan_cidr && list.length) $("#scan-cidr").value = list[0].net;
    $("#iface-hint").textContent = list.length ? `本机 ${list.length} 块网卡` : "未找到可用网卡";
  } catch (err) {
    $("#iface-hint").textContent = err.message;
  }
}

function saveScanRange() {
  const cidr = $("#scan-cidr").value.trim();
  api("/api/settings", { method: "POST", body: { scan_cidr: cidr } })
    .then(() => toast(cidr ? `扫描范围已设为 ${cidr}` : "已保存", "ok"))
    .catch((err) => toast(err.message, "bad"));
}

/* ---- 远程操作 ---- */

function currentOpIp() {
  const first = Array.from(S.picked)[0];
  if (first) return first;
  const typed = splitIps($("#device-ip-input").value)[0];
  if (typed) return typed;
  const rows = Array.from(S.exported.values());
  return rows.length ? rows[0].ip : "";
}

async function refreshAllDevices() {
  const button = $("#refresh-devices");
  button.disabled = true;
  const label = button.textContent;
  button.textContent = "刷新中…";
  try {
    const data = await api("/api/devices/refresh", { method: "POST", body: {} });
    (data.devices || []).forEach((row) => {
      const hit = Array.from(S.exported.values()).find((item) => item.mac1 && normMac(item.mac1) === normMac(row.mac));
      if (hit) hit.online = row.online;
    });
    saveExported();
    renderDevices();
    toast(`台账已刷新${data.errors && data.errors.length ? `，${data.errors.length} 台未响应` : ""}`, "ok");
    loadDevices();
  } catch (err) {
    toast(err.message, "bad");
  } finally {
    button.disabled = false;
    button.textContent = label;
  }
}

async function runRemoteOp(op) {
  const ip = currentOpIp();
  if (!ip) { toast("先点选一台设备，或在上方填写 IP", "bad"); return; }
  if (op === "net-get") { openNetModal(ip); return; }
  if (op === "restart" || op === "reboot") {
    const text = op === "reboot" ? `重启设备 ${ip}？网络会中断 1-2 分钟` : `重启 ${ip} 的设备服务？`;
    if (!window.confirm(text)) return;
    try {
      const data = await api("/api/devices/service", { method: "POST", body: { ip, name: op === "reboot" ? "reboot" : "demo-agent" } });
      if (!data.ok) throw new Error(data.error || "操作失败");
      toast(data.output || "指令已下发", "ok");
    } catch (err) {
      toast(err.message, "bad");
    }
  }
}

async function openNetModal(ip) {
  if (!ip) { toast("这台设备还没有 IP", "bad"); return; }
  S.netIp = ip;
  $("#net-ip").textContent = ip;
  $("#net-current").textContent = "正在读取设备当前网络参数…";
  openModal("net-modal");
  try {
    const data = await api("/api/devices/net/get", { method: "POST", body: { ip } });
    if (!data.ok) throw new Error(data.error || "读取失败");
    const c = data.config || {};
    $("#net-current").textContent = `当前：${c.backend || "?"} · ${c.iface || "?"} · ${c.mode === "dhcp" ? "DHCP" : "静态"} · ${c.ip || "无地址"} · 网关 ${c.gateway || "无"} · DNS ${(c.dns || []).join(" ") || "无"}`;
    $("#net-iface").value = c.iface || "eth0";
    $("#net-mode").value = c.mode === "dhcp" ? "dhcp" : "static";
    $("#net-ipcidr").value = c.ip || "";
    $("#net-gateway").value = c.gateway || "";
    $("#net-dns").value = (c.dns || []).slice(0, 2).join(",");
  } catch (err) {
    $("#net-current").textContent = err.message;
  }
}

async function applyNetConfig() {
  const ip = S.netIp;
  if (!ip) return;
  const button = $("#net-apply");
  button.disabled = true;
  button.textContent = "应用中…";
  try {
    const data = await api("/api/devices/net/set", {
      method: "POST",
      body: {
        ip,
        mode: $("#net-mode").value,
        iface: $("#net-iface").value.trim(),
        ip_cidr: $("#net-ipcidr").value.trim(),
        gateway: $("#net-gateway").value.trim(),
        dns: $("#net-dns").value.trim(),
      },
    });
    if (!data.ok) throw new Error(data.error || "应用失败");
    toast(`已应用到 ${ip}`, "ok");
    closeModal("net-modal");
  } catch (err) {
    toast(err.message, "bad");
  } finally {
    button.disabled = false;
    button.textContent = "应用配置";
  }
}

/* ------------------------------------------------------------ 算法 */

/* 多个名称只按「英文逗号」分隔；兼容中文逗号、分号、换行。顿号不再作为分隔符。 */
const ALGO_SPLIT = /[,，;；\n\r]+/;

function splitAlgoNames(text) {
  const out = [];
  String(text || "").split(ALGO_SPLIT).forEach((raw) => {
    const name = raw.trim();
    if (name && !out.includes(name)) out.push(name);
  });
  return out;
}

function matchByTokens(list, tokens) {
  if (!tokens.length) return list;
  const lows = tokens.map((t) => t.toLowerCase());
  return list.filter((a) => lows.some((t) => a.key.toLowerCase().includes(t) || a.desc.toLowerCase().includes(t)));
}

/** 左侧「可授权算法」＝算法库里还没进右侧的；保证 可授权 + 已授权 = 算法总数。 */
function availableAlgorithms() {
  return S.algorithms.filter((a) => !S.authorized.has(a.key));
}

function filteredAlgorithms() {
  return matchByTokens(availableAlgorithms(), S.algoFilter);
}

function filteredAuthorized() {
  return matchByTokens(Array.from(S.authorized.values()), S.authFilter);
}

/** 更新卡片标题栏里的「筛出 N · 已选 M」小标签，以及搜索框的清除按钮。 */
function syncFilterUI(side) {
  const left = side === "left";
  const tokens = left ? S.algoFilter : S.authFilter;
  const input = left ? $("#algo-search") : $("#authorized-search");
  const stat = left ? $("#algo-stat") : $("#authorized-stat");
  const clear = left ? $("#algo-clear") : $("#authorized-clear");
  if (!input || !stat) return;
  const list = left ? filteredAlgorithms() : filteredAuthorized();
  const selected = list.filter((a) => (left ? S.checked.has(a.key) : S.rightChecked.has(a.key))).length;
  let text = "";
  if (tokens.length && selected > 0) text = `筛出 ${list.length} · 已选 ${selected}`;
  else if (tokens.length) text = `筛出 ${list.length} 个`;
  else if (selected > 0) text = `已选 ${selected} 个`;
  stat.textContent = text;
  stat.hidden = !text;
  if (clear) clear.hidden = tokens.length === 0;
}

/** 回车确认筛选：把输入框内容变成生效中的筛选条件。 */
function applyAlgoFilter(raw) {
  S.algoFilter = splitAlgoNames(raw);
  renderAlgoList();
}

function applyAuthFilter(raw) {
  S.authFilter = splitAlgoNames(raw);
  renderAuthorized();
}

function renderAlgoList() {
  const list = filteredAlgorithms();
  const available = availableAlgorithms().length;
  $("#algo-total").textContent = available;
  const emptyText = available === 0 ? "算法已全部加入右侧" : "没有匹配的算法";
  $("#algo-list").innerHTML = list.length ? list.map((algo) => `
    <label class="algo-item" title="${esc(algo.key)}">
      <input type="checkbox" data-check="${esc(algo.key)}" ${S.checked.has(algo.key) ? "checked" : ""}>
      <span class="algo-name">${esc(algo.desc)}</span>
    </label>
  `).join("") : `<div class="algo-empty">${emptyText}</div>`;
  syncBulkToggle("left", list.length, list.filter((a) => S.checked.has(a.key)).length);
  syncFilterUI("left");
}

function renderAuthorized() {
  const rows = filteredAuthorized();
  $("#authorized-total").textContent = S.authorized.size;
  $("#authorized-list").innerHTML = rows.length ? rows.map((algo) => `
    <label class="algo-item" title="${esc(algo.key)}">
      <input type="checkbox" data-right-check="${esc(algo.key)}" ${S.rightChecked.has(algo.key) ? "checked" : ""}>
      <span class="algo-name">${esc(algo.desc)}</span>
      <button class="remove" data-unselect="${esc(algo.key)}" title="移除" type="button">
        <svg viewBox="0 0 18 18" fill="none" aria-hidden="true"><path d="M4.6 4.6l8.8 8.8M13.4 4.6l-8.8 8.8"/></svg>
      </button>
    </label>
  `).join("") : `<div class="algo-empty">还没有已授权算法</div>`;
  saveAuthorized();
  renderAuth();
  renderAlgoList(); // 右侧变化后左侧可授权列表跟着变（保证 可授权 + 已授权 = 总数）
  syncBulkToggle("right", rows.length, rows.filter((a) => S.rightChecked.has(a.key)).length);
  syncFilterUI("right");
}

/** 全选按钮在「全选 / 取消全选」之间切换文案。 */
function syncBulkToggle(side, total, selected) {
  const button = document.querySelector(`[data-bulk-toggle][data-side="${side}"]`);
  if (!button) return;
  const all = total > 0 && selected >= total;
  button.textContent = all ? "取消全选" : "全选";
  button.dataset.state = all ? "all" : "none";
  button.disabled = total === 0;
}

function moveRight() {
  let count = 0;
  S.checked.forEach((key) => {
    const algo = S.algorithms.find((item) => item.key === key);
    if (algo && !S.authorized.has(key)) { S.authorized.set(key, algo); count += 1; }
  });
  S.checked.clear();
  renderAlgoList();
  renderAuthorized();
  if (count) toast(`已添加 ${count} 个算法`, "ok");
}

function moveLeft() {
  const count = S.rightChecked.size;
  S.rightChecked.forEach((key) => S.authorized.delete(key));
  S.rightChecked.clear();
  renderAuthorized();
  renderAlgoList();
  if (count) toast(`已移除 ${count} 个算法`);
}

function removeCheckedAuthorized() {
  if (!S.rightChecked.size) { toast("请先勾选要删除的算法", "bad"); return; }
  const count = S.rightChecked.size;
  S.rightChecked.forEach((key) => S.authorized.delete(key));
  S.rightChecked.clear();
  renderAuthorized();
  renderAlgoList();
  toast(`已删除 ${count} 个已授权算法`);
}

/**
 * 多名称批量匹配：只把命中的算法「勾选在左侧」，不直接写进已授权，
 * 由用户看过列表后自己点右箭头加入。
 */
async function batchParse(text) {
  if (!text.trim()) { toast("请先粘贴算法名称"); return; }
  try {
    const data = await api("/api/algorithms/parse", { method: "POST", body: { text } });
    let added = 0;
    let already = 0;
    (data.matched || []).forEach((m) => {
      const algo = S.algorithms.find((a) => a.key === m.key);
      if (!algo) return;
      if (S.authorized.has(algo.key)) { already += 1; return; }
      S.checked.add(algo.key);
      added += 1;
    });
    const pending = [...(data.ambiguous || [])];
    (data.unmatched || []).forEach((item) => {
      const token = typeof item === "string" ? item : item.token;
      pending.push({
        token,
        reason: "none",
        candidates: (typeof item === "string" ? [] : item.suggestions || []).map((s) => ({ ...s, score: 0 })),
      });
    });
    S.matchGroups = pending;
    renderAlgoList();
    const parts = [];
    if (added) parts.push(`已勾选 ${added} 个`);
    if (already) parts.push(`${already} 个已在已授权`);
    if (pending.length) {
      parts.push(`另有 ${pending.length} 个待确认（确认后最多 ${added + pending.length} 个）`);
    }
    if (!parts.length) parts.push("没有匹配到算法，可检查名称是否有误");
    toast(parts.join("，"), pending.length ? "warn" : (added ? "ok" : "bad"));
    if (pending.length) showMatchModal();
  } catch (err) {
    toast(err.message, "bad");
  }
}

/**
 * 回车提交搜索框：
 * - 手打（哪怕带逗号、名字没打全）只做筛选，把命中的算法显示出来，绝不自动勾选；
 * - 只有「粘贴一整串名称」才走批量匹配+勾选，省去逐条点。
 */
function commitSearch(side) {
  const left = side === "left";
  const input = left ? $("#algo-search") : $("#authorized-search");
  const raw = input.value;
  if (left) applyAlgoFilter(raw); else applyAuthFilter(raw);
  const fromPaste = S.pastedLeft;
  S.pastedLeft = false;
  if (left && fromPaste && S.algoFilter.length > 1) batchParse(S.algoFilter.join(","));
}

/** 输入时不动列表，等回车才生效；清空输入则立刻还原。 */
function onSearchTyping(side) {
  const left = side === "left";
  const input = left ? $("#algo-search") : $("#authorized-search");
  const tokens = left ? S.algoFilter : S.authFilter;
  if (input.value.trim()) return;
  if (tokens.length) { if (left) applyAlgoFilter(""); else applyAuthFilter(""); }
}

/** 把匹配到的算法名补进筛选条件，保证勾选结果都在左侧可见。 */
function extendFilter(side, names) {
  if (!names.length) return;
  const tokens = side === "left" ? S.algoFilter : S.authFilter;
  const lows = tokens.map((t) => t.toLowerCase());
  const extra = [];
  names.forEach((name) => {
    const low = String(name || "").toLowerCase();
    if (!low) return;
    if (lows.some((t) => low.includes(t) || t.includes(low))) return;
    if (extra.includes(name)) return;
    extra.push(name);
  });
  if (!extra.length) return;
  const merged = tokens.concat(extra);
  const input = side === "left" ? $("#algo-search") : $("#authorized-search");
  if (side === "left") S.algoFilter = merged; else S.authFilter = merged;
  if (input) input.value = merged.join("，");
}

const MATCH_REASON = {
  similar: ["名称相似", "有几个名字很像的算法，请挑一个"],
  conflict: ["与前面重复", "这个名称指向的算法已经选过了，请另选或跳过"],
  fuzzy: ["疑似名称不一致", "没有完全同名的算法，下面是最接近的几个，可能是打错字了"],
  none: ["未找到", "算法库里没有相近的名称，下面是最接近的几个，也可以直接跳过"],
};

function showMatchModal() {
  $("#match-title").textContent = `有 ${S.matchGroups.length} 个名称需要确认`;
  $("#match-body").innerHTML = S.matchGroups.map((group, index) => {
    const [label, hint] = MATCH_REASON[group.reason] || MATCH_REASON.fuzzy;
    const firstUsable = group.candidates.findIndex((c) => !c.used);
    // 重复项默认跳过，交给用户决定是否换个算法
    const defaultIndex = group.reason === "conflict" ? -1 : firstUsable;
    const options = group.candidates.map((c, i) => {
      const score = c.score ? `　${Math.round(c.score * 100)}%` : "";
      const tag = c.used ? "（已被占用）" : "";
      return `<option value="${esc(c.key)}" ${c.used ? "disabled" : ""} ${i === defaultIndex ? "selected" : ""}>${esc(c.desc)}${score}${tag}</option>`;
    }).join("");
    const skip = `<option value="" ${defaultIndex === -1 ? "selected" : ""}>跳过，不添加</option>`;
    const addNew = `<option value="__new__">＋ 新增算法：库里没有，按新算法加入</option>`;
    const extra = group.conflict_with ? `「${esc(group.conflict_with)}」` : "";
    return `
      <div class="match-item" data-token="${esc(group.token)}">
        <div class="match-line">
          <span class="match-token">${esc(group.token)}</span>
          <span class="match-badge ${esc(group.reason)}">${esc(label)}${extra}</span>
        </div>
        <div class="match-hint">${esc(hint)}</div>
        <select data-match-index="${index}">
          ${options}
          ${skip}
          ${addNew}
        </select>
        <div class="match-new" hidden>
          <span class="match-new-label">英文标识</span>
          <input class="match-new-key" placeholder="例如 person_fall" autocomplete="off" spellcheck="false">
          <span class="match-new-hint">中文名称固定用左边的「${esc(group.token)}」</span>
        </div>
      </div>`;
  }).join("");
  updateMatchSummary();
  openModal("match-modal");
}

/** 弹窗底部汇总：让用户确认前就知道会勾几个、跳几个（避免 34+4 却只得到 37 的疑惑）。 */
function updateMatchSummary() {
  const el = $("#match-summary");
  if (!el) return;
  const selects = $$("[data-match-index]");
  let pick = 0, addNew = 0, skip = 0;
  selects.forEach((s) => {
    if (!s.value) skip += 1;
    else if (s.value === "__new__") addNew += 1;
    else pick += 1;
  });
  const parts = [];
  if (pick) parts.push(`将勾选 ${pick} 个`);
  if (addNew) parts.push(`新增 ${addNew} 个`);
  if (skip) parts.push(`跳过 ${skip} 个`);
  const keys = selects.map((s) => s.value).filter((v) => v && v !== "__new__");
  const dup = keys.length - new Set(keys).size;
  if (dup > 0) parts.push(`${dup} 个重复选择只算 1 个`);
  el.textContent = `共 ${selects.length} 个名称待处理：${parts.join(" · ")}`;
  el.classList.toggle("has-skip", skip > 0 || dup > 0);
}

async function applyMatches() {
  const newItems = [];
  const pickedNames = [];
  const chosen = new Set();
  let skipped = 0;
  $$("[data-match-index]").forEach((select) => {
    const value = select.value;
    if (!value) { skipped += 1; return; }
    if (value === "__new__") {
      const row = select.closest(".match-item");
      const key = (row.querySelector(".match-new-key").value || "").trim();
      newItems.push({ key, desc: row.dataset.token, row });
      return;
    }
    const algo = S.algorithms.find((a) => a.key === value);
    if (!algo) { skipped += 1; return; }
    // 两个名称指向同一个算法时只算一次，避免「4 个待确认最后只多 3 个」
    if (S.authorized.has(value) || chosen.has(value)) { skipped += 1; return; }
    chosen.add(value);
    S.checked.add(value);
    pickedNames.push(algo.desc);
  });

  if (newItems.length) {
    const blank = newItems.find((item) => !item.key);
    if (blank) {
      toast(`「${blank.desc}」要新增的话得填英文标识`, "bad");
      blank.row.querySelector(".match-new-key").focus();
      return;
    }
    try {
      const data = await api("/api/algorithms", {
        method: "POST",
        body: { items: newItems.map((item) => ({ key: item.key, desc: item.desc })) },
      });
      (data.algorithms || []).forEach((algo) => {
        if (!S.algorithms.some((a) => a.key === algo.key)) S.algorithms.push(algo);
        if (chosen.has(algo.key) || S.authorized.has(algo.key)) { skipped += 1; return; }
        chosen.add(algo.key);
        S.checked.add(algo.key);
        pickedNames.push(algo.desc);
      });
      if (data.failed?.length) {
        toast(`有 ${data.failed.length} 个没建成：${data.failed.map((f) => f.error).join("；")}`, "bad");
      }
    } catch (err) {
      toast(err.message, "bad");
      return;
    }
  }

  S.matchGroups = [];
  closeModal("match-modal");
  extendFilter("left", pickedNames);
  renderAlgoList();
  renderAuthorized();
  renderTemplates();
  if (!chosen.size && !skipped) { toast("没有选择任何算法"); return; }
  const tail = skipped ? `，${skipped} 个重复或未选已跳过` : "";
  if (!chosen.size) { toast(`这 ${skipped} 个名称都跳过了，左侧勾选没有变化`, "warn"); return; }
  // 报总数，别让用户自己加：左侧当前一共勾了多少个
  toast(`左侧已勾选 ${S.checked.size} 个（本次新增 ${chosen.size} 个${tail}）`, skipped ? "warn" : "ok");
}

async function createAlgorithm() {
  const rows = parseAlgoBatch();
  if (!rows.length) { toast("请先按「英文标识 中文描述」填写", "bad"); $("#algo-batch-text").focus(); return; }
  const valid = rows.filter((row) => !row.error);
  if (!valid.length) { toast("没有可新增的行，请检查英文标识和中文描述", "bad"); return; }
  const button = $("#algo-create");
  button.disabled = true;
  try {
    const data = await api("/api/algorithms", {
      method: "POST",
      body: { items: valid.map((row) => ({ key: row.key, desc: row.desc })) },
    });
    (data.algorithms || []).forEach((algo) => {
      if (!S.algorithms.some((item) => item.key === algo.key)) S.algorithms.push(algo);
      S.authorized.set(algo.key, algo);
    });
    closeModal("algo-modal");
    $("#algo-batch-text").value = "";
    renderAlgoBatchPreview();
    renderAlgoList();
    renderAuthorized();
    renderTemplates();
    const added = (data.algorithms || []).length;
    const failed = data.failed || [];
    if (failed.length) {
      toast(`已新增 ${added} 个，${failed.length} 个未通过：${failed[0].error}`, added ? "ok" : "bad");
    } else {
      toast(`已新增 ${added} 个算法并加入已授权`, "ok");
    }
  } catch (err) {
    toast(err.message, "bad");
  } finally {
    button.disabled = false;
  }
}

/** 把「英文标识 中文描述」多行文本解析成待新增列表。 */
function parseAlgoBatch() {
  const raw = $("#algo-batch-text").value;
  const knownKeys = new Set(S.algorithms.map((a) => a.key.toLowerCase()));
  const knownDescs = new Set(S.algorithms.map((a) => a.desc));
  const rows = [];
  const seenKeys = new Set();
  const seenDescs = new Set();
  raw.split(/\r?\n/).forEach((line, index) => {
    const text = line.trim();
    if (!text) return;
    const matched = text.match(/^([^\s,，、;；\t]+)[\s,，、;；\t]+(.+)$/);
    const key = matched ? matched[1].trim() : text;
    const desc = matched ? matched[2].trim() : "";
    let error = "";
    if (!desc) error = "缺少中文描述";
    else if (!/^[A-Za-z0-9_.\-]{1,64}$/.test(key)) error = "英文标识只能用字母、数字、下划线、点或短横线";
    else if (knownKeys.has(key.toLowerCase()) || seenKeys.has(key.toLowerCase())) error = "英文标识已存在";
    else if (knownDescs.has(desc) || seenDescs.has(desc)) error = "中文描述已存在";
    if (!error) {
      seenKeys.add(key.toLowerCase());
      seenDescs.add(desc);
    }
    rows.push({ line: index + 1, key, desc, error });
  });
  return rows;
}

function renderAlgoBatchPreview() {
  const box = $("#algo-batch-preview");
  const rows = parseAlgoBatch();
  if (!rows.length) {
    box.innerHTML = `<span class="muted">尚未填写。示例：<code>smoke_detection 烟雾检测</code></span>`;
    return;
  }
  const valid = rows.filter((row) => !row.error).length;
  const bad = rows.length - valid;
  const head = `共 ${rows.length} 行 · <span class="ok">可新增 ${valid}</span>` +
    (bad ? ` · <span class="bad">${bad} 行有问题</span>` : "");
  const detail = rows
    .filter((row) => row.error)
    .slice(0, 6)
    .map((row) => `<div class="row is-bad"><span>第 ${row.line} 行</span><span>${esc(row.key || "（空）")}</span><span>${esc(row.error)}</span></div>`)
    .join("");
  box.innerHTML = `<div class="batch-head">${head}</div>${detail}`;
}

/* ---- 删除算法（逐条点击删除，带搜索） ---- */

function openAlgoDelete() {
  S.delFilter = "";
  const input = $("#algo-del-search");
  if (input) input.value = "";
  renderAlgoDeleteList();
  openModal("algo-del-modal");
  if (input) setTimeout(() => input.focus(), 30);
}

function renderAlgoDeleteList() {
  const box = $("#algo-del-list");
  if (!box) return;
  const q = (S.delFilter || "").trim().toLowerCase();
  const list = S.algorithms.filter((a) => !q
    || a.key.toLowerCase().includes(q)
    || a.desc.toLowerCase().includes(q));
  if (!list.length) {
    box.innerHTML = `<div class="algo-empty">${S.algorithms.length ? "没有匹配的算法" : "算法库是空的"}</div>`;
    return;
  }
  box.innerHTML = list.map((algo) => `
    <div class="algo-del-row">
      <div class="algo-del-meta">
        <span class="algo-del-name">${esc(algo.desc)}</span>
        <span class="algo-del-key">${esc(algo.key)}</span>
      </div>
      ${S.authorized.has(algo.key) ? `<span class="algo-del-tag">已授权</span>` : ""}
      <button class="algo-del-btn" data-del-algo="${esc(algo.key)}" title="删除「${esc(algo.desc)}」" type="button">
        <svg viewBox="0 0 18 18" fill="none" aria-hidden="true"><path d="M3.6 5.4h10.8M7.4 5.4V3.9h3.2v1.5M5.3 5.4l.6 8.1h6.2l.6-8.1M7.7 7.8v3.6M10.3 7.8v3.6"/></svg>
      </button>
    </div>`).join("");
}

async function deleteOneAlgorithm(key) {
  const algo = S.algorithms.find((a) => a.key === key);
  if (!algo) return;
  try {
    await api("/api/algorithms", { method: "DELETE", body: { keys: [key] } });
    S.algorithms = S.algorithms.filter((a) => a.key !== key);
    S.authorized.delete(key);
    S.checked.delete(key);
    S.rightChecked.delete(key);
    renderAlgoDeleteList();
    renderAuthorized();
    toast(`已删除「${algo.desc}」`, "ok");
  } catch (err) {
    toast(err.message, "bad");
  }
}

async function saveTemplate() {
  if (!S.authorized.size) { toast("请先添加算法到已授权列表"); return; }
  const name = prompt("模板名称", "");
  if (!name || !name.trim()) return;
  try {
    await api("/api/templates", { method: "POST", body: { name: name.trim(), keys: Array.from(S.authorized.keys()) } });
    await loadTemplates();
    toast("模板已保存", "ok");
  } catch (err) {
    toast(err.message, "bad");
  }
}

/* ------------------------------------------------------------ 模板 */

async function loadTemplates() {
  const data = await api("/api/templates");
  S.templates = data.templates || [];
  renderTemplates();
}

function renderTemplates() {
  const grid = $("#template-grid");
  $("#template-empty").hidden = S.templates.length > 0;
  grid.innerHTML = S.templates.map((tpl) => {
    const chips = tpl.keys.slice(0, 6).map((key) => {
      const algo = S.algorithms.find((a) => a.key === key);
      return `<span class="tpl-chip" title="${esc(key)}">${esc(algo ? algo.desc : key)}</span>`;
    });
    const more = tpl.keys.length > 6 ? `<span class="tpl-chip more">+${tpl.keys.length - 6}</span>` : "";
    return `
      <div class="template-card">
        <div class="tpl-head">
          <span class="tpl-name" title="${esc(tpl.name)}">${esc(tpl.name)}</span>
          <span class="tpl-count" title="该模板包含 ${tpl.keys.length} 个算法">${tpl.keys.length}</span>
        </div>
        <div class="tpl-chips">${chips.join("")}${more}</div>
        <div class="tpl-foot">
          <button class="link-btn tpl-act-rename" data-rename-template="${esc(tpl.id)}" type="button">重命名</button>
          <button class="link-btn tpl-act-add" data-add-template="${esc(tpl.id)}" type="button">添加算法</button>
          <button class="link-btn tpl-act-apply" data-apply-template="${esc(tpl.id)}" type="button">应用</button>
          <button class="link-btn tpl-act-del" data-delete-template="${esc(tpl.id)}" type="button">删除</button>
        </div>
      </div>`;
  }).join("");
}

function applyTemplate(id) {
  const tpl = S.templates.find((t) => t.id === id);
  if (!tpl) return;
  // 只应用该模板里的算法：替换而不是叠加
  S.authorized.clear();
  S.rightChecked.clear();
  tpl.keys.forEach((key) => {
    const algo = S.algorithms.find((a) => a.key === key);
    if (algo) S.authorized.set(key, algo);
  });
  renderAuthorized();
  switchTab("algorithm");
  toast(`已应用模板「${tpl.name}」，当前授权 ${S.authorized.size} 个算法`, "ok");
}

async function renameTemplate(id) {
  const tpl = S.templates.find((t) => t.id === id);
  if (!tpl) return;
  const name = prompt("新的模板名称", tpl.name);
  if (!name || !name.trim() || name.trim() === tpl.name) return;
  try {
    await api(`/api/templates/${encodeURIComponent(id)}`, { method: "PUT", body: { name: name.trim() } });
    await loadTemplates();
    toast("模板已重命名", "ok");
  } catch (err) {
    toast(err.message, "bad");
  }
}

function openTplPicker(id) {
  const tpl = S.templates.find((t) => t.id === id);
  if (!tpl) return;
  S.tplPicker.id = id;
  S.tplPicker.checked = new Set(tpl.keys.filter((key) => S.algorithms.some((a) => a.key === key)));
  $("#tpl-add-name").textContent = `· ${tpl.name}`;
  $("#tpl-add-search").value = "";
  renderTplPicker();
  openModal("tpl-add-modal");
  setTimeout(() => $("#tpl-add-search").focus(), 30);
}

function renderTplPicker() {
  const keyword = $("#tpl-add-search").value.trim().toLowerCase();
  const rows = keyword
    ? S.algorithms.filter((a) => a.key.toLowerCase().includes(keyword) || a.desc.toLowerCase().includes(keyword))
    : S.algorithms;
  $("#tpl-add-list").innerHTML = rows.length ? rows.map((algo) => {
    const on = S.tplPicker.checked.has(algo.key);
    return `<div class="tpl-picker-item ${on ? "is-on" : ""}" data-pick-key="${esc(algo.key)}">
      <input type="checkbox" ${on ? "checked" : ""} tabindex="-1">
      <span class="text">
        <span class="name">${esc(algo.desc)}</span>
        <span class="key">${esc(algo.key)}</span>
      </span>
    </div>`;
  }).join("") : `<div class="tpl-picker-empty">没有匹配的算法</div>`;
  $("#tpl-add-count").textContent = `已选 ${S.tplPicker.checked.size} 个`;
}

async function saveTplPicker() {
  const id = S.tplPicker.id;
  const tpl = S.templates.find((t) => t.id === id);
  if (!tpl) { closeModal("tpl-add-modal"); return; }
  const keys = S.algorithms.filter((a) => S.tplPicker.checked.has(a.key)).map((a) => a.key);
  const button = $("#tpl-add-save");
  button.disabled = true;
  try {
    await api(`/api/templates/${encodeURIComponent(id)}`, { method: "PUT", body: { keys } });
    await loadTemplates();
    closeModal("tpl-add-modal");
    toast(`「${tpl.name}」已保存 ${keys.length} 个算法`, "ok");
  } catch (err) {
    toast(err.message, "bad");
  } finally {
    button.disabled = false;
  }
}

async function deleteTemplate(id) {
  const tpl = S.templates.find((t) => t.id === id);
  if (!tpl || !confirm(`确定删除模板「${tpl.name}」？`)) return;
  try {
    await api(`/api/templates/${encodeURIComponent(id)}`, { method: "DELETE" });
    await loadTemplates();
    toast("模板已删除", "ok");
  } catch (err) {
    toast(err.message, "bad");
  }
}

/* ------------------------------------------------------------ 界面（只读） */

let menuSaveTimer = null;

function renderMenus() {
  $("#menu-grid").innerHTML = S.menus.map((menu) => `
    <button class="menu-card ${menu.Selected ? "is-on" : ""}" data-menu-key="${esc(menu.Key)}" type="button">
      <span class="menu-text">
        <span class="menu-name">${esc(menu.Desc)}</span>
        <span class="menu-key">${esc(menu.Key)}</span>
      </span>
      <span class="switch ${menu.Selected ? "is-on" : ""}" aria-hidden="true"></span>
    </button>
  `).join("");
  $("#menu-total").textContent = S.menus.filter((m) => m.Selected).length;
  $("#sum-menus").textContent = S.menus.filter((m) => m.Selected).length;
}

function scheduleMenuSave() {
  $("#menu-status").textContent = "保存中…";
  clearTimeout(menuSaveTimer);
  menuSaveTimer = setTimeout(saveMenus, 260);
}

async function saveMenus() {
  const selected = S.menus.filter((m) => m.Selected).map((m) => m.Key);
  try {
    const data = await api("/api/menus", { method: "POST", body: { selected } });
    if (Array.isArray(data.menus)) S.menus = data.menus;
    const now = new Date();
    $("#menu-status").textContent = `已保存 ${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  } catch (err) {
    $("#menu-status").textContent = "";
    toast(err.message, "bad");
  }
}

/* ------------------------------------------------------------ 授权 */

function renderAuth() {
  $("#sum-devices").textContent = S.exported.size;
  $("#sum-algos").textContent = S.authorized.size;
  $("#sum-menus").textContent = S.menus.filter((m) => m.Selected).length;
  const result = $("#license-result");
  if (result && !S.license) {
    const ready = S.exported.size && S.authorized.size;
    result.innerHTML = `
      <div class="license-hint ${ready ? "is-ready" : ""}">
        ${ready
          ? `将生成：${S.exported.size} 台设备 · ${S.authorized.size} 个算法 · ${S.menus.filter((m) => m.Selected).length} 个界面模块`
          : "还没有可授权的设备或算法，先在「设备」页导出设备、在「算法」页选择算法。"}
      </div>`;
  }
  renderPushPicker();
}

async function loadLicenses() {
  try {
    const data = await api("/api/licenses");
    S.licenses = data.licenses || [];
    renderLicenses();
  } catch (err) {
    toast(err.message, "bad");
  }
}

function renderLicenses() {
  const rows = S.licenses || [];
  const body = $("#license-body");
  const empty = $("#license-empty");
  if (!body) return;
  empty.hidden = rows.length > 0;
  body.innerHTML = rows.slice(0, 20).map((row) => `
    <tr>
      <td class="muted">${esc(String(row.created_at || "").replace("T", " "))}</td>
      <td class="mono">${esc(row.filename)}</td>
      <td>${(row.devices || []).length} 台 · ${(row.algorithm_keys || []).length} 个算法</td>
      <td class="muted">${esc(row.expiry || "—")}</td>
      <td class="col-action">
        <a class="link-btn" href="${API_BASE}/api/licenses/${esc(row.id)}/download">下载</a>
        <button class="link-btn" data-use-license="${esc(row.id)}" type="button">用于下发</button>
      </td>
    </tr>
  `).join("");
}

function renderPushPicker() {
  const ips = new Map();
  S.devices.forEach((d) => { if (d.ip) ips.set(d.ip, d); });
  S.exported.forEach((d) => { if (d.ip) ips.set(d.ip, d); });
  const html = Array.from(ips.values()).map((d) => `
    <label class="chip ${S.pushIps.has(d.ip) ? "is-on" : ""}" title="${esc(d.sn || "")}">
      <input type="checkbox" data-push-ip="${esc(d.ip)}" ${S.pushIps.has(d.ip) ? "checked" : ""} style="display:none">
      ${esc(d.ip)}${d.online === false ? " · 离线" : ""}
    </label>
  `).join("");
  const extra = Array.from(S.pushIps).filter((ip) => !ips.has(ip)).map((ip) =>
    `<span class="chip is-on">${esc(ip)} <button class="icon-btn" data-remove-push="${esc(ip)}" style="font-size:14px">×</button></span>`
  ).join("");
  const picker = $("#push-picker");
  if (picker) picker.innerHTML = html + extra;
}

async function generateLicense() {
  if (!S.exported.size) { switchTab("device"); toast("请先导出至少一台设备信息", "bad"); return; }
  if (!S.authorized.size) { switchTab("algorithm"); toast("请至少授权一个算法", "bad"); return; }
  const all = Array.from(S.exported.values());
  const ready = all.filter((row) => row.sn && row.mac1)
    .map((row) => ({ ip: row.ip, sn: row.sn, mac1: row.mac1, mac2: "" }));
  const incomplete = all.length - ready.length;
  if (!ready.length) {
    switchTab("device");
    toast("设备都缺 SN 或 MAC，请补充后再生成", "bad");
    return;
  }
  if (incomplete) toast(`已跳过 ${incomplete} 台信息不全（缺 SN 或 MAC）的设备`, "bad");
  const button = $("#generate-license");
  button.disabled = true;
  try {
    const data = await api("/api/licenses/generate", {
      method: "POST",
      body: {
        devices: ready,
        algorithm_keys: Array.from(S.authorized.keys()),
        expiry: $("#auth-expiry").value,
        channels: Number($("#auth-channels").value),
        videos: Number($("#auth-videos").value),
      },
    });
    S.license = data.license;
    $("#license-result").innerHTML = `
      <div class="license-box">
        <div><strong>${esc(data.license.filename)}</strong></div>
        <div>${data.license.devices.length} 台设备 · ${data.license.algorithm_keys.length} 个算法 · ${data.license.piece_count} 个签名分片</div>
        <div style="margin-top:6px"><a href="${data.download_url}">下载授权文件</a></div>
      </div>`;
    toast("授权文件已生成", "ok");
    renderPushPicker();
    loadLicenses();
  } catch (err) {
    toast(err.message, "bad");
  } finally {
    button.disabled = false;
  }
}

async function pushLicense() {
  if (!S.license) { toast("请先生成本地授权文件", "bad"); return; }
  if (!S.pushIps.size) { toast("请选择或输入要下发的设备 IP", "bad"); return; }
  const button = $("#push-license");
  button.disabled = true;
  $("#push-result").innerHTML = "";
  try {
    const data = await api("/api/licenses/push", {
      method: "POST",
      body: { license_id: S.license.id, ips: Array.from(S.pushIps) },
    });
    const html = (data.results || []).map((row) => `
      <div class="push-row ${row.ok ? "ok" : "bad"}">
        <strong>${esc(row.ip)}</strong> · ${row.ok ? "下发成功" : "下发失败"}
        ${row.status ? ` · HTTP ${row.status}` : ""}
        ${row.response ? ` · ${esc(row.response)}` : ""}
        ${row.error ? ` · ${esc(row.error)}` : ""}
      </div>`).join("");
    $("#push-result").innerHTML = html || `<div class="push-row bad">没有收到设备响应</div>`;
    const ok = (data.results || []).filter((r) => r.ok).length;
    toast(`下发完成：成功 ${ok} 台 / 共 ${data.results.length} 台`, ok ? "ok" : "bad");
  } catch (err) {
    toast(err.message, "bad");
  } finally {
    button.disabled = false;
  }
}

/* ------------------------------------------------------------ 初始化与事件 */

async function loadAlgorithms() {
  const data = await api("/api/algorithms");
  S.algorithms = data.algorithms || [];
  renderAlgoList();
  renderTemplates();
}

async function init() {
  const initial = location.hash.replace("#", "");
  if (["device", "algorithm", "template", "menu", "auth"].includes(initial)) switchTab(initial);
  $$(".tab").forEach((tab) => tab.addEventListener("click", () => switchTab(tab.dataset.tab)));
  $$("[data-close]").forEach((btn) => btn.addEventListener("click", () => closeModal(btn.dataset.close)));

  restoreExported();
  renderDevices();

  try {
    S.config = await api("/api/config");
    const defaults = S.config.defaults || {};
    if (defaults.expiry) $("#auth-expiry").value = defaults.expiry;
    if (defaults.channels) $("#auth-channels").value = String(defaults.channels);
    if (defaults.videos) $("#auth-videos").value = String(defaults.videos);
  } catch (err) {
    toast(err.message, "bad");
  }

  loadDevices();
  loadSettings();
  loadLicenses();
  try {
    const [algoData, menuData, tplData] = await Promise.all([
      api("/api/algorithms"), api("/api/menus"), api("/api/templates"),
    ]);
    S.algorithms = algoData.algorithms || [];
    S.menus = menuData.menus || [];
    S.templates = tplData.templates || [];
    restoreAuthorized();
    renderAlgoList();
    renderMenus();
    renderTemplates();
    renderAuth();
  } catch (err) {
    toast(err.message, "bad");
  }

  $("#refresh-devices").addEventListener("click", refreshAllDevices);
  $("#start-scan").addEventListener("click", startScan);
  $("#scan-cancel").addEventListener("click", cancelScan);
  $("#save-scan").addEventListener("click", saveScanRange);
  $("#iface-select").addEventListener("change", (e) => { if (e.target.value) $("#scan-cidr").value = e.target.value; });
  $$("[data-op]").forEach((btn) => btn.addEventListener("click", () => runRemoteOp(btn.dataset.op)));
  $("#net-apply").addEventListener("click", applyNetConfig);
  $("#export-device").addEventListener("click", exportDevice);
  $("#device-ip-input").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); exportDevice(); } });
  $("#device-chips").addEventListener("click", (e) => {
    const button = e.target.closest("[data-pick-ip]");
    if (!button) return;
    const ip = button.dataset.pickIp;
    if (S.picked.has(ip)) S.picked.delete(ip); else S.picked.add(ip);
    button.classList.toggle("is-on", S.picked.has(ip));
    const picked = $("#picked-hint");
    if (picked) picked.textContent = S.picked.size ? `已选 ${S.picked.size} 台` : "";
    updateOpLabel();
  });
  $("#device-body").addEventListener("input", (e) => {
    const { sn, note } = e.target.dataset;
    const key = sn || note;
    const row = key ? S.exported.get(key) : null;
    if (!row) return;
    if (sn) row.sn = e.target.value.trim().toUpperCase();
    if (note) row.note = e.target.value.trim();
    saveExported();
    if (sn) {
      const cell = e.target.closest("tr");
      const state = cell && cell.querySelector(".dot-pill");
      if (state) state.outerHTML = deviceState(row);
      updateDeviceHint();
    }
    renderAuth();
  });
  $("#device-body").addEventListener("click", (e) => {
    const netBtn = e.target.closest("[data-net-ip]");
    if (netBtn && netBtn.dataset.netIp) { openNetModal(netBtn.dataset.netIp); return; }
    const button = e.target.closest("[data-remove-device]");
    if (button) {
      S.exported.delete(button.dataset.removeDevice);
      saveExported();
      renderDevices();
      renderPushPicker();
    }
  });

  $("#pick-file").addEventListener("click", () => $("#file-input").click());
  $("#file-input").addEventListener("change", (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    S.pendingFile = file;
    $("#file-path").value = file.name;
    $("#parse-result").textContent = `${file.name} · ${(file.size / 1024).toFixed(1)} KB，点「解析」读取`;
  });
  $("#file-path").addEventListener("input", () => {
    if (S.pendingFile && $("#file-path").value !== S.pendingFile.name) {
      S.pendingFile = null;
      $("#file-input").value = "";
    }
  });
  $("#file-path").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); parseLocalFile(); } });
  $("#parse-file").addEventListener("click", parseLocalFile);

  $("#page-size").addEventListener("change", (e) => {
    S.devPageSize = Number(e.target.value) || 7;
    S.devPage = 1;
    renderDevices();
  });
  $("#page-prev").addEventListener("click", () => { if (S.devPage > 1) { S.devPage -= 1; renderDevices(); } });
  $("#page-next").addEventListener("click", () => { S.devPage += 1; renderDevices(); });

  $("#algo-list").addEventListener("change", (e) => {
    const key = e.target.dataset.check;
    if (!key) return;
    if (e.target.checked) S.checked.add(key); else S.checked.delete(key);
    e.target.closest(".algo-item")?.classList.toggle("is-on", e.target.checked);
    syncBulkToggle("left", filteredAlgorithms().length, filteredAlgorithms().filter((a) => S.checked.has(a.key)).length);
    syncFilterUI("left");
  });
  $("#authorized-list").addEventListener("change", (e) => {
    const key = e.target.dataset.rightCheck;
    if (!key) return;
    if (e.target.checked) S.rightChecked.add(key); else S.rightChecked.delete(key);
    e.target.closest(".algo-item")?.classList.toggle("is-on", e.target.checked);
    syncBulkToggle("right", filteredAuthorized().length, filteredAuthorized().filter((a) => S.rightChecked.has(a.key)).length);
    syncFilterUI("right");
  });
  $("#authorized-list").addEventListener("click", (e) => {
    const button = e.target.closest("[data-unselect]");
    if (!button) return;
    e.preventDefault();
    e.stopPropagation();
    const key = button.dataset.unselect;
    S.authorized.delete(key);
    S.rightChecked.delete(key);
    renderAuthorized();
  });
  $("#algo-search").addEventListener("input", () => onSearchTyping("left"));
  $("#algo-search").addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); commitSearch("left"); }
    if (e.key === "Escape") { e.target.value = ""; S.pastedLeft = false; applyAlgoFilter(""); }
  });
  $("#algo-search").addEventListener("paste", (e) => {
    const text = (e.clipboardData || window.clipboardData).getData("text");
    // 只有「多个名称」才拦截粘贴，单个名称仍按普通搜索处理
    if (!/[,，;；\n\r]/.test(text)) return;
    e.preventDefault();
    // 统一成英文逗号分隔，只填进输入框；按回车才真正筛选
    const names = splitAlgoNames(text);
    e.target.value = names.join(",");
    S.pastedLeft = true; // 只有粘贴多名称，回车才会批量勾选
    const stat = $("#algo-stat");
    if (stat && names.length > 1) {
      stat.textContent = `回车筛选并勾选 ${names.length} 个`;
      stat.hidden = false;
    }
  });
  $("#algo-clear").addEventListener("click", () => { $("#algo-search").value = ""; S.pastedLeft = false; applyAlgoFilter(""); });
  $("#authorized-search").addEventListener("input", () => onSearchTyping("right"));
  $("#authorized-search").addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); commitSearch("right"); }
    if (e.key === "Escape") { e.target.value = ""; applyAuthFilter(""); }
  });
  $("#authorized-clear").addEventListener("click", () => { $("#authorized-search").value = ""; applyAuthFilter(""); });
  $("#move-right").addEventListener("click", moveRight);
  $("#move-left").addEventListener("click", moveLeft);
  $("#delete-algo").addEventListener("click", openAlgoDelete);
  $("#algo-del-search").addEventListener("input", (e) => { S.delFilter = e.target.value; renderAlgoDeleteList(); });
  $("#algo-del-list").addEventListener("click", (e) => {
    const button = e.target.closest("[data-del-algo]");
    if (button) deleteOneAlgorithm(button.dataset.delAlgo);
  });
  $("#remove-authorized").addEventListener("click", removeCheckedAuthorized);
  $("#save-template").addEventListener("click", saveTemplate);
  $("#add-algo").addEventListener("click", () => {
    $("#algo-batch-text").value = "";
    renderAlgoBatchPreview();
    openModal("algo-modal");
    setTimeout(() => $("#algo-batch-text").focus(), 30);
  });
  $("#algo-create").addEventListener("click", createAlgorithm);
  $("#algo-batch-text").addEventListener("input", renderAlgoBatchPreview);
  $("#algo-batch-text").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); createAlgorithm(); }
  });
  $("#match-apply").addEventListener("click", applyMatches);
  $("#match-body").addEventListener("change", (e) => {
    const select = e.target.closest("[data-match-index]");
    if (!select) return;
    const box = select.closest(".match-item").querySelector(".match-new");
    if (box) {
      const on = select.value === "__new__";
      box.hidden = !on;
      if (on) box.querySelector(".match-new-key").focus();
    }
    updateMatchSummary();
  });

  $("#tpl-add-search").addEventListener("input", renderTplPicker);
  $("#tpl-add-list").addEventListener("click", (e) => {
    const item = e.target.closest("[data-pick-key]");
    if (!item) return;
    const key = item.dataset.pickKey;
    if (S.tplPicker.checked.has(key)) S.tplPicker.checked.delete(key);
    else S.tplPicker.checked.add(key);
    item.classList.toggle("is-on", S.tplPicker.checked.has(key));
    const box = item.querySelector("input");
    if (box) box.checked = S.tplPicker.checked.has(key);
    $("#tpl-add-count").textContent = `已选 ${S.tplPicker.checked.size} 个`;
  });
  $("#tpl-add-save").addEventListener("click", saveTplPicker);


  $$("[data-bulk-toggle]").forEach((button) => {
    button.addEventListener("click", () => {
      const side = button.dataset.side;
      const selectAll = button.dataset.state !== "all";
      if (side === "left") {
        S.checked.clear();
        if (selectAll) filteredAlgorithms().forEach((a) => S.checked.add(a.key));
        renderAlgoList();
      } else {
        S.rightChecked.clear();
        if (selectAll) filteredAuthorized().forEach((a) => S.rightChecked.add(a.key));
        renderAuthorized();
      }
    });
  });

  $("#template-grid").addEventListener("click", (e) => {
    const apply = e.target.closest("[data-apply-template]");
    const rename = e.target.closest("[data-rename-template]");
    const add = e.target.closest("[data-add-template]");
    const del = e.target.closest("[data-delete-template]");
    if (add) { openTplPicker(add.dataset.addTemplate); return; }
    if (apply) applyTemplate(apply.dataset.applyTemplate);
    if (rename) renameTemplate(rename.dataset.renameTemplate);
    if (del) deleteTemplate(del.dataset.deleteTemplate);
  });
  $("#new-template").addEventListener("click", () => { switchTab("algorithm"); saveTemplate(); });

  $("#menu-grid").addEventListener("click", (e) => {
    const card = e.target.closest("[data-menu-key]");
    if (!card) return;
    const menu = S.menus.find((m) => m.Key === card.dataset.menuKey);
    if (!menu) return;
    menu.Selected = !menu.Selected;
    renderMenus();
    scheduleMenuSave();
    renderAuth();
  });
  $$("[data-menu-bulk]").forEach((button) => {
    button.addEventListener("click", () => {
      const on = button.dataset.menuBulk === "all";
      S.menus.forEach((m) => { m.Selected = on; });
      renderMenus();
      renderAuth();
      scheduleMenuSave();
    });
  });

  $("#generate-license").addEventListener("click", generateLicense);
  $("#push-license").addEventListener("click", pushLicense);
  $("#license-body").addEventListener("click", (e) => {
    const button = e.target.closest("[data-use-license]");
    if (!button) return;
    const found = (S.licenses || []).find((row) => row.id === button.dataset.useLicense);
    if (!found) return;
    S.license = found;
    $("#license-result").innerHTML = `
      <div class="license-box">
        <div><strong>${esc(found.filename)}</strong></div>
        <div>${(found.devices || []).length} 台设备 · ${(found.algorithm_keys || []).length} 个算法 · ${esc(found.expiry || "")} 到期</div>
        <div style="margin-top:6px"><a href="${API_BASE}/api/licenses/${esc(found.id)}/download">下载授权文件</a></div>
      </div>`;
    toast("已选为待下发文件，请勾选下发 IP", "ok");
  });
  $("#add-push-ip").addEventListener("click", addPushIp);
  $("#push-ip-input").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); addPushIp(); } });
  $("#push-picker").addEventListener("change", (e) => {
    const ip = e.target.dataset.pushIp;
    if (!ip) return;
    if (e.target.checked) S.pushIps.add(ip); else S.pushIps.delete(ip);
    renderPushPicker();
  });
  $("#push-picker").addEventListener("click", (e) => {
    const remove = e.target.closest("[data-remove-push]");
    if (remove) { S.pushIps.delete(remove.dataset.removePush); renderPushPicker(); }
  });

  renderDevices();
  renderAuthorized();
  renderAuth();
}

function addPushIp() {
  const input = $("#push-ip-input");
  const ip = input.value.trim();
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) { toast("IP 格式不正确", "bad"); return; }
  S.pushIps.add(ip);
  input.value = "";
  renderPushPicker();
}

document.addEventListener("DOMContentLoaded", init);

