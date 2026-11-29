// 出勤达成看板（独立页面 v3.7.1）—— 与「指定日考核看板」完全分开的入口与画面
//
// 本页只做一件事：算「应排 / 实排 / 有效出勤」并输出实排达成、应排达成两张宽表。
// 不拉运单明细、不写运单缓存、不改动原考核看板的任何画面或导出图。
//
// v3.20.0：两张表末列新增「时段排班率」= 11 时段加权。
//   已结束班次完成率 = min(有效出勤/应排, 100%)；T0 未开始 / 进行中班次
//   降级用「排班完成率」= min(排班/应排, 100%)；无该班次或应排 0 按 100%。
//   权重与排班模块共用 localStorage.wb_sch_weights，改一次两个模块同步。
//
// 日期可选择（默认今天，可回看最近 90 天；日期框两侧有 ‹ › 箭头逐日快切，
// 到「今天」或「90 天前」边界自动置灰）。两条取数链路：
//   今天：exportSchedule/1.0 排班统计 + exportAttendance/1.0 实时考勤（当日快照）
//   T-1 及更早：exportSchedule/1.0 排班统计（支持历史日期）
//              + exportStatisticsDetail/1.0（出勤统计 → 导出明细数据，骑手 × 时段）
//   实测 exportAttendance/1.0 会忽略 startDate/endDate，传任何历史日期都返回当前实时快照，
//   所以历史日期必须改走时段明细；明细经 ASSESS.detailToAttendance() 标准成同样的列，
//   再由 ASSESS.build() 用同一套口径计算，避免两套口径漂移。
//
// 全天的系统「是否达成」标记不可信：明细里全天行的目标时长 / 目标完单为空，
// 系统标记并非按运力标准判定。本页一律忽略该列，全天按「有效在线≥6h 且 完单≥18单」
// 手工判定；时段达成按 config.py PERIOD_STANDARDS 的时长 + 完单双门槛判定。
//
// v3.57.84：全天达成剔除人工改派单（KPI 第十三条）。出勤统计的全天完单 = 运单配送成功数，
//   本身没有剔除改派，所以额外按 isReassign=1 只查当日改派单（2~3 页），逐骑手扣除后再判 18 单。
//   炸班明细新增「改派」列，并显示剔除前的原始完单；取不到改派单时退回含改派口径并提示。
//
// teamIds 的取法：优先复用原看板已落盘的运单缓存（0 次额外请求）；缓存不存在时
// 只查当日运单第 1 页取站点 ID（1 次请求）。历史日期的站点范围与今天一致。

const XT = "https://httpizza.ele.me/xtop/";
const API_QUERY = XT + "xtop.agencyTrackingFs.queryTracking/2.0";
const API_SCHEDULE = XT + "xtop.fs.special.schedule.exportSchedule/1.0";
const API_ATTENDANCE = XT + "xtop.fs.special.realtimeattendance.exportAttendance/1.0";
// 出勤统计 → 导出明细数据：按 teamIds + 日期范围一次性返回所有骑手的时段明细
const API_ATT_DETAIL = XT + "xtop.fs.special.examine.exportStatisticsDetail/1.0";
const API_KPI_DAY = XT + "xtop.performance.fs.opp.perfDetail.queryDetailList/1.0";
// v3.58.29：同步导出接口——一次请求返回整张骑手日明细 xlsx（base64），替代 10 页分页
const API_KPI_EXPORT = XT + "xtop.performance.fs.opp.perfDetail.exportDetail/1.0";
// v3.58.30：T0 的「橙色风暴」= 服务奖惩 → 橙色风暴（风控抽检），服务端实时数据
const API_QC_LIST = "https://httpizza.ele.me/alsc-lpd-omp-inspection-prod/qc/fs/judgement/queryQcList";
const PAGE_SIZE = 90;
const THROTTLE_MS = 1200;
const HISTORY_DAYS = 90;
const SITE_AREA_KEY = "wb_site_area_v1";   // 站点 → 商圈片（从运单采集，换账号也能自动识别）

/** 读取本机缓存的「站点 → 商圈片」映射。 */
function loadSiteArea() {
  try {
    const o = JSON.parse(localStorage.getItem(SITE_AREA_KEY) || "{}");
    return o && typeof o === "object" && !Array.isArray(o) ? o : {};
  } catch (e) { return {}; }
}
/** 从运单行里补充映射（teamName + merchantBusDistrictName）。 */
function mergeSiteArea(rows) {
  const cur = loadSiteArea();
  let changed = 0;
  for (const r of rows || []) {
    const t = String((r && r.teamName) || "").trim();
    const d = String((r && r.merchantBusDistrictName) || "").trim();
    if (t && d && cur[t] !== d) { cur[t] = d; changed++; }
  }
  if (changed) { try { localStorage.setItem(SITE_AREA_KEY, JSON.stringify(cur)); } catch (e) { /* ignore */ } }
  return cur;
}

const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fmt = (n) => String(Math.round(Number(n || 0)));
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const int = (v) => String(Math.round(num(v)));
// 与截图一致：整数不补 .0（95%、100%、102.3%、400%）
const attPct = (n) => {
  const v = Math.round(Number(n || 0) * 10) / 10;
  return (Number.isInteger(v) ? String(v) : v.toFixed(1)) + "%";
};
// 商圈片全名 -> 表内简称（福州台江区台江商圈片 -> 台江区台江）
const shortArea = (s) => String(s).replace(/^福州/, "").replace(/商圈片$/, "").replace(/商圈$/, "");
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g,
  (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const dateStrOf = (d) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const todayStr = () => dateStrOf(new Date());
// 用本地时间做日期加减，避免 toISOString 的 UTC 偏移把 T-1 算错
const shiftDate = (date, days) => {
  const [y, m, d] = String(date).split("-").map(Number);
  return dateStrOf(new Date(y, m - 1, d + days));
};
const validDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || "")) && !isNaN(new Date(s + "T00:00:00").getTime());
const hhmm = (d) => d.toTimeString().slice(0, 5);

// ---------------------------------------------------------------- v3.20.0 时段权重
// 固定 11 个 KPI 时段（与 assess.js PERIOD_DEFS、schedule.js PERIOD_ORDER 完全一致）。
// 加权列固定遍历这 11 项，不随「当天只排了几个班」变化：没排的班按 100% 计入。
const ATT_PERIOD_ORDER = ["凌晨1", "凌晨2", "凌晨3", "早餐1", "早餐2", "午高峰",
  "下午茶1", "下午茶2", "晚高峰", "夜宵1", "夜宵2"];
const ATT_DEFAULT_WEIGHTS = Object.freeze({
  "凌晨1": 4, "凌晨2": 4, "凌晨3": 4, "早餐1": 4, "早餐2": 4,
  "午高峰": 30, "下午茶1": 7, "下午茶2": 7, "晚高峰": 20,
  "夜宵1": 8, "夜宵2": 8
});
const ATT_LS_WEIGHTS = "wb_sch_weights";   // 与排班模块「时段权重」面板共用同一份配置
function loadAttWeights() {
  try {
    const raw = JSON.parse(localStorage.getItem(ATT_LS_WEIGHTS) || "null");
    if (raw && typeof raw === "object") {
      const out = {};
      for (const p of ATT_PERIOD_ORDER) {
        const v = Number(raw[p]);
        out[p] = Number.isFinite(v) && v >= 0 && v <= 100 ? v : ATT_DEFAULT_WEIGHTS[p];
      }
      return out;
    }
  } catch (e) { /* 偏好损坏则用默认 */ }
  return { ...ATT_DEFAULT_WEIGHTS };
}
const attWeightSum = (w) => ATT_PERIOD_ORDER.reduce((a, p) => a + (Number(w[p]) || 0), 0);

const state = {
  via: localStorage.getItem("wb_via") || "direct",
  date: todayStr(), mode: "live",
  // 「实排达成 / 应排达成」页签：一次只看一张表，切过的选择记在本机
  view: localStorage.getItem("wb_att_view") === "due" ? "due" : "real",
  // T0 炸班明细里的「全天」默认关：一天没过完，按 6h / 18 单判「全天未达标」不准。
  // 勾选后只是粗略看一眼，不参与任何达成率计算；选择同样记在本机。
  rosterDay: localStorage.getItem("wb_att_roster_day") === "on",
  loading: false, gen: 0, errors: [], fallbackTried: false,
  schSheets: [], attSheets: [], assess: null, detailStats: null,
  reassignOrders: null, reassignError: "",   // 人工改派单（isReassign=1），仅用于全天达成剔除
  startedAt: null, finishedAt: null, dataNote: "", teamSource: "", teamCount: 0,
  memo: new Map(),  // 日期 -> 已加载的 sheets，切换日期秒回；「立即刷新」强制重拉
  teamIds: [],
  weights: loadAttWeights(),   // v3.20.0：11 时段权重，与排班模块共用、可跨页实时同步
  // T-3 / T-2 / T-1 历史异常：日期 -> Map<rid, 炸班班次数>；按日期缓存，切日期不重拉
  histFails: new Map(), histPending: new Set(), histErrors: new Map(),
  histDetail: new Map()   // 日期 -> histDayMap，点标红班次时查近三天的时长 / 完单 / 是否达标
};

function extMsg(msg) {
  try { return chrome.runtime.sendMessage(msg); }
  catch (e) { return Promise.reject(e); }
}

// ---------------------------------------------------------------- 请求体
function buildExportPayload(kind, teamIds, date) {
  const d = date || state.date || todayStr();
  // 排班导出的 endDate 要含次日才会带出排班统计表；历史日期同样适用（实测返回起止两天）
  return { params: { request: {
    teamIds,
    startDate: d,
    endDate: kind === "schedule" ? shiftDate(d, 1) : d
  } } };
}
// 只在缓存缺失时用来取 teamIds 的「当日第 1 页」，不分页、不落缓存
function buildQueryPayload(page) {
  const now = new Date();
  const start = new Date(now); start.setHours(0, 0, 0, 0);
  return { params: { request: {
    deliverTypeList: [1, 2], teamIds: [],
    trackingFinishStart: start.getTime(), trackingFinishEnd: now.getTime(),
    merchantConsumerDistanceStart: "0", merchantConsumerDistanceEnd: "999999",
    payAmountStart: "0", payAmountEnd: "999999",
    weightStart: "0", weightEnd: "999999",
    trackingFinishTimePeriodList: ["0-86400"],
    current: page, pageSize: PAGE_SIZE
  } } };
}

/** 所选日期的运单终态时间窗口：今天 00:00~现在，历史日期整天。 */
function dayWindow(date) {
  const [y, m, d] = String(date).split("-").map(Number);
  const start = new Date(y, m - 1, d, 0, 0, 0, 0);
  const end = isToday(date) ? new Date() : new Date(y, m - 1, d, 23, 59, 59, 999);
  return { start: start.getTime(), end: end.getTime() };
}

/** 只查当日「人工改派」运单（isReassign=1），用于全天达成剔除。
 *  出勤统计的全天完单 = 运单配送成功数（实测逐骑手完全相等），**没有**剔除人工改派；
 *  KPI 第十三条要求在标1–标5 里剔除。改派单一天通常只有一两百张，2~3 页就取完。 */
const MAX_REASSIGN_PAGES = 20;
async function loadReassignOrders(teamIds, date) {
  const w = dayWindow(date);
  const out = [];
  let total = 0;
  for (let page = 1; page <= MAX_REASSIGN_PAGES; page++) {
    const d = await callApi(API_QUERY, { params: { request: {
      deliverTypeList: [1, 2], teamIds: teamIds || [],
      trackingFinishStart: w.start, trackingFinishEnd: w.end,
      merchantConsumerDistanceStart: "0", merchantConsumerDistanceEnd: "999999",
      payAmountStart: "0", payAmountEnd: "999999",
      weightStart: "0", weightEnd: "999999",
      trackingFinishTimePeriodList: ["0-86400"],
      current: page, pageSize: PAGE_SIZE,
      isReassign: 1
    } } }, page === 1);
    const list = Array.isArray(d.data) ? d.data : [];
    if (typeof d.total === "number") total = d.total;
    out.push(...list);
    if (!list.length || out.length >= total) break;
    await sleep(450);
  }
  return out;
}

// ---------------------------------------------------------------- 双通道请求（与考核看板同一套）
async function rawApi(api, payload, via) {
  if (via === "bridge") {
    const resp = await extMsg({ type: "BRIDGE_API", api, payload });
    if (!resp || !resp.ok) throw new Error((resp && resp.error) || "静默桥接通道无响应");
    return resp.json;
  }
  const ctrl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), 30000) : null;
  try {
    const r = await fetch(api, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=UTF-8" },
      credentials: "include",
      referrerPolicy: "unsafe-url",
      body: JSON.stringify(payload),
      signal: ctrl ? ctrl.signal : undefined
    });
    return await r.json();
  } catch (e) {
    const msg = (e && e.name === "AbortError") ? "请求超时（30 秒）" : (e && e.message ? e.message : String(e));
    const err = new Error("直连失败：" + msg);
    err.authSuspect = true;
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
function unwrap(j) {
  if (!j || typeof j !== "object") throw new Error("接口返回的不是 JSON");
  const res = j.result;
  if (!res || typeof res !== "object") {
    const e = new Error("接口未返回业务结果（登录态失效或请求头被拒绝）");
    e.authSuspect = true; throw e;
  }
  if (String(res.code) !== "200") {
    const e = new Error(String(res.code) + (res.message ? " " + res.message : ""));
    e.code = String(res.code); throw e;
  }
  return res.data || {};
}
async function callApi(api, payload, isFirst) {
  let lastErr = null;
  let directRetried = false;
  for (let attempt = 0; attempt < 5; attempt++) {
    const ch = state.via;             // 记录本次实际用的通道，避免并发调用把 state.via 改掉后判断错
    try {
      return unwrap(await rawApi(api, payload, ch));
    } catch (e) {
      lastErr = e;
      if (e.code === "REQUEST_TOO_FREQUENT") { await sleep(1800 * (attempt + 1)); continue; }
      if (e.code === "303" || /频繁/.test(String(e.message || ""))) { await sleep(1600 * (attempt + 1)); continue; }
      if (e.code === "PAGE_SIZE_OVER_RANGE") { await sleep(1500); continue; }
      if (isFirst && state.via === "direct" && !state.fallbackTried) {
        state.fallbackTried = true;
        await switchChannel("bridge",
          "直连未成功（" + (e.message || "未知原因") + "），已自动切换到「静默桥接」：后台标签取数，不弹窗、不抢焦点。");
        continue;
      }
      // v3.57.96：桥接失败（常见于后台标签被 Chrome 休眠）→ 切回直连再试，避免整页空白
      if (ch === "bridge" && !directRetried) {
        directRetried = true;
        await switchChannel("direct",
          "后台桥接未成功（" + (e.message || "未知原因") + "），已切回直连重试。");
        continue;
      }
      throw e;
    }
  }
  throw lastErr || new Error("请求失败");
}
async function switchChannel(via, msg) {
  state.via = via;
  localStorage.setItem("wb_via", via);
  $("btn-channel").textContent = "通道：" + (via === "bridge" ? "静默桥接" : "直连");
  if (msg) showNotice(msg, "blue");
  try { await extMsg({ type: "ENSURE_RULES" }); } catch (e) { /* ignore */ }
}

// ---------------------------------------------------------------- xlsx 下载与解析
async function fetchBinary(url) {
  try {
    const r = await fetch(url, { credentials: "omit" });
    if (!r.ok) throw new Error("HTTP " + r.status);
    return await r.arrayBuffer();
  } catch (e) {
    const resp = await extMsg({ type: "FETCH_BINARY", url });
    if (!resp || !resp.ok) throw new Error("xlsx 下载失败：" + ((resp && resp.error) || e.message));
    return resp.buffer;
  }
}
async function loadExportSheet(api, kind, teamIds, date) {
  const data = await callApi(api, buildExportPayload(kind, teamIds, date), false);
  const url = (data && typeof data === "object") ? (data.url || data.downloadUrl) : data;
  if (!url || typeof url !== "string" || !/^https?:/.test(url)) {
    const label = kind === "schedule" ? "排班" : (kind === "detail" ? "历史出勤明细" : "考勤");
    throw new Error(label + "导出未返回下载链接");
  }
  const buf = await fetchBinary(url);
  return await XLSX_READER.read(buf);
}

// ---------------------------------------------------------------- 通知 / 进度
function showNotice(text, kind) {
  const n = $("notice");
  n.innerHTML = esc(text);
  n.className = "notice" + (kind === "blue" ? " blue" : "");
  n.hidden = false;
}
function clearNotice() { $("notice").hidden = true; $("notice").textContent = ""; }
function setProgress(step, total, mode) {
  const bar = $("bar");
  bar.style.width = (mode === "done" || mode === "err" ? 100 : Math.round(step / Math.max(1, total) * 100)) + "%";
  bar.className = "bar" + (mode === "done" ? " done" : "") + (mode === "err" ? " err" : "");
  $("progress-text").textContent =
    mode === "done" ? `同步完成 · ${state.date} · ${state.assess && state.assess.attendance.ok ? "两张达成表已更新" : "数据待补齐"} · ${hhmm(state.finishedAt || new Date())}` :
    mode === "err" ? "加载失败" :
    mode === "export" ? (state.mode === "history" ? "正在导出排班 / 历史时段明细…" : "正在导出排班 / 实时考勤…") :
    mode === "teams" ? "正在确定站点范围…" : "连接风神接口…";
}
function setBusy(b) { $("btn-refresh").disabled = b; $("btn-refresh").textContent = b ? "加载中…" : "立即刷新"; }

// ---------------------------------------------------------------- 计算 + 渲染
function recompute() {
  // 运单传空数组：出勤达成只依赖排班统计 + 考勤（实时快照或历史时段明细），
  // 与原考核看板的运单增量链路解耦；dateStr 传所选日期，排班统计按该日期过滤。
  // 改派单已查过才传（空数组 = 当天确实没有改派，与「没查」严格区分）；
  // 站点 → 商圈片映射来自运单缓存，换账号 / 新站点也能正确归片
  const opts = { teamDistrict: loadSiteArea() };
  if (Array.isArray(state.reassignOrders)) opts.reassignOrders = state.reassignOrders;
  state.assess = ASSESS.build([], state.schSheets, state.attSheets, state.date, XLSX_READER, opts);
  state.mode = isToday(state.date) ? "live" : "history";
  render();
}
const isToday = (d) => d === todayStr();

// ---------------------------------------------------------------- 实排 / 应排 页签切换
// 两张表只是分母不同（实排 = 排班人数，应排 = 应排人数），分子同为「有效出勤」。
// 并排竖着放要滚两遍几乎一样的数字，所以收成一组页签：默认看实排达成，点另一个换分母。
// 切换只动显示，不重新取数、不重算口径；两张表在切换前都已渲染好，点了即刻生效。
const VIEW_KEY = "wb_att_view";
function applyView() {
  const due = state.view === "due";
  $("att-title-real").hidden = due;
  $("att-title-due").hidden = !due;
  $("wrap-real").hidden = due;
  $("wrap-due").hidden = !due;
  for (const [id, on] of [["btn-view-real", !due], ["btn-view-due", due]]) {
    const b = $(id);
    if (!b) continue;
    b.classList.toggle("on", on);
    b.setAttribute("aria-selected", on ? "true" : "false");
  }
}
function setView(view) {
  const v = view === "due" ? "due" : "real";
  if (v === state.view) return;
  state.view = v;
  try { localStorage.setItem(VIEW_KEY, v); } catch (e) { /* 无痕模式忽略 */ }
  applyView();
}
function bindViewSwitch() {
  const box = $("att-switch");
  if (!box) return;
  box.addEventListener("click", (e) => {
    const b = e.target.closest && e.target.closest("button[data-view]");
    if (!b) return;
    setView(b.dataset.view);
  });
  // 页签按 ← → 也能翻，键盘操作不用去点
  box.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const next = state.view === "real" ? "due" : "real";
    setView(next);
    const b = $(next === "due" ? "btn-view-due" : "btn-view-real");
    if (b && b.focus) b.focus();
  });
}

// ---------------------------------------------------------------- T0 清单「全天」开关（v3.13.1）
// 今天还没结束，「全天」按 6h / 18 单判出来的炸班名单不准（人还在陆续上线、单还在攒）。
// 所以 T0 的炸班明细矩阵默认不给「全天」列；想粗略看可点标题右侧开关临时打开。
// 只作用于清单：矩阵表头的全天列、顶部「整商全天」概览都不动。历史日期是定稿数据，
// 开关隐藏、全天照常显示。
const ROSTER_DAY_KEY = "wb_att_roster_day";
function applyRosterDay() {
  const b = $("btn-roster-day");
  if (!b) return;
  const live = isToday(state.date);
  b.hidden = !live;                       // 历史日期不需要这个开关
  b.classList.toggle("on", state.rosterDay);
  b.setAttribute("aria-checked", state.rosterDay ? "true" : "false");
  b.title = state.rosterDay
    ? "「全天」已手动打开：今天还没结束，这批人仅供参考；点一下关掉"
    : "今天还没结束，全天按 6h / 18 单判定不准；默认关闭，打开后仅供参考";
}
function setRosterDay(on) {
  const v = !!on;
  if (v === state.rosterDay) return;
  state.rosterDay = v;
  try { localStorage.setItem(ROSTER_DAY_KEY, v ? "on" : "off"); } catch (e) { /* 无痕模式忽略 */ }
  render();   // 清单、标题、说明、底部计数一起刷新；不重新取数
}
function bindRosterDay() {
  const b = $("btn-roster-day");
  if (!b) return;
  b.addEventListener("click", () => setRosterDay(!state.rosterDay));
}

// 两张表共用同一份「有效出勤」分子：实排达成 = 有效出勤/实排，应排达成 = 有效出勤/应排。
// 分母为 0 显示「—」；未结束班次且暂无达标骑手时显示「统计中 / 未开始」。
// 炸班明细的 key 必须与 assess.js 的 attKey 一致（area + \u0001 + 时段）
const failKey = (area, per) => area + "\u0001" + per;
const TOTAL_AREA = "*";
/** 取某片区某班次的炸班列表；area 传 TOTAL_AREA 时汇总全部片区（总计行用）。 */
function failListOf(att, area, per) {
  if (area === TOTAL_AREA) {
    const out = [];
    for (const [k, list] of Object.entries((att && att.fails) || {})) {
      const i = k.indexOf("\u0001");
      if (i >= 0 && k.slice(i + 1) === per) out.push(...list);
    }
    return out;
  }
  return (att.fails && att.fails[failKey(area, per)]) || [];
}

/** 排了班但没达标的骑手数：点击单元格就展开这批人（片区行与总计行都可点） */
function attCell(c, per, mode, att, area) {
  const den = mode === "real" ? c.real : c.due;
  const rate = mode === "real" ? c.realRate : c.dueRate;
  const fails = area ? failListOf(att, area, per) : [];
  const attr = area ? ` data-area="${esc(area)}" data-per="${esc(per)}"` : "";
  const tip = `应排 ${fmt(c.due)} · 实排 ${fmt(c.real)} · 有效出勤 ${fmt(c.valid)}` +
    (fails.length ? ` · 炸班 ${fails.length} 人（点击查看明细）` : "");
  if (!(den > 0) || rate == null) return `<td class="att-cell zero"${attr} title="${esc(tip)}">—</td>`;
  if (c.valid === 0 && att.ongoing.includes(per)) {
    const label = att.noData.includes(per) ? "未开始" : "统计中";
    return `<td class="att-cell pending"${attr} title="${esc(tip)}"><b>${label}</b>` +
           `<span>${fmt(c.valid)}/${fmt(den)}</span></td>`;
  }
  const cls = rate >= 100 ? "good" : (rate >= 80 ? "warn" : "bad");
  return `<td class="att-cell ${cls}"${attr} title="${esc(tip + " · 达成 " + attPct(rate))}">` +
         `<b>${attPct(rate)}</b><span>${fmt(c.valid)}/${fmt(den)}</span></td>`;
}

// ---------------------------------------------------------------- v3.20.0 时段排班率
/**
 * Σ(时段完成率 × 时段权重) / 100，固定遍历 11 个 KPI 时段。
 *  - 已结束班次：完成率 = min(有效出勤 / 应排, 100%)（应排达成口径，与表内格子一致）
 *  - T0 未开始 / 进行中班次：达成数据还没跑出来，降级用「排班完成率」
 *    = min(排班 / 应排, 100%)，避免把未来班次算成 0% 炸班
 *  - 当天没有该班次 / 应排为 0：按 100%（与排班模块「时段排班率」同口径）
 *  - 权重合计建议 100%，不自动归一化；合计为 0 返回 null（显示「—」）
 * cells 既可以是片区行的 cells，也可以是 att.totals（两者结构相同）。
 */
function attPeriodRate(cells, att) {
  let sum = 0, sumW = 0;
  for (const p of ATT_PERIOD_ORDER) {
    const wp = Number(state.weights[p]) || 0;
    const c = cells && cells[p];
    const due = c ? Number(c.due) || 0 : 0;
    const real = c ? Number(c.real) || 0 : 0;
    const valid = c ? Number(c.valid) || 0 : 0;
    const pending = (att && att.ongoing || []).includes(p);
    const rate = due <= 0 ? 100
      : pending ? Math.min(real / due * 100, 100)
      : Math.min(valid / due * 100, 100);
    sum += rate * wp;
    sumW += wp;
  }
  return { value: sumW > 0 ? sum / 100 : null, wsum: sumW };
}
function attRateTip(r) {
  return `Σ(时段完成率 × 时段权重) / 100；已结束班次 = min(有效出勤/应排,100%)，` +
    `T0 未开始 / 进行中 = min(排班/应排,100%)，无该班次或应排 0 = 100%；` +
    `权重合计 ${attPct(r.wsum)}（与排班模块共用，可在排班模块「时段权重」面板修改）`;
}
function attRateCell(r) {
  if (!r || r.value == null) return `<td class="att-cell att-rate zero" title="权重合计为 0，暂不计算">—</td>`;
  const cls = r.value >= 100 ? "good" : (r.value >= 80 ? "warn" : "bad");
  return `<td class="att-cell att-rate ${cls}" title="${esc(attRateTip(r))}">` +
    `<b>${attPct(r.value)}</b><span>权重 ${attPct(r.wsum)}</span></td>`;
}

// T0（今天）只展示**已经结束的班次**：还没跑完的班次，人还在陆续上线、单还在攒，
// 这个时点把它算成「炸班」既不公平也没意义（11-06 快照里夜宵2 有 84 人才刚上线 10 分钟）。
// 历史日期是定稿数据，所有班次都算已结束，原样展示。
// 「全天」不是班次，矩阵表头与顶部整商全天概览仍保留（清单另按开关处理，见 rosterPeriods）。
function periodsFor(att) {
  if (!isToday(state.date)) return att.periods.slice();
  const ongoing = att.ongoing || [];
  return att.periods.filter((p) => p === "全天" || !ongoing.includes(p));
}

// 显式传进来的数组（哪怕是空数组）都按「过滤后的班次」用；只有不传时才退回全量。
// 清早一个班次都没跑完时过滤结果可能是空数组，不能用 truthy 判断把它丢回全量。
const pickP = (att, periods) => Array.isArray(periods) ? periods : att.periods;

// 清单专用：在矩阵班次的基础上，T0 且开关关闭时再去掉「全天」。
function rosterPeriods(att, periods) {
  const P = pickP(att, periods);
  if (!isToday(state.date) || state.rosterDay) return P;
  return P.filter((p) => p !== "全天");
}

// 全天口径下有多少炸班人次（用于清单说明与底部计数）
function dayFailCount(att) {
  let n = 0;
  for (const [k, list] of Object.entries(att.fails || {})) {
    const cut = k.indexOf("\u0001");
    if (cut >= 0 && k.slice(cut + 1) === "全天") n += list.length;
  }
  return n;
}

function renderAttTable(id, att, mode, periods) {
  const P = pickP(att, periods);
  // 总宽仍锁 1218px（导出图宽度不变）：末列「时段排班率」固定 112px，其余班次均分，字号保持常规
  // 表宽跟随页面可用宽度：前两列固定，其余班次均分剩余空间，右侧空白不再留
  const firstW = 210, rateW = 112, kpiW = 104;
  const cols = `<colgroup><col style="width:${firstW}px">` +
    P.map(() => "<col>").join("") +
    `<col style="width:${rateW}px"><col style="width:${kpiW}px"><col style="width:${kpiW}px"></colgroup>`;
  const rateHeadTip = attRateTip({ wsum: attWeightSum(state.weights) });
  const head = `<thead><tr><th>团队名称</th>` + P.map((p) => {
    const st = att.standards[p];
    const hint = p === "全天"
      ? "全天：有效在线≥6小时 且 完单≥18单"
      : `有效在线≥${(st && st.timeMin) || 0}分钟 且 完单≥${(st && st.orders) || 0}单`;
    return `<th title="${esc(hint)}">${esc(p)}</th>`;
  }).join("") + `<th class="att-rate" title="${esc(rateHeadTip)}">时段排班率</th>` +
    `<th class="att-kpi-col" title="达标异常：全天出勤完成（是否有效出勤=1），但 KPI 骑手日明细的骑手达标标准为空">达标异常</th>` +
    `<th class="att-kpi-col" title="非排班达标：KPI 骑手日明细里「是否排班 = 否」但「骑手达标标准」为 1~5 档">非排班达标</th></tr></thead>`;
  const body = ["<tbody>"];
  for (const r of att.rows) {
    body.push(`<tr><td class="name" title="${esc(r.area)}">${esc(shortArea(r.area))}</td>` +
      P.map((p) => attCell(r.cells[p], p, mode, att, r.area)).join("") +
      attRateCell(attPeriodRate(r.cells, att)) + attKpiCell(r.area, "abn") +
      attKpiCell(r.area, "nonsched") + `</tr>`);
  }
  body.push(`<tr class="total"><td>总计</td>` +
    P.map((p) => attCell(att.totals[p], p, mode, att, TOTAL_AREA)).join("") +
    attRateCell(attPeriodRate(att.totals, att)) + attKpiCell("*", "abn") +
    attKpiCell("*", "nonsched") + `</tr></tbody>`);
  const t = $(id);
  // 宽度交给 CSS（width: max-content; min-width: 1218px），容器不够时左右滑动
  t.style.width = "";
  t.style.minWidth = "";
  t.innerHTML = cols + head + body.join("");
  renderKpiCells();
}

// ---------------------------------------------------------------- 炸班明细矩阵（v3.14.0）
// 一人一行 × 时段列：站点 / 姓名+id / 异常次数 / 各时段（✓ 达标、✗ 炸班、空 = 没排这个班）/
// T-3 / T-2 / T-1（大前天、前天、昨日的异常班次汇总）/ T+1排班。
// ✗ 直接来自 att.fails（与弹窗同源）；✓ 来自考勤原始表里「排班状态 = 排班」且不在 fails 的格子。
// 这样不用重算判定标准，也不会和 ASSESS.build 的口径漂移。
function scheduledSet(sheets) {
  const out = new Set();
  for (const sh of sheets || []) {
    const rows = sh && sh.rows;
    if (!rows || !rows.length) continue;
    const head = rows[0].map((x) => String(x == null ? "" : x).trim());
    const iR = head.indexOf("骑手id"), iS = head.indexOf("排班状态"), iP = head.indexOf("时段");
    if (iR < 0 || iS < 0 || iP < 0) continue;
    for (const r of rows.slice(1)) {
      if (String(r[iS] == null ? "" : r[iS]).trim() !== "排班") continue;
      const rid = String(r[iR] == null ? "" : r[iR]).trim();
      const per = String(r[iP] == null ? "" : r[iP]).trim();
      if (rid && per) out.add(rid + "\u0001" + per);
    }
  }
  return out;
}

function splitShifts(v) {
  const s = String(v == null ? "" : v).trim();
  if (!s || /^(休息|未排班|无|-|—)$/.test(s)) return [];
  return s.split(/[、,，\/|;；\s]+/).map((x) => x.trim()).filter(Boolean);
}

/** 排班导出 endDate 已含次日，xlsx 天然带回所选日（T）+ 次日（T+1）的骑手排班，0 额外请求 */
function tomorrowSchedule(schSheets, date) {
  const target = shiftDate(date, 1);
  const out = new Map();
  for (const sh of schSheets || []) {
    const rows = sh && sh.rows;
    if (!rows || !rows.length) continue;
    const head = rows[0].map((x) => String(x == null ? "" : x).trim());
    const iR = head.indexOf("骑手id");
    if (iR < 0) continue;
    // 行式：日期 / 骑手id / 排班
    const iD = head.indexOf("日期"), iA = head.indexOf("排班");
    if (iD >= 0 && iA >= 0) {
      for (const r of rows.slice(1)) {
        if (String(r[iD] == null ? "" : r[iD]).slice(0, 10) !== target) continue;
        const rid = String(r[iR] == null ? "" : r[iR]).trim();
        if (rid) out.set(rid, splitShifts(r[iA]));
      }
      if (out.size) return out;
    }
    // 宽式：表头形如 "2026-11-07 周六"
    const col = head.findIndex((h) => h.slice(0, 10) === target);
    if (col >= 0) {
      for (const r of rows.slice(1)) {
        const rid = String(r[iR] == null ? "" : r[iR]).trim();
        if (rid) out.set(rid, splitShifts(r[col]));
      }
      if (out.size) return out;
    }
  }
  return out;
}

// 与 assess.js parseDur 同款：「2小时26分钟」/「2:26」/纯分钟，统一换算成分钟
// 与 assess.js parseDur 完全同口径（返回分钟）：只认「2小时26分钟」这种文本，
// 纯数字 / "2:26" 一律当 0 —— 否则 T-3/T-2/T-1 的判定会和当天 build() 漂移。
function parseDurMin(v) {
  const t = String(v == null ? "" : v).trim();
  if (!t) return 0;
  const h = /(\d+)\s*小时/.exec(t), m = /(\d+)\s*分钟?/.exec(t);
  if (!h && !m) return 0;
  return (h ? Number(h[1]) : 0) * 60 + (m ? Number(m[1]) : 0);
}

/** 历史某天的「骑手 × 班次」判定明细：rid -> Map<班次, {min, orders, ok}>。
 *  达标的行也留着（追溯弹窗要显示「是否达标」），全天行不算班次。 */
function histDayMap(sheets, standards) {
  const out = new Map();
  const defs = (typeof ASSESS !== "undefined" && ASSESS.PERIOD_DEFS) || [];
  for (const sh of sheets || []) {
    const rows = sh && sh.rows;
    if (!rows || !rows.length) continue;
    const head = rows[0].map((x) => String(x == null ? "" : x).trim());
    const iR = head.indexOf("骑手id"), iS = head.indexOf("排班状态"), iP = head.indexOf("时段");
    const iV = head.indexOf("时段有效在线时长"), iO = head.indexOf("时段完单量");
    if (iR < 0 || iS < 0 || iP < 0) continue;
    for (const r of rows.slice(1)) {
      if (String(r[iS] == null ? "" : r[iS]).trim() !== "排班") continue;
      const rid = String(r[iR] == null ? "" : r[iR]).trim();
      const per = String(r[iP] == null ? "" : r[iP]).trim();
      if (!rid || !per || per === "全天") continue;
      const std = (standards && standards[per]) || defs.find((d) => d.name === per);
      if (!std) continue;
      const min = parseDurMin(iV >= 0 ? r[iV] : "");
      const orders = iO >= 0 ? (Number(r[iO]) || 0) : 0;
      const ok = min >= std.timeMin && orders >= std.orders;
      if (!out.has(rid)) out.set(rid, new Map());
      const m = out.get(rid), old = m.get(per);
      // 同一骑手同一时段多行时保留「更好」的那次，与 ASSESS.build 的取法一致
      if (!old || min > old.min || orders > old.orders) m.set(per, { min, orders, ok });
    }
  }
  return out;
}

/** T-3 / T-2 / T-1 单元格用的汇总：每人当天炸班班次数 */
function histCounts(dayMap) {
  const out = new Map();
  for (const [rid, m] of dayMap) {
    let n = 0;
    for (const rec of m.values()) if (!rec.ok) n++;
    if (n) out.set(rid, n);
  }
  return out;
}

function failRowsOf(att, periods) {
  const areaIdx = new Map((att.rows || []).map((r, i) => [r.area, i]));
  const allow = new Set(pickP(att, periods));
  const out = [];
  for (const [k, list] of Object.entries(att.fails || {})) {
    const cut = k.indexOf("\u0001");
    const area = k.slice(0, cut), per = k.slice(cut + 1);
    if (!allow.has(per)) continue;          // T0 未结束的班次不进清单
    for (const x of list) {
      out.push({ ...x, area, per,
        ai: areaIdx.has(area) ? areaIdx.get(area) : 99 });
    }
  }
  out.sort((a, b) => (a.ai - b.ai) || (a.min - b.min) ||
    (a.orders - b.orders) || String(a.name || a.rid).localeCompare(String(b.name || b.rid), "zh"));
  return out;
}

/** 把「片区 × 班次」的 fails 重组成「一人一行」的矩阵行；异常次数 = 这一行可见 ✗ 的个数 */
function matrixRows(att, periods) {
  const P = pickP(att, periods);
  const failRows = failRowsOf(att, P);
  const sched = scheduledSet(state.attSheets);
  const bad = new Map(), who = new Map();
  for (const x of failRows) {
    if (!who.has(x.rid)) who.set(x.rid, { rid: x.rid, name: x.name || "—", site: x.site || "", cuts: {} });
    const meta = who.get(x.rid);
    if (num(x.reassign) > 0) meta.cuts[x.per] = num(x.reassign);
    if (!bad.has(x.rid)) bad.set(x.rid, new Set());
    bad.get(x.rid).add(x.per);
  }
  const rows = [];
  for (const [rid, meta] of who) {
    const b = bad.get(rid);
    const cells = P.map((per) => b.has(per) ? "no" : (sched.has(rid + "\u0001" + per) ? "ok" : ""));
    // bad 一并带出去：T+1排班里与本日炸班同名的班次要标红并可点开追溯
    rows.push({ ...meta, bad: b, cells, cnt: cells.filter((c) => c === "no").length });
  }
  rows.sort((a, b) => (b.cnt - a.cnt) || String(a.site).localeCompare(String(b.site), "zh")
    || String(a.name).localeCompare(String(b.name), "zh") || String(a.rid).localeCompare(String(b.rid)));
  return { P, rows, total: failRows.length };
}

function histCell(dateStr, rid) {
  if (state.histPending.has(dateStr)) return "…";
  const m = state.histFails.get(dateStr);
  return m ? fmt(m.get(rid) || 0) : "—";
}

function renderRosterMatrix(att, periods) {
  const box = $("fail-roster"), tbl = $("table5");
  const { P, rows, total } = matrixRows(att, periods);
  const live = isToday(state.date);
  const dayOff = live && !state.rosterDay;      // T0 的「全天」是否被关掉
  const dayN = dayFailCount(att);
  const tomorrow = tomorrowSchedule(state.schSheets, state.date);
  const hDates = [-3, -2, -1].map((k) => shiftDate(state.date, k));
  const colCount = P.length + 7;

  if (!rows.length) {
    // 清早把「全天」关掉后，可能一个已结束班次都还没炸班；别把整块藏掉，
    // 否则用户连「打开全天」的开关都点不到。给一句空态，开关留在标题右侧。
    if (dayOff && dayN > 0) {
      box.hidden = false;
      $("fr-title").textContent = "炸班明细 · 已结束班次暂无炸班（全天未结束，已默认关闭）";
      $("fr-note").innerHTML = "今天还没有已结束班次的炸班记录；全天口径要等当天跑完才准，" +
        `想粗略看可点标题右侧的 <b>显示全天</b>（${fmt(dayN)} 人次，仅供参考）。`;
      tbl.innerHTML = `<tbody><tr><td class="fr-empty" colspan="${colCount}">— 已结束班次暂无炸班 —</td></tr></tbody>`;
      return 0;
    }
    box.hidden = true; tbl.innerHTML = ""; return 0;
  }
  box.hidden = false;

  $("fr-title").textContent =
    `炸班明细 · 共 ${rows.length} 人 / ${total} 个炸班班次` + (dayOff ? " · 不含全天" : "");

  const tips = [
    `一人一行：<i class="mk ok">✓</i> 该班次达标、<i class="mk no">✗</i> 炸班、空白为没排这个班；` +
    `<b>异常次数</b> = 这一行 ✗ 的个数。` +
    `T-3 / T-2 / T-1 分别是大前天 / 前天 / 昨日的炸班班次汇总（— 为明细未取到），` +
    `「T+1排班」中 T = 当前所选日期，显示的是 T 的次日（T+1）排班；查历史日期时是「该日 + 1 天」，不是真实的明天，数据取自排班导出的次日每人时段。`
  ];
  if (live) {
    const skipped = att.periods.filter((p) => p !== "全天" && (att.ongoing || []).includes(p));
    tips.push(skipped.length
      ? `今天只列 <b>已结束</b> 的班次，${skipped.join("、")} 还没跑完（人还在陆续上线），结束后会自动出现在这里。`
      : "今天所有班次都已结束，下面是这些班次的完整名单。");
  }
  if (dayOff) {
    tips.push(dayN > 0
      ? `<b>「全天」已默认关闭</b>：今天还没过完，按 6h / 18 单判「全天未达标」不准，${fmt(dayN)} 人次暂不列入；想粗略看可点标题右侧开关（仅供参考）。`
      : `<b>「全天」已默认关闭</b>：今天还没过完，全天口径不准，想粗略看可点标题右侧开关。`);
  } else if (P.includes("全天")) {
    tips.push(live
      ? "「全天」列为手动打开：今天还没结束，这一列仅供参考。"
      : "「全天」列是整天口径，与各班次列并列展示。");
  }
  tips.push("T+1排班按班次拆开显示：与本日炸班班次同名的标红，点标红班次可看该骑手近三天这个班次的日期 / 是否达标 / 有效时长 / 有效完单。");
  tips.push("名单取自考勤「排班状态 = 排班」的记录，与排班统计的「排班人数」可能差 1–2 人。");
  if (att.reassign && att.reassign.orders > 0) {
    tips.push(`<b>全天达成已剔除人工改派单</b>：✗ 右上角的 <em class="rm-cut">−N</em> 表示该骑手全天单据里被剔除的改派成功单数。`);
  }
  $("fr-note").innerHTML = tips.join(" ");

  // 列宽自适应：不写死 colgroup，交给 table-layout:auto 按内容分列；
  // 「T+1排班」允许整段换行，宁可把行撑高也不截断。
  const head = `<thead><tr><th>站点</th><th>姓名+id</th><th class="num">异常次数</th>` +
    P.map((p) => `<th class="per" title="${esc(p)}：✓ 达标 / ✗ 炸班 / 空 = 未排该班">${esc(p)}</th>`).join("") +
    `<th class="num" title="${hDates[0]} 炸班班次数">T-3</th>` +
    `<th class="num" title="${hDates[1]} 炸班班次数">T-2</th>` +
    `<th class="num" title="${hDates[2]} 炸班班次数">T-1</th>` +
    `<th title="T = 当前所选日期；T+1 = 所选日期的次日排班。查历史日期时显示该日 + 1 天，不是真实的明天">T+1排班</th></tr></thead>`;

  const body = ["<tbody>"];
  for (const r of rows) {
    const site = String(r.site || "").replace(/^福州/, "");
    const tm = tomorrow.get(r.rid);
    const tmText = tm ? (tm.length ? tm.join("、") : "休息") : "—";
    const tmHtml = tm && tm.length
      ? tm.map((p) => {
          const hit = r.bad.has(p);      // T+1 又排了本日炸掉的那个班 → 标红可点
          return `<span class="rm-shift${hit ? " hit" : ""}"` +
            (hit ? ` data-rid="${esc(r.rid)}" data-per="${esc(p)}" role="button" tabindex="0"` +
              ` title="${esc(p)}：本日炸班，点击查看近三天该班次追溯"` : "") +
            `>${esc(p)}</span>`;
        }).join(`<i class="rm-sep">、</i>`)
      : esc(tmText);
    body.push(`<tr>` +
      `<td class="rm-site" title="${esc(r.site)}">${esc(site)}</td>` +
      `<td class="rm-who"><b>${esc(r.name)}</b><span>${esc(r.rid)}</span></td>` +
      `<td class="num rm-cnt">${fmt(r.cnt)}</td>` +
      r.cells.map((c, i) => {
        const cutN = (r.cuts && r.cuts[P[i]]) || 0;   // 该班次被剔除的人工改派成功单
        return `<td class="rm-cell${c ? " " + c : " blank"}" data-per="${esc(P[i])}">` +
          (c === "no" ? `<i class="mk no">✗</i>` : c === "ok" ? `<i class="mk ok">✓</i>` : "") +
          (cutN > 0
            ? `<em class="rm-cut" title="该骑手 ${esc(P[i])} 完单已剔除人工改派 ${fmt(cutN)} 单">−${fmt(cutN)}</em>`
            : "") +
          `</td>`;
      }).join("") +
      hDates.map((d) => `<td class="num rm-hist" title="${d}">${histCell(d, r.rid)}</td>`).join("") +
      `<td class="rm-tmr" title="${esc(tmText)}">${tmHtml}</td></tr>`);
  }
  body.push("</tbody>");
  tbl.innerHTML = head + body.join("");
  return total;
}
/** 达标异常 / 非排班达标列：先占位，KPI 日明细到位后回填（按商圈片匹配）。 */
function attKpiCell(area, kind) {
  return `<td class="att-kpi-cell" data-kpi-area="${esc(area)}" data-kpi-kind="${esc(kind || "abn")}">—</td>`;
}
function kpiAreaKey(s) { return shortArea(String(s || "").trim()); }
function renderKpiCells() {
  const k = state.kpi || {};
  const build = (list) => {
    const byArea = new Map();
    let total = 0;
    for (const x of (list || [])) {
      const key = kpiAreaKey(x.area);
      byArea.set(key, (byArea.get(key) || 0) + 1);
      total++;
    }
    return { byArea, total };
  };
  const abn = build(k.list), non = build(k.nonSched);
  for (const td of document.querySelectorAll(".att-kpi-cell")) {
    const kind = td.dataset.kpiKind === "nonsched" ? "nonsched" : "abn";
    const src = kind === "nonsched" ? non : abn;
    const key = td.dataset.kpiArea;
    const n = key === "*" ? src.total : (src.byArea.get(kpiAreaKey(key)) || 0);
    td.textContent = (k.err || k.pending) ? "—" : (n || "—");
    td.classList.toggle("has-kpi", !k.err && !k.pending && n > 0);
    td.title = k.pending ? "T0 的 KPI 骑手日明细次日生成"
      : k.err ? "读取失败：" + k.err
      : (n ? `点击查看 ${key === "*" ? "" : shortArea(key) + " "}${kind === "nonsched" ? "非排班达标" : "达标异常"}骑手（${n} 人）` : "");
    td.dataset.kpiCount = String(n || 0);
  }
}

/** v3.57.60：KPI「UB 骑手日明细」——全天出勤完成（是否有效出勤=1）但骑手达标标准为空 = 达标异常。 */
// v3.57.94：index 14 = 是否排班（是/否），新增「非排班达标」判定用
const KPI_DAY_IDX = { day: 0, area: 6, agency: 4, rid: 7, name: 8, orders: 9, online: 11,
  valid: 12, sched: 14, standard: 15, quitOther: 17, quitArea: 18, delivered: 19, spec: 21, gear: 25 };
function kpiCell(r, i) {
  const c = r && r[i];
  return String(c && c.content != null ? c.content : "").trim();
}
const KPI_LS = "wb_att_kpi_v3";
const KPI_COOL_KEY = "wb_att_kpi_cool_v1";   // 接口限流冷却截止时间（毫秒），冷却期内不再请求
function loadKpiCache(date) {
  try {
    const o = JSON.parse(localStorage.getItem(KPI_LS) || "null");
    if (!o || o.date !== date || !Array.isArray(o.list)) return null;
    if (o.raw !== undefined && !(num(o.raw) > 0)) return null;
    // 旧格式缓存没有 raw，且两个名单都为空 —— 多半是限流时的空缓存，直接丢弃
    if (o.raw === undefined && !o.list.length && !(Array.isArray(o.nonSched) && o.nonSched.length)) return null;
    return o;
  } catch (e) { return null; }
}
function saveKpiCache(date, list, nonSched, rawCount) {
  // 0 行多半是被限流 / 数据未生成，不写入缓存，避免下次直接显示 0
  if (!(num(rawCount) > 0)) return;
  try {
    localStorage.setItem(KPI_LS, JSON.stringify({ date, ts: Date.now(), list, nonSched, raw: num(rawCount) }));
  } catch (e) { /* ignore */ }
}

/** KPI 日明细走 SW 代理（不经桥接标签，也不受页面通道影响）。 */
async function kpiViaProxy(payload) {
  const r = await extMsg({ type: "FETCH_PROXY", url: API_KPI_DAY, method: "POST",
    headers: { "Content-Type": "text/plain;charset=UTF-8" }, body: JSON.stringify(payload) });
  if (!r || r.text == null) throw new Error((r && r.error) || "代理请求失败");
  let j = null;
  try { j = JSON.parse(r.text); } catch (e) { /* ignore */ }
  const res = j && j.result;
  if (!res || String(res.code) !== "200") {
    throw new Error((res && (res.message || res.code)) || (j && (j.msg || j.message)) || ("HTTP " + r.status));
  }
  return res.data || {};
}

/** base64 → ArrayBuffer（同步导出返回的 xlsx 内容）。 */
function b64ToBuffer(b64) {
  const bin = atob(String(b64 || ""));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}
/** 有效在线时长：秒数 / "9小时47分" / "09:47" 都能解析成秒。 */
function parseKpiDur(v) {
  const s = String(v == null ? "" : v).trim();
  if (!s) return 0;
  if (/^\d+(\.\d+)?$/.test(s)) return Number(s);
  const c = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(s);
  if (c) return Number(c[1]) * 3600 + Number(c[2]) * 60 + Number(c[3] || 0);
  const h = /(\d+)\s*小时/.exec(s), m = /(\d+)\s*分/.exec(s), sec = /(\d+)\s*秒/.exec(s);
  return (h ? Number(h[1]) * 3600 : 0) + (m ? Number(m[1]) * 60 : 0) + (sec ? Number(sec[1]) : 0);
}
/** 解析同步导出的 xlsx：按列名取数，输出与分页接口同样的对象结构。 */
function parseKpiExportSheets(sheets) {
  let best = null;
  for (const sh of sheets || []) {
    const rows = sh && sh.rows;
    if (!rows || rows.length < 2) continue;
    for (let h = 0; h < Math.min(5, rows.length); h++) {
      const header = (rows[h] || []).map((x) => String(x == null ? "" : x).trim());
      if (header.includes("骑手ID") || header.includes("骑手id")) {
        best = { rows, header, start: h + 1 };
        break;
      }
    }
    if (best) break;
  }
  if (!best) return [];
  const col = Object.create(null);
  best.header.forEach((h, i) => { if (h && col[h] === undefined) col[h] = i; });
  const pick = (...names) => { for (const n of names) if (col[n] != null) return col[n]; return -1; };
  const iRid = pick("骑手ID", "骑手id");
  const iName = pick("骑手姓名", "骑手名称");
  const iArea = pick("商圈片名称", "商圈名称");
  const iOrders = pick("完单量");
  const iValid = pick("是否有效出勤");
  const iSched = pick("是否排班");
  const iStd = pick("骑手达标标准");
  const iDeliv = pick("考核_妥投单量_不含改派单", "妥投单量");
  const iOnline = pick("有效在线时长");
  const iQuitO = pick("同城异商最后离职日期");
  const iQuitA = pick("同商异片最后离职日期");
  const iSpec = pick("投机单量");
  const iGear = pick("是否装备抽检不通过骑手");
  const cell = (r, i) => (i >= 0 && r[i] != null ? String(r[i]).trim() : "");
  const yes = (v) => v === "1" || v === "是" || v === "true" || v === "Y";
  if (iRid < 0) return [];
  const out = [];
  for (const r of best.rows.slice(best.start)) {
    const rid = cell(r, iRid);
    if (!rid) continue;
    out.push({
      rid, name: cell(r, iName), area: cell(r, iArea),
      orders: num(cell(r, iOrders)), online: parseKpiDur(cell(r, iOnline)),
      valid: yes(cell(r, iValid)), sched: cell(r, iSched), standard: cell(r, iStd),
      delivered: num(cell(r, iDeliv)),
      quitOther: cell(r, iQuitO), quitArea: cell(r, iQuitA),
      spec: num(cell(r, iSpec)), gear: cell(r, iGear)
    });
  }
  return out;
}
/** T0 橙色风暴：今日抽检里「待审核 / 不合格」的骑手（通过的跳过），按骑手去重。 */
async function loadQcToday(date) {
  // v3.58.33：橙色风暴只看「抽检日期 = T0」的不通过记录（不再回溯 7 天）
  const [y, m, d] = String(date).split("-").map(Number);
  const endMs = new Date(y, m - 1, d, 23, 59, 59).getTime();
  const startMs = new Date(y, m - 1, d, 0, 0, 0).getTime();
  const out = new Map();
  for (let page = 1; page <= 10; page++) {
    const url = `${API_QC_LIST}?hitTimeStart=${startMs}&hitTimeEnd=${endMs}` +
      `&pageIndex=${page}&pageSize=100&status=unqualified`;
    const res = await fetch(url, { credentials: "include", referrerPolicy: "unsafe-url" });
    const j = await res.json();
    const d0 = j && j.data;
    const list = d0 && Array.isArray(d0.data) ? d0.data : [];
    for (const x of list) {
      if (!x || x.knightId == null) continue;
      if (String(x.status) !== "unqualified") continue;   // 只认「不通过」
      if (String(x.qcTypeName || "") !== "装备抽检") continue;  // v3.58.32：只看装备抽检
      const rid = String(x.knightId);
      const hit = x.hitTime ? new Date(x.hitTime) : null;
      const hitDay = hit ? `${hit.getFullYear()}-${String(hit.getMonth() + 1).padStart(2, "0")}-${String(hit.getDate()).padStart(2, "0")}` : "";
      const team = String(x.teamName || "");
      const area = (ASSESS && ASSESS.SITE_TO_AREA && ASSESS.SITE_TO_AREA[team])
        || loadSiteArea()[team] || team;
      const reason = (Array.isArray(x.reasons) ? x.reasons : [])
        .map((r) => String((r && (r.reasonName || r.description)) || "").trim())
        .filter(Boolean).join("；");
      const item = {
        rid, name: String(x.knightName || ""), area,
        orders: 0, online: 0, valid: false, sched: "—", standard: "",
        delivered: 0, quitOther: "", quitArea: "", spec: 0, gear: "",
        qc: true,
        qcText: `装备抽检 · 不通过${reason ? " · " + reason : ""}${hitDay ? "（" + hitDay + "）" : ""}`,
        qcReason: reason,
        teamName: team, qcDay: hitDay, punishTime: x.punishTime || 0
      };
      const prev = out.get(rid);
      if (!prev || (item.punishTime > (prev.punishTime || 0))) out.set(rid, item);
    }
    if (!list.length || (d0.total && page * 100 >= d0.total)) break;
    await sleep(250);
  }
  return [...out.values()];
}

/** 同步导出当天骑手日明细（一次请求），失败/数据过大返回 null 走分页兜底。 */
async function loadKpiViaExport(date) {
  const [y, m, d] = String(date).split("-").map(Number);
  const start = new Date(y, m - 1, d, 0, 0, 0).getTime();
  const end = new Date(y, m - 1, d, 23, 59, 59).getTime();
  const payload = { params: { request: {
    planType: "UPLUS_AGENCY", tabCode: "RIDER_DAY_DATA_UB", queryParam: { ds: [start, end] }
  } } };
  const BACKOFF = [8000, 12000, 20000, 30000];
  let lastErr = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const r = await fetch(API_KPI_EXPORT, {
        method: "POST", headers: { "Content-Type": "text/plain;charset=UTF-8" },
        credentials: "include", referrerPolicy: "unsafe-url", body: JSON.stringify(payload)
      });
      const j = await r.json();
      const res = j && j.result;
      const data = res && res.data;
      if (res && String(res.code) === "200" && data && data.data) {
        const sheets = await XLSX_READER.read(b64ToBuffer(data.data));
        return parseKpiExportSheets(sheets);
      }
      const msg = (res && res.message) || (j && (j.msg || j.message)) || "同步导出失败";
      if (/频繁|FREQUENT/i.test(msg)) { lastErr = new Error(msg); await sleep(BACKOFF[attempt] || 30000); continue; }
      return null;   // DATA_NOT_TOO_MUCH / EXPORT_SUCCESS 等 → 分页兜底
    } catch (e) {
      lastErr = e;
      await sleep(2000);
    }
  }
  throw lastErr || new Error("同步导出失败");
}

/** KPI 单页请求：限流按 8/12/20/30/45 秒退避，非限流错误改走 SW 代理。 */
async function kpiFetchPage(payload) {
  let lastErr = null;
  const isFreq = (m) => /频繁|FREQUENT|TOO_FREQUENT/i.test(String(m || ""));
  const BACKOFF = [8000, 12000, 20000, 30000, 45000];
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const r = await fetch(API_KPI_DAY, {
        method: "POST", headers: { "Content-Type": "text/plain;charset=UTF-8" },
        credentials: "include", referrerPolicy: "unsafe-url", body: JSON.stringify(payload)
      });
      const j = await r.json();
      const res = j && j.result;
      if (!res) throw new Error("接口未返回业务结果");
      if (String(res.code) !== "200") {
        const m = res.message || String(res.code);
        if (isFreq(m)) { lastErr = new Error(m); await sleep(BACKOFF[attempt] || 45000); continue; }
        throw new Error(m);
      }
      return res.data || {};
    } catch (e) {
      lastErr = e;
      const m = String((e && e.message) || e);
      if (isFreq(m)) { await sleep(BACKOFF[attempt] || 45000); continue; }
      try {
        return await kpiViaProxy(payload);
      } catch (e2) {
        lastErr = e2;
        const m2 = String((e2 && e2.message) || e2);
        if (isFreq(m2)) { await sleep(BACKOFF[attempt] || 45000); continue; }
        throw e2;
      }
    }
  }
  throw lastErr || new Error("KPI 明细请求失败");
}

async function loadKpiDay(date) {
  // v3.58.29：优先一次请求导出整表（正常 1~2 秒），拿不到再走分页
  try {
    const rows = await loadKpiViaExport(date);
    if (rows && rows.length) return rows;
  } catch (e) { /* 同步导出失败 → 分页兜底 */ }
  const [y, m, d] = String(date).split("-").map(Number);
  const start = new Date(y, m - 1, d, 0, 0, 0).getTime();
  const end = new Date(y, m - 1, d, 23, 59, 59).getTime();
  const rows = [];
  for (let page = 1; page <= 30; page++) {
    const payload = { params: { request: {
      queryParam: { ds: [start, end] }, planType: "UPLUS_AGENCY",
      tabCode: "RIDER_DAY_DATA_UB", pageIndex: page, pageSize: 100
    } } };
    const data = await kpiFetchPage(payload);
    const list = Array.isArray(data && data.data) ? data.data : [];
    rows.push(...list);
    if (!list.length || rows.length >= num(data && data.total)) break;
    await sleep(350);            // 与 v3.57.x 一致：正常情况约 4~6 秒拉完 10 页
  }
  return rows.map((r) => ({
    rid: kpiCell(r, KPI_DAY_IDX.rid),
    name: kpiCell(r, KPI_DAY_IDX.name),
    area: kpiCell(r, KPI_DAY_IDX.area),
    agency: kpiCell(r, KPI_DAY_IDX.agency),
    orders: num(kpiCell(r, KPI_DAY_IDX.orders)),
    online: num(kpiCell(r, KPI_DAY_IDX.online)),
    valid: kpiCell(r, KPI_DAY_IDX.valid) === "1",
    sched: kpiCell(r, KPI_DAY_IDX.sched),
    standard: kpiCell(r, KPI_DAY_IDX.standard),
    quitOther: kpiCell(r, KPI_DAY_IDX.quitOther),
    quitArea: kpiCell(r, KPI_DAY_IDX.quitArea),
    delivered: num(kpiCell(r, KPI_DAY_IDX.delivered)),
    spec: num(kpiCell(r, KPI_DAY_IDX.spec)),
    gear: kpiCell(r, KPI_DAY_IDX.gear)
  }));
}
/** KPI 骑手日明细的「有效在线时长」单位是秒。 */
function kpiDurText(sec) {
  const n = num(sec);
  if (!n) return "0";
  const h = Math.floor(n / 3600), m = Math.round((n % 3600) / 60);
  return h ? `${h}小时${m ? m + "分" : ""}` : `${m}分钟`;
}
async function refreshKpiAbnormal(date, force) {
  // v3.58.30：T0 的 KPI 日明细次日才生成，当天改为取「橙色风暴」（风控抽检）里待审核 / 不合格的骑手
  if (isToday(date)) {
    const qcCache = loadKpiCache(date);
    if (!force && qcCache && Date.now() - qcCache.ts < 10 * 60 * 1000) {
      state.kpi = { date, list: qcCache.list, nonSched: [], err: "", qc: true, cachedAt: qcCache.ts };
      state.kpiAt = Date.now();
      renderKpiAbnormal();
      renderKpiCells();
      return;
    }
    if (state.kpiLoadingDate === date && !force) return;
    state.kpiLoadingDate = date;
    state.kpiLoadingAt = Date.now();
    const token = (state.kpiToken = (state.kpiToken || 0) + 1);
    try {
      const list = await loadQcToday(date);
      if (token !== state.kpiToken) return;
      state.kpi = { date, list, nonSched: [], err: "", qc: true };
      state.kpiAt = Date.now();
      saveKpiCache(date, list, [], list.length || 1);
    } catch (e) {
      if (token !== state.kpiToken) return;
      const old = loadKpiCache(date);
      state.kpi = old
        ? { date, list: old.list, nonSched: [], err: "", qc: true, cachedAt: old.ts, warn: String((e && e.message) || e) }
        : { date, list: [], nonSched: [], err: String((e && e.message) || e) };
      state.kpiAt = Date.now();
    } finally {
      if (token === state.kpiToken) { state.kpiLoadingDate = ""; state.kpiLoadingAt = 0; }
    }
    renderKpiAbnormal();
    renderKpiCells();
    return;
  }
  // 限流冷却期内直接给结论，不再打接口（手动点击重试可绕过）
  if (!force) {
    let until = 0;
    try { until = num(localStorage.getItem(KPI_COOL_KEY)); } catch (e) { /* ignore */ }
    if (until > Date.now()) {
      const old0 = loadKpiCache(date);
      if (old0) {
        state.kpi = { date, list: old0.list, nonSched: old0.nonSched, err: "", cachedAt: old0.ts, warn: "接口限流中" };
      } else {
        state.kpi = { date, list: [], nonSched: [], err: `接口限流，预计 ${hhmm(new Date(until))} 后恢复`, coolUntil: until };
      }
      state.kpiAt = Date.now();
      renderKpiAbnormal();
      renderKpiCells();
      return;
    }
  }
  // v3.58.12：KPI 日明细要翻十几页，render() 每次都会调到；同一天 5 分钟内直接复用，
  // 失败后 60 秒内不再重试，避免反复触发限流导致「读取失败」。
  const k = state.kpi;
  const age = Date.now() - (state.kpiAt || 0);
  if (!force && k && k.date === date) {
    if (!k.err && age < 5 * 60 * 1000) { renderKpiAbnormal(); renderKpiCells(); return; }
    if (k.err && age < 60 * 1000) { renderKpiAbnormal(); renderKpiCells(); return; }
  }
  const cache = loadKpiCache(date);
  const cacheAge = cache ? Date.now() - cache.ts : Infinity;
  if (!force && cache && cacheAge < 2 * 60 * 60 * 1000) {
    state.kpi = { date, list: cache.list, nonSched: cache.nonSched, err: "", cachedAt: cache.ts };
    state.kpiAt = Date.now();
    renderKpiAbnormal();
    renderKpiCells();
    return;
  }
  if (state.kpiLoadingDate === date && !force) {
    // v3.58.13：请求卡死时不能让状态永远停在「…」——超过 90 秒视为失效，允许重来
    if (Date.now() - (state.kpiLoadingAt || 0) < 90 * 1000) return;
  }
  state.kpiLoadingDate = date;
  state.kpiLoadingAt = Date.now();
  const token = (state.kpiToken = (state.kpiToken || 0) + 1);
  const link = $("kpi-abn");
  if (link) { link.textContent = "…"; link.classList.remove("is-err"); }
  try {
    const all = await loadKpiDay(date);
    if (token !== state.kpiToken) return;
    if (!all.length) throw new Error("KPI 明细返回 0 行（多为接口限流或当日数据未生成）");
    const list = all.filter((x) => x.valid && !x.standard);
    // 非排班达标：是否排班 = 否，但骑手达标标准拿到了 1~5 档
    const nonSched = all.filter((x) => x.sched === "否" && /^[1-5]$/.test(x.standard));
    state.kpi = { date, list, nonSched, err: "", cachedAt: 0 };
    state.kpiAt = Date.now();
    saveKpiCache(date, list, nonSched, all.length);
    try { localStorage.removeItem(KPI_COOL_KEY); } catch (e) { /* ignore */ }
  } catch (e) {
    if (token !== state.kpiToken) return;
    const msg = String((e && e.message) || e);
    if (/频繁|FREQUENT|TOO_FREQUENT/i.test(msg)) {
      // 冷却 10 分钟，避免每个 render 都去撞限流
      try { localStorage.setItem(KPI_COOL_KEY, String(Date.now() + 10 * 60 * 1000)); } catch (x) { /* ignore */ }
    }
    // v3.58.22：限流时优先退回本机缓存（哪怕是旧的），别让整块变成「读取失败」
    const old = loadKpiCache(date);
    if (old) {
      state.kpi = { date, list: old.list, nonSched: old.nonSched, err: "", cachedAt: old.ts, warn: msg };
    } else {
      state.kpi = { date, list: [], nonSched: [], err: msg };
    }
    state.kpiAt = Date.now();
  } finally {
    // 只有「当前这次」请求能清加载标记，避免旧请求把新请求的状态清掉
    if (token === state.kpiToken) { state.kpiLoadingDate = ""; state.kpiLoadingAt = 0; }
  }
  renderKpiAbnormal();
  renderKpiCells();
}
function renderKpiAbnormal() {
  const k = state.kpi || {};
  const paint = (id, n, tipZero, tipSome) => {
    const el = $(id);
    if (!el) return;
    if (k.pending) {
      el.classList.remove("is-err");
      el.textContent = "—";
      el.title = "T0 的 KPI 骑手日明细次日生成；达标异常 / 非排班达标从 T-1 开始提供";
      return;
    }
    if (k.err) {
      el.textContent = "读取失败";
      el.classList.add("is-err");
      el.title = k.err + "（点击重试）";
      return;
    }
    el.classList.remove("is-err");
    el.textContent = n;
    const cached = k.cachedAt ? `；数据来自 ${hhmm(new Date(k.cachedAt))} 缓存` : "";
    el.title = (n ? tipSome : tipZero) + cached + (k.warn ? `；接口提示：${k.warn}` : "");
  };
  paint("kpi-abn", (k.list || []).length, "没有达标异常骑手", "点击查看达标异常骑手明细");
  paint("kpi-nonsched", (k.nonSched || []).length, "没有非排班达标骑手", "点击查看非排班达标骑手明细");
}
function openKpiModal(area, kind) {
  const k = state.kpi || {};
  const isNon = kind === "nonsched";
  const src = isNon ? (k.nonSched || []) : (k.list || []);
  if (!src.length) return;
  const modal = $("kpi-modal");
  if (!modal) return;
  const list = area && area !== "*"
    ? src.filter((x) => kpiAreaKey(x.area) === kpiAreaKey(area))
    : src.slice();
  if (!list.length) return;
  const areaLabel = area && area !== "*" ? shortArea(area) + " · " : "";
  if (k.qc) {
    $("kpi-title").textContent = `橙色风暴 · ${areaLabel}${list.length} 人`;
    $("kpi-sub").textContent = `${k.date} · 当日风控抽检「不通过」的骑手（按抽检日期匹配）`;
    $("kpi-tip").innerHTML = "来源：服务奖惩 → <b>橙色风暴</b>（风控抽检）。判定：抽检日期 = 所选日期，且抽检状态 = <b>不通过</b>；同一骑手多条只取最近一次。";
  } else if (isNon) {
    $("kpi-title").textContent = `非排班达标 · ${areaLabel}${list.length} 人`;
    $("kpi-sub").textContent = `${k.date} · KPI 骑手日明细「是否排班 = 否」但「骑手达标标准」为 1~5 档`;
    $("kpi-tip").innerHTML = "判定：骑手日明细 <b>是否排班 = 否</b> 且 <b>骑手达标标准 ∈ 1~5</b>。" +
      "表示该骑手当天没有排班，却仍按某一档达标标准结算，建议核对排班导入与商圈片标准配置。";
  } else {
    $("kpi-title").textContent = `达标异常骑手 · ${areaLabel}${list.length} 人`;
    $("kpi-sub").textContent = `${k.date} · 全天出勤完成但 KPI 骑手日明细「骑手达标标准」为 -`;
    $("kpi-tip").innerHTML = "判定：骑手日明细 <b>是否有效出勤 = 1</b> 且 <b>骑手达标标准 / W1目标骑手数【商圈片维度】为空</b>。" +
      "通常是商圈片没绑或目标未配置，导致该骑手当天拿不到达标标准。";
  }
  const rows = list.sort((a, b) => String(a.name).localeCompare(String(b.name), "zh-CN"));
  $("kpi-tbl").innerHTML =
    "<thead><tr><th>骑手</th><th>站点 / 片区</th><th>是否排班</th><th>达标标准</th>" +
    "<th>全天有效时长</th><th>全天完单</th>" +
    "<th>妥投(不含改派)</th><th>同城异商最后离职</th><th>同商异片最后离职</th>" +
    "<th>投机单量</th><th>装备抽检不通过</th></tr></thead><tbody>" +
    rows.map((x) => "<tr>" +
      `<td>${esc(x.name || "—")}<em>${esc(x.rid)}</em></td>` +
      `<td>${esc(x.area || x.agency || "—")}</td>` +
      `<td class="${x.sched === "否" ? "kpi-gear-bad" : ""}">${esc(x.sched || "—")}</td>` +
      `<td class="${x.qc || !x.standard ? "kpi-gear-bad" : ""}">${esc(x.qc ? x.qcText : (x.standard || "—"))}</td>` +
      `<td>${esc(kpiDurText(x.online))}</td>` +
      `<td>${int(x.orders)}</td>` +
      `<td>${int(x.delivered)}</td>` +
      `<td>${esc(x.quitOther || "—")}</td>` +
      `<td>${esc(x.quitArea || "—")}</td>` +
      `<td>${int(x.spec)}</td>` +
      `<td class="${x.gear === "是" ? "kpi-gear-bad" : ""}">${esc(x.gear || "—")}</td>` +
      "</tr>").join("") + "</tbody>";
  modal.hidden = false;
}
function closeKpiModal() {
  const m = $("kpi-modal");
  if (m) m.hidden = true;
}

function render() {
  const a = state.assess;
  if (!a) return;
  const att = a.attendance;
  const now = state.finishedAt || new Date();
  const blocks = $("att-blocks");
  const history = state.mode === "history";
  const modeLabel = history ? "历史明细" : "实时快照";
  let failShown = 0, skippedPeriods = [], shownCount = 0, dayHidden = 0;

  $("mode-tag").textContent = modeLabel;
  $("mode-tag").className = "mode-tag" + (history ? " history" : "");
  if (window.WBAutoRefresh) WBAutoRefresh.setEnabled(!history);
  $("btn-today").classList.toggle("date-active", !history);
  $("btn-t1").classList.toggle("date-active", state.date === shiftDate(todayStr(), -1));
  if ($("date-picker").value !== state.date) $("date-picker").value = state.date;
  syncDateNav();
  $("doc-note").textContent = history
    ? "数据源：排班统计（应排人数 / 排班人数）+ 出勤统计历史时段明细（有效在线时长 / 完单量）；全天达成按有效在线≥6小时且完单≥18单手工判定，并剔除人工改派单（KPI 第十三条），不采用系统的全天达成标记"
    : "数据源：排班统计（应排人数 / 排班人数）+ 实时考勤（排班状态 / 时段有效在线 / 时段完单）；有效出勤按 KPI 时段标准双达标去重，全天按 6h / 18 单并剔除人工改派单";
  $("doc-foot-small").textContent = history
    ? `注：${state.date} 为历史日期，取次日定稿的时段明细，不再显示「统计中」；全天达成忽略系统的「是否达成」标记，按 6h / 18 单手工计算；两张表按当日排班实际班次动态生成列`
    : "注：考勤为当日实时快照，只列已结束的班次（未跑完的班次结束后自动出现）；下方炸班明细为「一人一行 × 时段列」矩阵，默认不含「全天」列（今天未结束，判定不准，可在清单标题右侧手动打开）；T-3 / T-2 / T-1 取近三天的出勤明细；两张表按当日排班实际班次动态生成列，宽表可左右滑动查看全部时段";

  if (!att || !att.ok) {
    // 排班 / 考勤任一侧取不到时，别把两张空表塞进「复制图片」的画面
    blocks.hidden = true;
    $("fail-roster").hidden = true;
    const why = att && att.missing.length ? att.missing.join("、") + " 未取到" : "排班 / 考勤未取到";
    $("att-kpi").innerHTML = `<span class="muted">出勤达成暂不可用：${esc(why)}</span>`;
    $("att-note").textContent = history
      ? "本页需要排班统计（应排人数 / 排班人数）与出勤统计时段明细（骑手ID / 站点 / 是否排班 / 时段 / 有效在线时长 / 完单量）同时可用；数据取到后会自动显示两张达成表。"
      : "本页需要排班统计（应排人数 / 排班人数）与实时考勤（排班状态 / 时段 / 时段有效在线时长 / 时段完单量）同时可用；数据取到后会自动显示两张达成表。";
  } else {
    blocks.hidden = false;
    const day = att.totals["全天"] || { due: 0, real: 0, valid: 0, realRate: null, dueRate: null };
    const rateAll = attPeriodRate(att.totals, att);   // v3.20.0：整商加权值（总计行同一个数）
    $("att-kpi").innerHTML =
      `整商全天：应排 <b>${fmt(day.due)}</b> · 实排 <b>${fmt(day.real)}</b> · 有效出勤 <b>${fmt(day.valid)}</b>` +
      `　｜　实排达成 <b>${day.realRate == null ? "—" : attPct(day.realRate)}</b>` +
      ` · 应排达成 <b>${day.dueRate == null ? "—" : attPct(day.dueRate)}</b>` +
      ` · 时段排班率 <b>${rateAll.value == null ? "—" : attPct(rateAll.value)}</b>` +
      `　｜　达标异常 <b class="att-link" id="kpi-abn" title="全天出勤完成但骑手达标标准为 -">…</b> 人` +
      ` · 非排班达标 <b class="att-link" id="kpi-nonsched" title="未排班但骑手达标标准为 1~5 档">…</b> 人`;
    let note = `应排 = 排班统计「应排人数」；实排 = 「排班人数」；有效出勤 = 考勤「排班状态=排班」且` +
      `（时段有效在线≥该时段标准 且 时段完单≥该时段标准）的去重骑手数，全天按 6h / 18 单。` +
      `实排达成 = 有效出勤÷实排；应排达成 = 有效出勤÷应排（多排班可 >100%，不封顶）。` +
      `末列「时段排班率」= Σ(11 时段完成率 × 时段权重)/100：已结束班次按 min(有效出勤/应排,100%)，` +
      `今天未开始 / 进行中的班次按 min(排班/应排,100%) 补，无该班次或应排 0 按 100%；` +
      `当前权重合计 ${attPct(rateAll.wsum)}，与排班模块「时段权重」面板共用（改一次两边同步）。`;
    note += history
      ? ` 历史日期取「出勤统计 → 导出明细数据」的骑手时段明细；系统全天行「是否达成」标记有误，本页忽略它，按有效在线≥6小时且完单≥18单手工判定。`
      : ` 今天只显示 <b>已结束</b> 的班次：未跑完的班次人还在陆续上线、单还在攒，算成不达标没意义，结束后会自动出现。` +
        ` 下方炸班明细矩阵默认也不给 <b>全天</b> 列：一天没过完，按 6h / 18 单判「全天未达标」不准，` +
        `可在清单标题右侧手动打开，仅供参考。`;
    if (att.reassign && att.reassign.orders > 0) {
      note += ` <b>全天达成已剔除人工改派单</b>（KPI 第十三条）：当日命中 ${fmt(att.reassign.orders)} 单 / ` +
        `${fmt(att.reassign.riders)} 人，其中 ${fmt(att.reassign.downgraded)} 人剔除后跌破 18 单；` +
        `时段完单与片区实际完单仍含改派单，只有全天达成判定剔除。`;
    } else if (!att.reassign && state.reassignError) {
      note += ` <span class="warn-text">人工改派单未取到（${esc(state.reassignError)}），本次全天达成未剔除改派单，点「立即刷新」可重试。</span>`;
    }
    note += ` 「非排班达标」= KPI 骑手日明细里 <b>是否排班 = 否</b> 且 <b>骑手达标标准为 1~5 档</b>，` +
      `点数字可看骑手明细（说明当天没排班却仍按某档标准结算，需核对排班 / 商圈片标准配置）。`;
    if (att.degraded) {
      note += ` <span class="warn-text">考勤导出缺少「完单量」列，有效出勤已降级为只看有效在线时长。</span>`;
    }
    const P = periodsFor(att);
    const skipped = history ? [] : att.periods.filter((p) => p !== "全天" && (att.ongoing || []).includes(p));
    if (skipped.length && P.length <= 1) {
      note += ` <span class="warn-text">今天还没有已结束的班次（${skipped.join("、")} 进行中），矩阵先只看全天。</span>`;
    }
    refreshKpiAbnormal(state.date);
    $("att-note").innerHTML = note;
    $("att-title-real").textContent = `${state.date} · 实排达成（有效出勤 / 实排）`;
    $("att-title-due").textContent = `${state.date} · 应排达成（有效出勤 / 应排）`;
    renderAttTable("table3", att, "real", P);
    renderAttTable("table4", att, "due", P);
    // 矩阵用 P（保留全天），清单用 rosterPeriods（T0 默认再去掉全天）
    failShown = renderRosterMatrix(att, rosterPeriods(att, P));
    dayHidden = (isToday(state.date) && !state.rosterDay) ? dayFailCount(att) : 0;
    skippedPeriods = skipped;
    shownCount = P.length - 1;
  }

  $("doc-sub").innerHTML = `考核日期 ${state.date} · ${modeLabel}&nbsp;&nbsp;&nbsp;&nbsp;生成时间 ${hhmm(now)}`;
  $("sub").innerHTML =
    `排班 <b>${a.scheduleOk ? "✓" : "…"}</b> · 考勤 <b>${a.attendanceOk ? "✓" : "…"}</b>` +
    ` · <b>${att ? att.rows.length : 0}</b> ${a.areaLabel}` +
    ` · 数据源 <b>${modeLabel}</b>` +
    ` · 更新 <b>${hhmm(now)}</b>` +
    ` · 通道 <b>${state.via === "bridge" ? "静默桥接" : "直连"}</b>`;

  // 没进清单的人次单独交代清楚：全天（T0 默认关） + 未结束班次，别让人以为漏了人
  const excludedFails = att && att.ok ? Math.max(0, (att.failTotal || 0) - failShown) : 0;
  const excludedBits = [];
  const dayPart = Math.min(dayHidden, excludedFails);
  if (dayPart > 0) excludedBits.push(`全天 ${fmt(dayPart)} 人次（今天未结束，默认关闭）`);
  if (excludedFails - dayPart > 0) excludedBits.push(`未结束班次 ${fmt(excludedFails - dayPart)} 人次`);
  const excludedText = excludedFails
    ? `（另有 ${fmt(excludedFails)} 人次暂不计入：${excludedBits.join(" + ")}）` : "";

  $("foot-meta").textContent =
    `考核日期 ${state.date} · 数据源：${history
      ? "exportSchedule/1.0 + exportStatisticsDetail/1.0（历史时段明细，全天按 6h / 18 单手工判定）"
      : "exportSchedule/1.0 + exportAttendance/1.0（实时快照）"}（跟随当前登录账号，不拉运单明细）` +
    ` · 站点范围：${esc(state.teamSource || "待确定")}${state.teamCount ? `（${state.teamCount} 个站点）` : ""}` +
    (att ? ` · 时段矩阵：按当日排班 ${att.periods.length - 1} 个班次动态生成（${att.periods.join(" / ")}）` +
      (skippedPeriods.length ? `，今天只显示已结束的 ${shownCount} 个（${skippedPeriods.join("、")} 进行中）` : "") : "") +
    (a.unknownPeriods && a.unknownPeriods.length
      ? ` · 排班中有未识别班次：${a.unknownPeriods.join("、")}（字典无对应时间区间，未纳入矩阵）` : "") +
    (att && !att.ok && att.missing.length ? ` · 缺少列：${att.missing.join("、")}` : "") +
    ` · 口径与 config.py / review_report.py 一致 · ${a.mapped ? "已匹配钉钉商圈片分组" : "按接口原生商圈分组"}` +
    (state.dataNote ? ` · ${state.dataNote}` : "") +
    (state.detailStats ? ` · 历史明细 ${state.detailStats.rows} 行 / ${state.detailStats.riders} 名骑手` : "") +
    (att && att.ok
      ? ` · 炸班 ${fmt(failShown)} 个班次已按「一人一行 × 时段列」列在下方矩阵里` + excludedText +
        ` · T-3 / T-2 / T-1 取大前天 / 前天 / 昨日的出勤明细` +
        `；点表格任一单元格（含「总计」行）可只看该格，弹窗不进入导出图` : "") +
    (state.startedAt && state.finishedAt ? ` · 本次耗时 ${((state.finishedAt - state.startedAt) / 1000).toFixed(0)}s` : "");

  // 两张表都已渲染，最后按当前页签决定显示哪一张（数据缺失时整块隐藏，这里只切内部状态）
  applyView();
  applyRosterDay();   // 切日期后开关该不该出现、是不是勾选态，跟着一起摆好
}

// ---------------------------------------------------------------- 炸班明细弹窗
// 「炸班」= 排了班（排班状态=排班）但当班次没达到有效出勤标准的骑手：
//   要么没上线 / 有效在线为 0，要么有效在线不足，要么完单不够。
// 点击实排 / 应排表里的任一单元格，展开该片区 × 该班次的这批人，直接看有效时长与完单。
const minsText = (n) => {
  const v = Math.max(0, Math.round(Number(n) || 0));
  if (v < 60) return v + " 分";
  const h = Math.floor(v / 60), m = v % 60;
  return m ? `${h} 小时 ${m} 分` : `${h} 小时`;
};

function openFailModal(area, per) {
  const a = state.assess && state.assess.attendance;
  if (!a || !a.ok) return;
  const isTotal = area === TOTAL_AREA;      // 总计行：汇总全部片区的同班次炸班
  const list = failListOf(a, area, per);
  const row = isTotal ? null : (a.rows || []).find((r) => r.area === area);
  const c = isTotal ? (a.totals[per] || { due: 0, real: 0, valid: 0, realRate: null })
    : ((row && row.cells[per]) || { due: 0, real: 0, valid: 0, realRate: null });
  const std = per === "全天"
    ? (a.dayStandard || { timeMin: 0, orders: 0 })
    : ((a.standards && a.standards[per]) || { timeMin: 0, orders: 0 });

  $("fail-title").textContent =
    `${isTotal ? "全部片区（总计）" : shortArea(area)} · ${per} · 炸班 ${list.length} 人`;
  $("fail-sub").textContent =
    `应排 ${fmt(c.due)} · 实排 ${fmt(c.real)} · 有效出勤 ${fmt(c.valid)}` +
    ` · 实排达成 ${c.realRate == null ? "—" : attPct(c.realRate)}` +
    `　｜　标准：有效在线 ≥${minsText(std.timeMin)} 且 完单 ≥${std.orders} 单`;

  const ongoing = (a.ongoing || []).includes(per);
  const tips = [];
  if (ongoing) {
    tips.push("该班次尚未结束（实时快照），下面这些骑手可能还在补齐有效时长 / 完单，稍后会自动刷新。");
  }
  tips.push("明细取自考勤「排班状态 = 排班」的骑手记录，与排班统计的「排班人数」可能相差 1–2 人（两套表口径不同）。");
  if (isTotal) tips.push("这里是「总计」行：同一班次下各片区炸班骑手的合计，站点列可区分所在片区。");
  if (per === "全天") {
    tips.push("完单已按 KPI 第十三条剔除人工改派单，括号内为出勤统计原始完单；「改派」列是被剔除的改派成功单数。");
  }
  if (!list.length) tips.unshift("该班次排班的骑手全部达到有效出勤标准，没有炸班。");
  $("fail-tip").textContent = tips.join(" ");

  if (!list.length) {
    $("fail-tbl").innerHTML = `<tbody><tr><td class="fail-empty">— 无炸班骑手 —</td></tr></tbody>`;
  } else {
    const head = `<thead><tr><th>骑手</th><th>站点</th><th>有效在线</th><th>完单</th>` +
      `<th title="该骑手当日被剔除的人工改派成功单">改派</th><th>未达标原因</th></tr></thead>`;
    const body = list.map((x) => {
      const bad = x.reason === "未出勤";
      const cut = num(x.reassign);
      const ordText = cut > 0
        ? `${fmt(x.orders)}<em class="fail-cut">原 ${fmt(x.ordersRaw)}</em>`
        : fmt(x.orders);
      return `<tr class="${bad ? "off" : ""}">` +
        `<td class="who"><b>${esc(x.name || "—")}</b><span>${esc(x.rid || "")}</span></td>` +
        `<td class="site" title="${esc(x.site)}">${esc(String(x.site || "").replace(/^福州/, ""))}</td>` +
        `<td>${minsText(x.min)}</td>` +
        `<td class="${cut > 0 ? "fail-ord-cut" : ""}" title="${cut > 0 ? `出勤统计原始完单 ${fmt(x.ordersRaw)} 单，剔除人工改派 ${cut} 单` : ""}">${ordText}</td>` +
        `<td class="fail-cut-col">${cut > 0 ? `−${fmt(cut)}` : "—"}</td>` +
        `<td class="why">${esc(x.reason)}</td></tr>`;
    }).join("");
    $("fail-tbl").innerHTML = head + `<tbody>${body}</tbody>`;
  }
  $("fail-modal").hidden = false;
  document.body.classList.add("fail-open");
  const x = $("fail-x");
  if (x && x.focus) x.focus();
}

function closeFailModal() {
  const m = $("fail-modal");
  if (!m || m.hidden) return false;
  m.hidden = true;
  document.body.classList.remove("fail-open");
  return true;
}

function bindFailModal() {
  for (const id of ["table3", "table4"]) {
    const t = $(id);
    if (!t) continue;
    t.addEventListener("click", (e) => {
      const td = e.target.closest && e.target.closest("td.att-cell[data-area]");
      if (!td) return;
      openFailModal(td.dataset.area, td.dataset.per);
    });
  }
  const m = $("fail-modal");
  if (m) m.addEventListener("click", (e) => {
    if (e.target === m || (e.target.dataset && e.target.dataset.close !== undefined)) closeFailModal();
  });
  const x = $("fail-x");
  if (x) x.addEventListener("click", closeFailModal);
}

// ---------------------------------------------------------------- 次日班次异常追溯弹窗（v3.14.0）
// 点「T+1排班」里标红的班次，列出该骑手近三天（T-3 / T-2 / T-1）在同一班次的
// 日期 / 是否达标 / 有效时长 / 有效完单。数据来自同一份历史出勤明细（state.histDetail），
// 按日期缓存，点开时 0 额外请求。弹窗在 #sheet 之外，不会进「复制图片」。
function riderMeta(rid) {
  const att = state.assess && state.assess.attendance;
  for (const list of Object.values((att && att.fails) || {})) {
    for (const x of list) {
      if (String(x.rid) === String(rid)) return { name: x.name || "—", site: x.site || "" };
    }
  }
  return { name: "—", site: "" };
}

function closeHistModal() {
  const m = $("hist-modal");
  if (!m || m.hidden) return false;
  m.hidden = true;
  const other = $("fail-modal");
  if (!other || other.hidden) document.body.classList.remove("fail-open");
  for (const tr of document.querySelectorAll("#table5 tr.hist-open")) tr.classList.remove("hist-open");
  return true;
}

function openHistModal(rid, per) {
  const m = $("hist-modal");
  if (!m) return;
  closeFailModal();                       // 两个弹窗不叠着开
  const att = state.assess && state.assess.attendance;
  const defs = (typeof ASSESS !== "undefined" && ASSESS.PERIOD_DEFS) || [];
  const std = (att && att.standards && att.standards[per]) || defs.find((d) => d.name === per);
  const who = riderMeta(rid);
  const site = String(who.site || "").replace(/^福州/, "");
  $("hist-title").textContent = `${per} · 近三天班次异常追溯`;
  $("hist-sub").textContent = `${who.name}（${rid}）${site ? " · " + site : ""} · 本日该班次炸班`;
  $("hist-tip").innerHTML = (std
    ? `判定口径与当天一致：<b>有效时长 ≥ ${minsText(std.timeMin)}</b> 且 <b>有效完单 ≥ ${fmt(std.orders)} 单</b> 才算达标，任一不足即炸班。`
    : "判定口径与当天一致，有效时长与完单同时达标才算达标。") +
    "数据取「出勤统计 → 导出明细数据」中该骑手该时段的记录；当天没排这个班或明细未生成时，该行会给出提示。";

  const dates = [-3, -2, -1].map((k) => shiftDate(state.date, k));
  const labels = ["大前天", "前天", "昨日"];
  const rows = dates.map((d, i) => {
    const dayMap = state.histDetail.get(d);
    const byPer = dayMap && dayMap.get(String(rid));
    const rec = byPer && byPer.get(per);
    const day = `<td class="hist-date">${d}<span>${labels[i]}</span></td>`;
    if (!rec) {
      const why = state.histPending.has(d) ? "取数中…"
        : state.histErrors.has(d) ? "明细未取到（" + esc(state.histErrors.get(d)) + "）"
          : "未排该班 / 无明细";
      return `<tr>${day}<td colspan="3" class="hist-none">${why}</td></tr>`;
    }
    const mark = rec.ok ? `<i class="mk ok">✓ 达标</i>` : `<i class="mk no">✗ 未达标</i>`;
    return `<tr${rec.ok ? "" : " class=\"off\""}>${day}<td>${mark}</td>` +
      `<td>${minsText(rec.min)}</td><td>${fmt(rec.orders)} 单</td></tr>`;
  }).join("");
  $("hist-tbl").innerHTML =
    `<thead><tr><th>日期</th><th>是否达标</th><th>有效时长</th><th>有效完单</th></tr></thead>` +
    `<tbody>${rows}</tbody>`;
  m.hidden = false;
  document.body.classList.add("fail-open");
  const x = $("hist-x");
  if (x && x.focus) x.focus();
}

function bindHistModal() {
  const t = $("table5");
  if (t) {
    const openFrom = (s) => {
      if (!s) return false;
      const tr = s.closest && s.closest("tr");
      if (tr) tr.classList.add("hist-open");
      openHistModal(s.dataset.rid, s.dataset.per);
      return true;
    };
    const hitOf = (e) => e.target.closest &&
      e.target.closest(".rm-shift.hit[data-rid][data-per]");
    t.addEventListener("click", (e) => { openFrom(hitOf(e)); });
    t.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      const s = hitOf(e);
      if (!s) return;
      e.preventDefault();
      openFrom(s);
    });
  }
  const m = $("hist-modal");
  if (m) m.addEventListener("click", (e) => {
    if (e.target === m || (e.target.dataset && e.target.dataset.close !== undefined)) closeHistModal();
  });
  const x = $("hist-x");
  if (x) x.addEventListener("click", closeHistModal);
}

// ---------------------------------------------------------------- 主流程
// 站点范围与考核看板共用同一份缓存（TEAM_KEY），两页之间不重复查运单
const TEAM_KEY = "wb_team_ids_v1";

async function resolveTeamIds(gen) {
  const ids = new Set();
  // ① 两个看板共用的「记住的站点范围」：绝大多数情况走这里，0 请求
  try {
    const saved = JSON.parse(localStorage.getItem(TEAM_KEY) || "[]");
    if (Array.isArray(saved) && saved.length) {
      for (const id of saved) { const v = String(id || "").trim(); if (v) ids.add(v); }
      if (ids.size) {
        state.teamSource = "记住的站点范围";
        if (Object.keys(loadSiteArea()).length < ids.size && gen === state.gen) {
          try {
            const d = await callApi(API_QUERY, buildQueryPayload(1), false);
            if (gen === state.gen) mergeSiteArea(Array.isArray(d.data) ? d.data : []);
          } catch (e) { /* 映射补全失败不影响主流程，退回静态表 / 站点名 */ }
        }
        return [...ids];
      }
    }
  } catch (e) { /* 解析失败当作没有 */ }
  try {
    // 历史日期先看当天缓存，没有再借今天的缓存：站点范围一般不随日期变化
    const days = [...new Set([state.date, todayStr()])];
    for (const day of days) {
      const res = (typeof WB_SYNC !== "undefined")
        ? await WB_SYNC.read(day, localStorage.getItem("wb_agency") || "") : null;
      if (res && res.ok && res.cache && Array.isArray(res.cache.rows)) {
        mergeSiteArea(res.cache.rows);
        for (const r of res.cache.rows) {
          const id = String((r && r.teamId) || "").trim();
          if (id) ids.add(id);
        }
      }
      if (ids.size) {
        try { localStorage.setItem(TEAM_KEY, JSON.stringify([...ids])); } catch (e) { /* ignore */ }
        state.teamSource = "旧运单缓存（只读 teamId）";
        return [...ids];
      }
    }
  } catch (e) { /* 缓存不可用时继续走接口 */ }
  if (gen !== state.gen) return [];
  try {
    setProgress(1, 1, "teams");
    const d = await callApi(API_QUERY, buildQueryPayload(1), true);
    if (gen !== state.gen) return [];
    mergeSiteArea(Array.isArray(d.data) ? d.data : []);
    for (const r of (Array.isArray(d.data) ? d.data : [])) {
      const id = String((r && r.teamId) || "").trim();
      if (id) ids.add(id);
    }
    if (ids.size) {
      try { localStorage.setItem(TEAM_KEY, JSON.stringify([...ids])); } catch (e) { /* ignore */ }
    }
    state.teamSource = "首次识别（1 页运单取 teamId）";
  } catch (e) {
    state.teamSource = "账号默认范围";
    state.errors.push("站点范围查询失败：" + (e.message || String(e)));
  }
  return [...ids];   // 为空时导出接口按当前账号的默认范围返回
}

/** v3.58.18：排班表里有、但静态 / 动态映射都没有的站点，按站点 id 各查 1 页近 7 天运单补映射。
 *  只在首次遇到缺失站点时发生，补完写本机缓存，后续不再请求。 */
async function fillSiteAreaFromSchedule(sheets, gen) {
  if (window.__WB_TEST__) return;
  const sheet = XLSX_READER.pickSheet(sheets || [], ["团队名称"]);
  if (!sheet) return;
  const c = sheet.col;
  const iName = c["团队名称"];
  const iId = c["团队id"] != null ? c["团队id"] : (c["团队ID"] != null ? c["团队ID"] : -1);
  if (iName == null) return;
  const norm = (v) => String(v == null ? "" : v).replace(/^福州/, "").replace(/-UB$/i, "")
    .replace(/站$/, "").replace(/\s+/g, "");
  const stat = (ASSESS && ASSESS.SITE_TO_AREA) || {};
  const cur = loadSiteArea();
  const known = (nm) => {
    const k = norm(nm);
    if (Object.keys(cur).some((x) => x === nm || norm(x) === k)) return true;
    return Object.keys(stat).some((x) => x === nm || norm(x) === k);
  };
  const missing = [];
  for (const r of sheet.rows) {
    const nm = String(r[iName] == null ? "" : r[iName]).trim();
    if (!nm || known(nm) || missing.some((x) => x.name === nm)) continue;
    missing.push({ name: nm, id: iId >= 0 ? Math.round(num(String(r[iId]).replace(/[^0-9.eE+-]/g, ""))) : 0 });
  }
  if (!missing.length) return;
  const now = new Date();
  const end = now.getTime();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 7).getTime();
  for (const it of missing.slice(0, 6)) {
    if (gen !== state.gen) return;
    if (!it.id) continue;
    try {
      const d = await callApi(API_QUERY, { params: { request: {
        deliverTypeList: [1, 2], teamIds: [it.id],
        trackingFinishStart: start, trackingFinishEnd: end,
        merchantConsumerDistanceStart: "0", merchantConsumerDistanceEnd: "999999",
        payAmountStart: "0", payAmountEnd: "999999",
        weightStart: "0", weightEnd: "999999",
        trackingFinishTimePeriodList: ["0-86400"],
        current: 1, pageSize: PAGE_SIZE
      } } }, false);
      if (gen !== state.gen) return;
      mergeSiteArea(Array.isArray(d.data) ? d.data : []);
    } catch (e) { /* 单个站补映射失败不影响出表 */ }
  }
}

/** 按所选日期取考勤：今天走实时快照 xlsx，历史日期走时段明细 xlsx 并标准化 */
async function loadAttendanceSheets(mode, teamIds, date) {
  if (mode === "live") {
    return { sheets: await loadExportSheet(API_ATTENDANCE, "attendance", teamIds, date), stats: null };
  }
  const detail = await loadExportSheet(API_ATT_DETAIL, "detail", teamIds, date);
  const conv = ASSESS.detailToAttendance(detail, date, XLSX_READER);
  if (conv.error) throw new Error(conv.error);
  return { sheets: conv.sheets, stats: conv.stats };
}

// ---------------------------------------------------------------- T-3 / T-2 / T-1 历史异常（v3.14.0）
// 主表先出图，再异步并行补三天数据：每天 1 次「出勤统计 → 导出明细数据」，
// 标准化后按与当天相同的时段标准手工判定，按骑手汇总炸班班次数。
// 按日期缓存，切日期/刷新不重复拉；任一天失败只让那一列显示「—」，不影响主表。
async function loadHistFails(gen) {
  if (window.__WB_TEST__) return;   // 真机测试走 __SET_HIST__ 注入，不发真请求
  const att = state.assess && state.assess.attendance;
  if (!att || !att.ok) return;
  const dates = [-3, -2, -1].map((k) => shiftDate(state.date, k));
  const todo = dates.filter((d) => !state.histFails.has(d) && !state.histPending.has(d));
  if (!todo.length) return;
  for (const d of todo) state.histPending.add(d);
  render();                                   // 先把「…」摆出来，别让格子像忘了做
  const teamIds = state.teamIds || [];
  await Promise.allSettled(todo.map(async (d) => {
    try {
      const detail = await loadExportSheet(API_ATT_DETAIL, "detail", teamIds, d);
      const conv = ASSESS.detailToAttendance(detail, d, XLSX_READER);
      if (conv.error || !conv.sheets || !conv.sheets.length) {
        throw new Error(conv.error || "明细为空");
      }
      // 明细留全量（含达标行）：点标红班次追溯近三天时要显示时长 / 完单 / 是否达标；
      // T-3 / T-2 / T-1 单元格只取其中的炸班班次数。
      const dayMap = histDayMap(conv.sheets, att.standards);
      state.histDetail.set(d, dayMap);
      state.histFails.set(d, histCounts(dayMap));
      state.histErrors.delete(d);
    } catch (e) {
      state.histDetail.delete(d);
      state.histErrors.set(d, (e && e.message) ? e.message : String(e));
    } finally {
      state.histPending.delete(d);
    }
  }));
  if (gen !== state.gen) return;              // 已经切了别的日期，别覆盖新画面
  render();                                   // 三天都回来后一次性重画
}

async function loadAll(opts) {
  if (state.loading) return;
  const force = !!(opts && opts.force);
  const gen = ++state.gen;
  state.loading = true;
  const date = state.date;
  const mode = isToday(date) ? "live" : "history";
  Object.assign(state, {
    mode, schSheets: [], attSheets: [], assess: null, detailStats: null,
    reassignOrders: null, reassignError: "",
    kpi: null, kpiAt: 0, kpiLoadingDate: "",
    errors: [], fallbackTried: false,
    dataNote: "", startedAt: new Date(), finishedAt: null, teamSource: "", teamCount: 0
  });
  setBusy(true); clearNotice(); setProgress(0, 1, "connect");

  // 历史数据是定稿快照，切回同一天直接复用内存结果；「立即刷新」强制重拉
  const memoKey = date + ":" + state.via;
  const memo = force ? null : state.memo.get(memoKey);
  if (memo) {
    state.schSheets = memo.sch;
    state.attSheets = memo.att;
    state.detailStats = memo.detailStats || null;
    state.reassignOrders = Array.isArray(memo.reassign) ? memo.reassign : null;
    state.teamSource = memo.teamSource || "";
    state.teamCount = memo.teamCount || 0;
    state.finishedAt = memo.finishedAt || new Date();
    state.dataNote = "已复用本机缓存的该日期数据，点「立即刷新」可重新拉取";
    recompute(); render(); setProgress(1, 1, "done");
    state.loading = false; setBusy(false);
    loadHistFails(gen);
    return;
  }

  try {
    const teamIds = await resolveTeamIds(gen);
    if (gen !== state.gen) return;
    state.teamIds = teamIds;
    state.teamCount = teamIds.length;
    if (!teamIds.length) {
      showNotice("站点范围为空：历史出勤明细必须带站点 ID。请先打开一次「考核看板」让它写入运单缓存，或点「立即刷新」重试。", "blue");
    }
    setProgress(1, 1, "export");
    const results = await Promise.allSettled([
      loadExportSheet(API_SCHEDULE, "schedule", teamIds, date),
      loadAttendanceSheets(mode, teamIds, date),
      loadReassignOrders(teamIds, date)
    ]);
    if (gen !== state.gen) return;
    if (results[0].status === "fulfilled") {
      state.schSheets = results[0].value;
      // 补全静态 / 动态都没覆盖的站点（首次遇到才发请求）
      await fillSiteAreaFromSchedule(state.schSheets, gen);
    }
    if (results[1].status === "fulfilled") {
      state.attSheets = results[1].value.sheets;
      state.detailStats = results[1].value.stats;
    }
    // 改派单取不到不阻断出表：全天达成退回「含改派」口径，并在页面上写明
    state.reassignOrders = results[2].status === "fulfilled" ? results[2].value : null;
    state.reassignError = results[2].status === "rejected"
      ? String((results[2].reason && results[2].reason.message) || results[2].reason || "未知原因") : "";
    const attLabel = mode === "history" ? "历史出勤明细" : "考勤";
    const failed = [];
    if (results[0].status === "rejected") failed.push("排班（" + results[0].reason.message + "）");
    if (results[1].status === "rejected") failed.push(attLabel + "（" + results[1].reason.message + "）");
    if (failed.length) {
      state.dataNote = "部分数据未取到：" + failed.join("、");
      showNotice(`排班 / ${attLabel}未全部取到：${esc(failed.join("；"))}。请确认已在本浏览器登录风神（a.ele.me），或点「通道」切换取数方式后重试。`);
    }
    recompute();
    state.finishedAt = new Date();
    render();
    setProgress(1, 1, "done");
    if (!failed.length) {
      state.memo.set(memoKey, {
        sch: state.schSheets, att: state.attSheets, detailStats: state.detailStats,
        reassign: state.reassignOrders,
        teamSource: state.teamSource, teamCount: state.teamCount, finishedAt: state.finishedAt
      });
    }
    const att = state.assess.attendance;
    if (!att.ok && !failed.length) {
      showNotice(`出勤达成暂不可用：${esc(att.missing.length ? att.missing.join("、") + " 未取到" : "排班统计 / " + attLabel + "表结构不匹配")}。请确认导出的 xlsx 含所需列，或点「立即刷新」重试。`);
    }
    loadHistFails(gen);
  } catch (e) {
    setProgress(1, 1, "err");
    showNotice("同步失败：" + esc(e.message || String(e)) + "。请确认已在本浏览器登录风神（a.ele.me），且已在 chrome://extensions 重新加载扩展。");
  } finally {
    if (gen === state.gen) { state.loading = false; setBusy(false); }
  }
}
function restart(force) { state.gen++; state.loading = false; loadAll({ force: !!force }); }

// ---------------------------------------------------------------- 日期选择
/** 到边界就把箭头置灰：最左 = 90 天前，最右 = 今天，避免点了没反应 */
function syncDateNav() {
  const today = todayStr();
  $("btn-prev-day").disabled = state.date <= shiftDate(today, -HISTORY_DAYS);
  $("btn-next-day").disabled = state.date >= today;
  $("btn-prev-day").title = $("btn-prev-day").disabled
    ? `已到可查范围最早日期（最近 ${HISTORY_DAYS} 天）` : "往前一天（更早）";
  $("btn-next-day").title = $("btn-next-day").disabled
    ? "已是今天，不能查看未来日期" : "往后一天（更近）";
}
function setDate(date) {
  const today = todayStr();
  if (!validDate(date) || date > today || date < shiftDate(today, -HISTORY_DAYS)) {
    showNotice(`只能查最近 ${HISTORY_DAYS} 天（含今天），已保持 ${state.date}。`, "blue");
    $("date-picker").value = state.date;
    return;
  }
  if (date === state.date) return;
  state.date = date;
  state.mode = isToday(date) ? "live" : "history";
  localStorage.setItem("wb_att_date", date);
  $("date-picker").value = date;
  syncDateNav();   // 数据还在拉取时也立即更新箭头状态
  restart(false);
}
$("date-picker").addEventListener("change", (e) => setDate(e.target.value));
$("btn-today").addEventListener("click", () => setDate(todayStr()));
$("btn-t1").addEventListener("click", () => setDate(shiftDate(todayStr(), -1)));
$("btn-prev-day").addEventListener("click", () => setDate(shiftDate(state.date, -1)));
$("btn-next-day").addEventListener("click", () => setDate(shiftDate(state.date, 1)));

// ---------------------------------------------------------------- 事件
$("btn-refresh").addEventListener("click", () => restart(true));
// 达标异常：KPI 骑手日明细入口 + 弹窗
(function bindKpiAbnormal() {
  const box = $("att-kpi");
  if (box) box.addEventListener("click", (e) => {
    const k = state.kpi || {};
    if (e.target && e.target.id === "kpi-abn") {
      if (k.err || !(k.list || []).length) { refreshKpiAbnormal(state.date, true); return; }
      openKpiModal(null, "abn"); return;
    }
    if (e.target && e.target.id === "kpi-nonsched") {
      if (k.err || !(k.nonSched || []).length) { refreshKpiAbnormal(state.date, true); return; }
      openKpiModal(null, "nonsched"); return;
    }
  });
  const m = $("kpi-modal");
  if (m) m.addEventListener("click", (e) => {
    if (e.target === m || (e.target.dataset && e.target.dataset.close !== undefined)) closeKpiModal();
  });
  const x = $("kpi-x");
  if (x) x.addEventListener("click", closeKpiModal);
  for (const id of ["table3", "table4"]) {
    const t = $(id);
    if (!t) continue;
    t.addEventListener("click", (e) => {
      const td = e.target.closest && e.target.closest("td.att-kpi-cell");
      if (!td || !num(td.dataset.kpiCount)) return;
      openKpiModal(td.dataset.kpiArea, td.dataset.kpiKind || "abn");
    });
  }
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && $("kpi-modal") && !$("kpi-modal").hidden) closeKpiModal();
  });
})();
$("btn-copy-image").addEventListener("click", async (e) => {
  const btn = $("btn-copy-image");
  if (btn.disabled) return;
  if (!window.WB_CAPTURE) {
    showNotice("图片模块未加载：请在 chrome://extensions 重新加载扩展，或安装新版 zip。");
    return;
  }
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = "正在生成图片…";
  clearNotice();
  try {
    const date = state.date.replace(/-/g, "");
    const r = await WB_CAPTURE.capture({
      download: e.shiftKey, date,
      rootId: "sheet", filename: `风神出勤达成_${date}.png`
    });
    const size = `${r.width}×${r.height}`;
    showNotice(r.mode === "clipboard"
      ? `已复制出勤达成图片（${size} PNG），可直接 Ctrl/⌘+V 粘贴到钉钉 / 微信。`
      : r.mode === "download"
        ? `出勤达成图片已另存为 PNG 文件（${size}）。`
        : `当前环境不允许写入剪贴板，已自动下载 PNG 图片（${size}）。`, "blue");
  } catch (err) {
    showNotice(`生成图片失败：${String((err && err.message) || err)}。可先点「纯净看板」，再用系统截图工具替代。`);
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
});
// 「考核看板 ↗」：切回原入口的独立页面；在悬浮面板里切换页签，独立标签页则新开一个标签
$("btn-goto-assess").addEventListener("click", () => {
  if (window.parent !== window) {
    window.parent.postMessage({ __wbAssess: true, type: "SWITCH", mode: "assess" }, "*");
  } else {
    extMsg({ type: "WB_OPEN_TAB", page: "assess" }).catch(() => {});
  }
});
$("btn-channel").addEventListener("click", async () => {
  const next = state.via === "direct" ? "bridge" : "direct";
  await switchChannel(next, next === "bridge"
    ? "已切到「静默桥接」：后台标签页取数，不会打断浏览。"
    : "已切回「直连」：完全不打开任何页面，由插件页面直接请求接口。");
  restart(true);
});
$("btn-clean").addEventListener("click", () => {
  const on = document.body.classList.toggle("clean");
  $("btn-clean").textContent = on ? "退出纯净看板" : "纯净看板";
  if (!on) return;
  const b = document.createElement("button");
  b.id = "btn-clean-float"; b.className = "ghost"; b.textContent = "退出纯净看板";
  b.style.cssText = "position:fixed;right:16px;top:12px;z-index:99;opacity:.35";
  b.onmouseenter = () => { b.style.opacity = "1"; };
  b.onmouseleave = () => { b.style.opacity = ".35"; };
  b.onclick = () => { document.body.classList.remove("clean"); b.remove(); $("btn-clean").textContent = "纯净看板"; };
  document.body.appendChild(b);
});
// 自动刷新：间隔取全局设置（默认 5 分钟，可在工具栏改）
// 历史日期是定稿数据不重拉；只有「今天」的实时快照才自动刷新
if (window.WBAutoRefresh) WBAutoRefresh.register(() => {
  if (!WBAutoRefresh.enabled || state.loading || document.hidden || state.mode !== "live") return;
  loadAll();
});

window.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  // 弹窗打开时 Esc 只关弹窗，不要把整个看板面板也关掉
  if (closeHistModal()) return;
  if (closeFailModal()) return;
  if (window.parent !== window) {
    window.parent.postMessage({ __wbAssess: true, type: "CLOSE" }, "*");
  }
});

// 离线渲染验证用的注入钩子（生产环境不会主动调用）
window.__SET_DATA__ = (sch, att, date, mode) => {
  if (date && validDate(date)) {
    state.date = date;
    localStorage.setItem("wb_att_date", date);
    $("date-picker").value = date;
  }
  state.schSheets = sch || [];
  state.attSheets = att || [];
  state.finishedAt = new Date();
  recompute();
  if (mode === "history" || mode === "live") { state.mode = mode; render(); }
};
// 测试用：注入 T-3/T-2/T-1。第一个参数是「日期 -> {骑手id: 异常班次数}」，
// 第二个参数可选，是「日期 -> {骑手id: {班次: {min, orders, ok}}}」的追溯明细。
window.__SET_HIST__ = (obj, detail) => {
  state.histPending.clear();
  state.histErrors.clear();
  state.histFails.clear();
  state.histDetail.clear();
  for (const [d, m] of Object.entries(obj || {})) {
    state.histFails.set(d, new Map(Object.entries(m || {})));
  }
  for (const [d, byRider] of Object.entries(detail || {})) {
    const dayMap = new Map();
    for (const [rid, byPer] of Object.entries(byRider || {})) {
      const perMap = new Map();
      for (const [per, rec] of Object.entries(byPer || {})) {
        perMap.set(per, {
          min: Number(rec && rec.min) || 0,
          orders: Number(rec && rec.orders) || 0,
          ok: !!(rec && rec.ok)
        });
      }
      dayMap.set(String(rid), perMap);
    }
    state.histDetail.set(d, dayMap);
  }
  render();
};

(async function init() {
  bindFailModal();
  bindHistModal();
  bindViewSwitch();
  bindRosterDay();
  // v3.20.0：排班模块改了时段权重 → 本机实时重算，不用刷新页面、不发任何请求
  window.addEventListener("storage", (e) => {
    if (e.key && e.key !== ATT_LS_WEIGHTS) return;
    state.weights = loadAttWeights();
    if (state.assess && state.assess.attendance && state.assess.attendance.ok) render();
  });
  applyView();       // 按上次选的页签先把显示摆好，数据到了再渲染表格
  applyRosterDay();  // 全天开关默认关，历史日期下先藏起来
  const saved = localStorage.getItem("wb_att_date");
  const today = todayStr();
  if (validDate(saved) && saved <= today && saved >= shiftDate(today, -HISTORY_DAYS)) state.date = saved;
  state.mode = isToday(state.date) ? "live" : "history";
  $("date-picker").value = state.date;
  $("date-picker").max = today;
  $("date-picker").min = shiftDate(today, -HISTORY_DAYS);
  syncDateNav();
  $("btn-channel").textContent = "通道：" + (state.via === "bridge" ? "静默桥接" : "直连");
  try {
    const m = chrome.runtime.getManifest && chrome.runtime.getManifest();
    if (m && m.version) $("tb-ver").textContent = "v" + m.version;
  } catch (e) { /* ignore */ }
  try { await extMsg({ type: "ENSURE_RULES" }); } catch (e) { /* ignore */ }
  if (state.via === "bridge") showNotice("当前使用「静默桥接」通道：后台标签页取数，不会打断浏览。", "blue");
  if (!window.__WB_TEST__) loadAll();
})();
