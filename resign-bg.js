/* 离职「超时自动审核」后台常驻（v3.58.48）
 * ---------------------------------------------------------------------------
 * 以前自动确认只在「今日待办」页面打开时才会跑（页面里的 fetchResign → autoConfirmResign），
 * 一切模块 / 关掉标签就停，浏览器关着更不会动。这里把它搬到 Service Worker：
 *   chrome.alarms 每 5 分钟醒一次 → 读 chrome.storage.local 里的开关与阈值 →
 *   拉本月离职申请 → 剩余 ≤ 阈值的「待审核离职日期」→ 用最迟日期确认。
 * 页面上的「自动确认」开关就是总开关（关闭后后台也不跑），阈值同样以页面设置为准。
 *
 * 口径与页面完全一致：
 *   平台规则 发起后 72 小时内要审核完，否则系统自动通过；
 *   自动确认写入的离职日期 = 发起时间 + 31 天（页面里「最迟日期」那一个）；
 *   「未找到需要处理的申请」= 已经被处理过，按幂等成功处理，不重试、不报错。
 */

const RESIGN_LIST_API = "https://httpizza.ele.me/xtop/xtop.lpd.rights.knightSepAgrmtFsWeb.listPage/1.0";
const RESIGN_CONFIRM_API = "https://httpizza.ele.me/xtop/xtop.lpd.rights.knightSepAgrmtFsWeb.confirmSepAgrmt/1.0";
const ALARM_NAME = "resign-auto";
const PERIOD_MIN = 5;
const PAGE_SIZE = 100;
const MAX_PAGES = 10;
const HOLD_MS = 72 * 3600 * 1000;            // 平台 72 小时自动通过
const DEFAULT_H = 12;
const LS_AUTO = "resignAuto";
const LS_H = "resignAutoH";
const LS_LOG = "resignAutoLog";
const DONE_RE = /已撤销|撤销通过|撤销成功|已通过|审核通过|已拒绝|已驳回|已失效|已取消|已终止|已完成|已过期|已关闭/;

let running = false;
let lastRunAt = 0;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function postJson(url, body) {
  const r = await fetch(url, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "text/plain;charset=UTF-8" },
    body: JSON.stringify(body)
  });
  const text = await r.text();
  try { return JSON.parse(text); } catch (e) { return { raw: String(text || "").slice(0, 400) }; }
}

/** 业务失败原因（取不到就返回空串 = 成功）。 */
function callFailed(j) {
  if (!j) return "接口无响应";
  if (j.raw) return "接口返回非 JSON";
  if (j.error && typeof j.error === "object") return j.error.message || "接口报错";
  if (j.code !== undefined && String(j.code) !== "200" && String(j.code) !== "0") return j.message || j.msg || "接口返回异常";
  const r = j.result;
  if (r && typeof r === "object") {
    const code = r.code === undefined ? "" : String(r.code);
    if (code && code !== "0" && code !== "200") return r.msg || r.message || "操作失败";
    if (r.data === false) return r.msg || r.message || "操作失败";
  }
  return "";
}
function alreadyHandled(j) {
  try { return /未找到需要处理的申请|最新申请状态|已处理|已经处理|已撤销|已通过/.test(JSON.stringify(j || "")); }
  catch (e) { return false; }
}
const enc = (n) => String(n).padStart(2, "0");
function ymd(ms) {
  const d = new Date(Number(ms) || Date.now());
  return `${d.getFullYear()}-${enc(d.getMonth() + 1)}-${enc(d.getDate())}`;
}
const toMs = (v) => {
  const n = Number(v);
  if (Number.isFinite(n) && n > 0) return n < 1e12 ? n * 1000 : n;
  const t = Date.parse(String(v || ""));
  return Number.isFinite(t) ? t : 0;
};

/** 拉整张离职申请列表（接口只认 {params:{request:{...}}}）。 */
async function fetchResignRows() {
  const rows = [];
  let total = 0;
  for (let p = 1; p <= MAX_PAGES; p++) {
    const j = await postJson(RESIGN_LIST_API, {
      params: { request: { pageIndex: p, pageSize: PAGE_SIZE, condition: {} } }
    });
    const fail = callFailed(j);
    if (fail) throw new Error(fail);
    const d = (j && j.result && j.result.data) || {};
    const list = Array.isArray(d.data) ? d.data : [];
    total = Number(d.total) || 0;
    rows.push(...list);
    if (!list.length || rows.length >= total) break;
    await sleep(300);
  }
  return rows;
}

function pendingCreated(rows) {
  return (rows || []).filter((r) => {
    const name = String(r.stateName || r.statusName || r.stateDesc || "");
    if (DONE_RE.test(name)) return false;
    const code = String(r.stateCode || r.fsSeqAgrmtStateCode || r.seqAgrmtStateCode
      || r.processStateCode || r.agreementStateCode || r.state || "");
    if (code === "created") return true;
    return !code && /待审核|审核中|待处理/.test(name);
  });
}

async function readCfg() {
  let o = {};
  try { o = await chrome.storage.local.get([LS_AUTO, LS_H]); } catch (e) { o = {}; }
  const on = o && o[LS_AUTO] === true;
  const h = Math.min(72, Math.max(1, Math.round(Number(o && o[LS_H]) || DEFAULT_H)));
  return { on, h };
}

/** 跑一轮：返回 {skip} 或 {due, done:[], failed:[]}。 */
export async function resignAutoTick(opts) {
  const force = !!(opts && opts.force);
  if (running) return { skip: "busy" };
  if (!force && Date.now() - lastRunAt < 60 * 1000) return { skip: "throttled" };
  running = true;
  try {
    const cfg = await readCfg();
    if (!cfg.on) return { skip: "off" };
    lastRunAt = Date.now();
    const rows = await fetchResignRows();
    const pend = pendingCreated(rows);
    const now = Date.now();
    const due = pend.filter((r) => {
      const ts = toMs(r.initiatingAt);
      if (!ts) return false;
      const left = ts + HOLD_MS - now;
      return left > 0 && left <= cfg.h * 3600 * 1000;
    });
    const done = [];
    const failed = [];
    for (const r of due) {
      const who = String(r.employeeName || r.knightId || "");
      const initMs = toMs(r.initiatingAt) || now;
      const sep = ymd(initMs + 31 * 86400000);   // 与页面「最迟日期」同口径
      try {
        const j = await postJson(RESIGN_CONFIRM_API, {
          params: { request: { orgCode: r.orgCode, employeeId: r.employeeId, separationAt: sep } }
        });
        const fail = callFailed(j);
        if (!fail) { done.push({ name: who, date: sep }); continue; }
        if (alreadyHandled(j)) { done.push({ name: who, date: sep, handled: true }); continue; }
        failed.push({ name: who, msg: fail });
      } catch (e) {
        failed.push({ name: who, msg: String((e && e.message) || e) });
      }
      await sleep(500);
    }
    const log = { ts: Date.now(), due: due.length, done, failed, h: cfg.h };
    try { await chrome.storage.local.set({ [LS_LOG]: log }); } catch (e) { /* ignore */ }
    return { due: due.length, done, failed };
  } catch (e) {
    const msg = String((e && e.message) || e);
    try { await chrome.storage.local.set({ [LS_LOG]: { ts: Date.now(), err: msg } }); } catch (x) { /* ignore */ }
    return { err: msg };
  } finally {
    running = false;
  }
}

/** 注册 alarm（浏览器开着就每 5 分钟醒一次；是否真的执行看开关）。 */
export function initResignAuto() {
  const ensure = () => {
    try {
      chrome.alarms.get(ALARM_NAME, (a) => {
        if (!a) chrome.alarms.create(ALARM_NAME, { delayInMinutes: 1, periodInMinutes: PERIOD_MIN });
      });
    } catch (e) { /* ignore */ }
  };
  ensure();
  try { chrome.runtime.onInstalled.addListener(ensure); } catch (e) { /* ignore */ }
  try { chrome.runtime.onStartup.addListener(ensure); } catch (e) { /* ignore */ }
  try {
    chrome.alarms.onAlarm.addListener((a) => {
      if (!a || a.name !== ALARM_NAME) return;
      resignAutoTick().catch(() => {});
    });
  } catch (e) { /* ignore */ }
}

/** 页面 → 后台：同步开关 / 阈值；NOW 表示立刻按新设置跑一轮。 */
export async function handleResignMessage(msg) {
  if (!msg) return { ok: false };
  if (msg.type === "RESIGN_AUTO_SYNC" || msg.type === "RESIGN_AUTO_NOW") {
    try {
      await chrome.storage.local.set({
        [LS_AUTO]: !!msg.auto,
        [LS_H]: Math.min(72, Math.max(1, Math.round(Number(msg.hours) || DEFAULT_H)))
      });
    } catch (e) { /* ignore */ }
    if (msg.type === "RESIGN_AUTO_NOW") {
      const r = await resignAutoTick({ force: true });
      return Object.assign({ ok: true }, r);
    }
    return { ok: true };
  }
  return { ok: false };
}
