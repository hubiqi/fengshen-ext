/* 质量运营模块（v3.53.0，独立页面）
 * ---------------------------------------------------------------------------
 * 整商 / 商圈片 / 站点 / 骑手（按钮切换）× 炸班次 / 坏单（视图切换）的本月日期矩阵，
 * 行主体随维度变化（v3.45.0）：整商 = 1 行汇总；商圈片 / 站点 = 各一行；
 * 骑手 = 只显示本月有炸班或坏单的骑手。列 = 本月 1 ~ 今日 + 「本月合计」，表尾有「合计」行。
 * v3.48.1：修复面板 iframe 被拦截（manifest 漏声明本页 3 个资源）；页加载后向宿主上报 READY。
 * v3.48.0：「全天」班次单独定义达标标准（默认 完单量 ≥ 18 单 且 有效在线时长 ≥ 6 小时），
 *   不采信系统「是否达成」标记；工具条「全天标准」可编辑、本机记忆、改完立即重算矩阵。
 *   历史明细读「完单量 / 有效在线时长」，T0 实时快照读「全天完单量 / 全天有效在线时长」
 *   并按「排班状态」过滤（全天汇总行不在「排班时段」计划里）。
 * v3.53.0：T0（今天）炸班次参考「出勤达成」的方法恢复显示 —— 实时快照按
 *   ASSESS.PERIOD_DEFS / PERIOD_STANDARDS 只统计已结束班次、用「有效在线时长 + 完单量」
 *   双门槛判定（不采信系统标记），未结束 / 整班次数据未出显示琥珀「统计中」不算炸班；
 *   T0「全天」默认不判（一天没过完 18单/6小时不准），工具条开关可临时打开仅供参考；
 *   共享缓存仍只写 T+1 历史明细，T0 快照只存内存。撤销 v3.50.0 的「整列砍掉 T0」。
 * v3.52.0：骑手维度严格只显示「当前视图」有问题的骑手（旧版取炸班∪坏单并集，坏单视图里
 *   大量整行空白的骑手让人以为没过滤）；标题显示共/显示/隐藏人数，矩阵对整月合计为 0 的
 *   骑手行做二次剔除，骑手行副标题显示整月炸班 / 坏单数量，弹层问题记录优先。
 * v3.51.0：骑手维度按整月汇总降序排序（当前视图合计优先、另一视图合计次之）；
 *   筛选口径改用 recOk()（全天自定义标准也算「有问题」），与矩阵合计列完全一致。
 * v3.50.0：曾把当天 T0 整列砍掉（未结算全天被判成 223 个炸班）—— v3.53.0 起改为
 *   参考出勤达成口径恢复显示，仅保留「共享缓存只写 T+1 历史明细」这一条。
 * v3.49.0：坏单口径回退到「只认考核运单明细标签」—— 申诉 / 违规处罚明细只提供运单号
 *   用于回查匹配，违规分类不再产生任何坏单标签；回查命中但 4 列全「否」的单直接剔除。
 *   （v3.47.0 曾把 149 个成立违规单按分类计入，导致坏单虚高，本版按用户口径撤销。）
 *   申诉 item 的 violationTime / knightInfo / teamInfo 只用于补全已命中坏单的元信息。
 *   共享缓存升 v3，升级后旧缓存自动失效重取。
 * v3.46.0：① 数据优先复用运力模块写下的整月原始明细（同源 localStorage 缓存，零重复请求，
 *   「立即刷新」强制重拉）；② 坏单「日期」列实际是 20261111 紧凑格式，统一归一 YYYY-MM-DD
 *   （此前校验失败导致坏单全被过滤、矩阵空白）；③ 面板 iframe 内默认走静默桥接 + 弹层
 *   「↗ 新标签」兜底，行键改用安全分隔符；④ 两个矩阵都加汇总数量。
 *   炸班次单元格：只显示炸掉的班次（红，含「全天」按系统标记），同一班次炸多人显示
 *     「班次*n」（人数降序）；空白 = 全部达成或无排班；实时快照缺达成标记 → 琥珀「统计中」。
 *   坏单单元格：只显示非零类型（红「类型*N」，一个订单命中多个标签各计一次）。
 *   点单元格弹该行当天的明细（班次：骑手 / 达成 / 完单 / 有效在线；坏单：运单 + 标签）。
 *
 * 数据源全部复用运力模块已验证的接口：
 *   1) 出勤统计 → 导出明细数据 exportStatisticsDetail/1.0（本月按 7 天分段拉 xlsx）
 *      「是否排班」取值为 排班/未排班/休息 —— 只保留「排班」行（v3.44.0 修复统计中满天飞）。
 *   2) 出勤达成同款实时快照 exportAttendance/1.0 —— 仅当月用于补今天（历史 T+1 结算），
 *      快照按「排班时段」计划列过滤（时段不在计划里的行跳过）。
 *   3) KPI管理 → 考核运单明细 perfDetail.queryDetailList/1.0（tabCode=TRACK_UB）：
 *      4 个 Radio 筛选各查一次 + 违规处罚 / 申诉明细（violationOrderAeolusCenterApi.queryList/1.0，
 *      投诉 / 差评 / 索赔 / 物流责分类、单次窗口 ≤2 天按 2 天分段）的运单号去重后逗号拼接 50 单/批回查
 *      —— 与运力模块同一套并集口径，不漏不重；索赔单来自申诉明细 CLAIM 分类，
 *      排除提前点索赔；每条坏单的「违规原因」也取申诉明细的 violationReason。
 *
 * 与另两个页面一样：直连优先、失败自动切「静默桥接」；限频错误退避重试不切通道。
 * 站点列表走 getTeamsAll/1.0；商圈片沿用运力模块同一套站点→商圈片映射，未映射站点自成一组。
 */

"use strict";

const XT = "https://httpizza.ele.me/xtop/";
const API_ATT_DETAIL = XT + "xtop.fs.special.examine.exportStatisticsDetail/1.0";
const API_ATT_LIVE = XT + "xtop.fs.special.realtimeattendance.exportAttendance/1.0";
const API_TEAMS = XT + "xtop.lpd.intelligentConfig.getTeamsAll/1.0";
const API_KPI_DETAIL = XT + "xtop.performance.fs.opp.perfDetail.queryDetailList/1.0";
const API_VIOLATION = XT + "xtop.lpd.quality.control.violation.violationOrderAeolusCenterApi.queryList/1.0";
const API_ORDER_DETAIL = XT + "xtop.lpd.matrix.intervention.shippingOrderQuery.getOrderDetail/1.0";
const API_ORDER_ABNORMAL = XT + "xtop.lpd.cs.delivery.abnormality.query.queryorderabnormalityinfo/1.0";
// v3.58.50：违规单的申诉详情（申诉进度 / 原因 / 说明 / 图片）
const API_APPEAL_DETAIL = XT + "xtop.lpd.quality.control.appeal.appealOrderAeolusCenterApi.queryAppealOrderDetail/1.0";

const ATT_SEG_DAYS = 7;        // 出勤明细接口硬限制：单次最多导出 7 天
const KPI_PAGE_SIZE = 100;     // 实测 pageSize > 100 接口返回空数据
const KPI_MAX_PAGES = 10;      // 每类问题订单最多 10 页 = 1000 单
const VIOL_SEG_DAYS = 2;       // 违规处罚接口硬限制：单次查询 ≤ 2 天
const VIOL_BATCH = 50;         // 已停用：改为一次性回查，失败对半拆分（保留常量兼容旧测试）
const KPI_TID_MAX_PAGES = 50;  // 整包回查最多 50 页（pageSize=100，即 5000 单）
const KPI_TID_CHUNK = 300;     // v3.58.44：一次请求最多带 300 个运单号
const KPI_TID_LOOKBACK_DAYS = 75; // v3.58.42：按运单号回查的日期窗口向前回看天数（差评/索赔终态可能晚于完单日 1~2 个月）
const KPI_RECENT_DAYS = 7;     // 违规明细有延迟，近 7 天用考核明细兜底
const VIOL_MAX_PAGES = 6;      // 每个 2 天段最多翻 6 页
const MONTHS_BACK = 11;        // 当前月 + 往前 11 个月
const LS_MONTH = "wb_ql_month";
const LS_RANGE = "wb_ql_range";

// v3.57.17：旧 4 个 Radio 筛选已停用 —— 坏单统一走「本月违规处罚（跳过超时）
// → 运单号批量回查考核明细」。坏单 6 个标签与运力模块 KPI_COLS 同一套。
const KPI_FILTERS = [
  { is_lgt_duty_incompleted_order: "1" },
  { is_early_delivery_complain_order: "1" },
  { is_early_delivery_negative_rating_order: "1" },
  { is_early_delivery_claim_order: "1" }
];
const KPI_COLS = ["是否物流责取消单", "是否投诉单", "是否差评单", "是否提前点送达不满意单", "是否索赔单", "是否高笔单"];
const KPI_HIGH_TAG = "高笔单未完成单";
const BAD_COLS = [
  ["lgt", "物流责"], ["complain", "投诉"], ["negative", "差评"], ["early", "提前点"], ["claim", "索赔"], ["high", "高笔单未完成单"]
];
const VIOL_CAT_BY_TAG = { lgt: "CANCEL", complain: "COMPLAIN", negative: "BAD_REVIEW", claim: "CLAIM", early: "COMPLAIN", high: "CANCEL" };

// 站点 → 商圈片（与考核看板 / 运力模块 / 排班 / 实时出勤同一套映射；未映射站点自成一组）
let dynAreaCache = null;
function dynSiteArea() {
  if (dynAreaCache) return dynAreaCache;
  try {
    const o = JSON.parse(localStorage.getItem("wb_site_area_v1") || "{}");
    dynAreaCache = o && typeof o === "object" && !Array.isArray(o) ? o : {};
  } catch (e) { dynAreaCache = {}; }
  return dynAreaCache;
}
const SITE_TO_AREA = {
  "福州仓山区城门站-UB": "福州仓山区城门商圈片",
  "福州台江区宝龙站-UB": "福州台江区台江商圈片",
  "福州台江区万象购物中心站-UB": "福州台江区台江商圈片",
  "福州台江区河下站-UB": "福州台江区台江商圈片",
  "福州鼓楼区杨桥站-UB": "福州台江区台江商圈片",
  "福州鼓楼区福新路站-UB": "福州鼓楼区茶亭西湖商圈片",
  "福州鼓楼区五四站-UB": "福州鼓楼区茶亭西湖商圈片",
  "福州鼓楼区温泉公园站-UB": "福州鼓楼区茶亭西湖商圈片",
  "福州台江区茶亭站-UB": "福州鼓楼区茶亭西湖商圈片",
  "福州鼓楼区西湖站-UB": "福州鼓楼区茶亭西湖商圈片",
  "福州鼓楼区鼓楼站-UB": "福州鼓楼区茶亭西湖商圈片",
  "福州福清市宏路站-UB": "福州福清市万达宏路商圈片",
  "福州福清市凤凰站-UB": "福州福清市老城商圈片",
  "福州福清市福清万达站-UB": "福州福清市万达宏路商圈片",
  "福州仓山区万达站-UB": "福州仓山区仓山商圈片",
  "福州仓山区南国金辉站-UB": "福州仓山区仓山商圈片",
  "福州仓山区爱琴海站-UB": "福州仓山区仓山商圈片",
  "福州晋安区福新中路站-UB": "福州晋安区商圈片"
};

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g,
  (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const int = (v) => String(Math.round(num(v)));
const normId = (v) => {
  const s = String(v == null ? "" : v).trim();
  if (/^\d+\.0+$/.test(s)) return s.replace(/\.0+$/, "");
  // 实时快照的「站点id」常是 9.17534438E8 这类科学计数法，转回整数字符串
  if (/^\d+(\.\d+)?[eE]\d+$/.test(s)) {
    const n = Number(s);
    if (Number.isSafeInteger(n)) return String(n);
  }
  return s;
};
const str = (v) => String(v == null ? "" : v).trim();
const monthStr = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
const curMonth = () => monthStr(new Date());
const shiftMonth = (m, delta) => {
  const [y, mm] = String(m).split("-").map(Number);
  const d = new Date(y, mm - 1 + delta, 1);
  return monthStr(d);
};
const validMonth = (m) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(m || ""));
const padDay = (d) => String(d).padStart(2, "0");
const todayYmd = () => {
  const d = new Date();
  return `${d.getFullYear()}-${padDay(d.getMonth() + 1)}-${padDay(d.getDate())}`;
};
function monthBounds(month) {
  const [y, m] = String(month).split("-").map(Number);
  const lastDay = new Date(y, m, 0).getDate();
  const maxDay = month === curMonth() ? Math.min(lastDay, new Date().getDate()) : lastDay;
  return {
    y, m, lastDay, maxDay,
    start: new Date(y, m - 1, 1, 0, 0, 0).getTime(),
    end: new Date(y, m - 1, maxDay, 23, 59, 59).getTime()
  };
}
/** v3.53.0：T0（今天）炸班次口径参考「出勤达成」—— 与 ASSESS.PERIOD_DEFS /
 *  config.py PERIOD_STANDARDS 同源（start/end/timeMin 单位：分钟，orders：单）。
 *  只统计「已结束」的班次；未结束/进行中的班次显示琥珀「统计中」、不算炸班。 */
const T0_PERIODS = [
  { name: "凌晨1",   start: 0,              end: 2 * 60,       timeMin: 90,  orders: 1 },
  { name: "凌晨2",   start: 2 * 60,         end: 4 * 60,       timeMin: 78,  orders: 1 },
  { name: "凌晨3",   start: 4 * 60,         end: 6 * 60,       timeMin: 72,  orders: 1 },
  { name: "早餐1",   start: 6 * 60,         end: 8 * 60,       timeMin: 90,  orders: 1 },
  { name: "早餐2",   start: 8 * 60,         end: 10 * 60 + 30, timeMin: 120, orders: 1 },
  { name: "午高峰",  start: 10 * 60 + 30,   end: 13 * 60 + 30, timeMin: 150, orders: 5 },
  { name: "下午茶1", start: 13 * 60 + 30,   end: 15 * 60 + 30, timeMin: 90,  orders: 2 },
  { name: "下午茶2", start: 15 * 60 + 30,   end: 17 * 60 + 30, timeMin: 90,  orders: 2 },
  { name: "晚高峰",  start: 17 * 60 + 30,   end: 20 * 60,      timeMin: 120, orders: 3 },
  { name: "夜宵1",   start: 20 * 60,        end: 22 * 60,      timeMin: 90,  orders: 2 },
  { name: "夜宵2",   start: 22 * 60,        end: 24 * 60,      timeMin: 90,  orders: 2 }
];
const t0PeriodOf = (per) => T0_PERIODS.find((p) => p.name === per);
/** 当前时间该班次是否还没跑完（与出勤达成 ASSESS.build 的 ongoing 同口径：minute < end）。 */
function t0Ongoing(per, now) {
  const p = t0PeriodOf(per);
  if (!p) return false;
  const d = now || new Date();
  return (d.getHours() * 60 + d.getMinutes()) < p.end;
}
/** T0 实时快照记录判定（参考出勤达成）：
 *  - 未结束班次 / 整班次数据还没跑出来 → -1「统计中」，绝不误判成炸班；
 *  - 已结束班次 → 双门槛「有效在线 ≥ timeMin 且 完单 ≥ orders」判达标，不采信系统标记；
 *  - 「全天」是汇总行，一天没过完按 18单/6小时判不准 → 默认整行不参与，
 *    工具条「T0 全天」开关打开时才按可编辑标准判定（仅供参考）。
 *  历史日期仍走原来的口径（系统「是否达成」+ 全天自定义标准），不受影响。 */
function applyT0Verdict(recs, now) {
  const d = now || new Date();
  const minute = d.getHours() * 60 + d.getMinutes();
  const activity = new Map();     // 班次 -> 快照里是否已有任何有效数据
  for (const r of recs) {
    if (r.per === "全天") continue;
    if (num(r.orders) > 0 || (parseHours(r.online) || 0) > 0) activity.set(r.per, true);
  }
  const out = [];
  let ended = 0, ongoing = 0;
  for (const r of recs) {
    r.t0 = true;
    if (r.per === "全天") {
      if (!state.t0AllDay) continue;                 // T0 全天默认不判
      r.ok = allDayVerdict(r, state.allDay);        // 开关打开时按 18单/6小时（仅供参考）
      out.push(r);
      continue;
    }
    const p = t0PeriodOf(r.per);
    if (!p || minute < p.end) { r.ok = -1; ongoing++; out.push(r); continue; }
    ended++;
    if (!activity.get(r.per)) { r.ok = -1; out.push(r); continue; }  // 整班次数据未出
    const h = parseHours(r.online);
    r.ok = (h !== null && h * 60 >= p.timeMin && num(r.orders) >= p.orders) ? 1 : 0;
    out.push(r);
  }
  return { recs: out, ended, ongoing };
}

/** v3.53.0：从出勤记录里剥掉「当天 T0」的历史行，用于① 读取共享缓存时去重
 *  ② 写回共享缓存时保证缓存只含 T+1 结算明细。T0 实时快照另存 state.t0Raw / state.recs，
 *  按出勤达成口径判定后参与矩阵，但绝不写入缓存（避免未结算数据污染其它模块）。 */
function settledRecs(recs) {
  const start = state.start, end = state.end;
  const t = todayYmd();
  return (recs || []).filter((r) => {
    if (!r.day) return false;
    if (start && r.day < start) return false;
    if (end && r.day > end) return false;
    return r.day !== t;              // T0 由实时考勤快照单独提供
  });
}
/** v3.53.0：T0 参考出勤达成口径恢复显示 —— 两个视图的列范围都是本月 1 ~ 今天。
 *  （保留函数供标题 / 渲染统一调用，兼容历史月份。） */
function shiftDayMax(month, b) { return b.maxDay; }
function ymdAdd(s, n) {
  const d = new Date(String(s || "") + "T00:00:00");
  if (isNaN(d.getTime())) return "";
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${padDay(d.getMonth() + 1)}-${padDay(d.getDate())}`;
}
/** 自定义区间：返回 [YYYY-MM-DD, ...]（最多 93 天，防手滑选太宽）。 */
function rangeDayList(start, end) {
  const out = [];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start || "") || !/^\d{4}-\d{2}-\d{2}$/.test(end || "")) return out;
  let cur = start;
  while (cur && cur <= end && out.length < 93) { out.push(cur); cur = ymdAdd(cur, 1); }
  return out;
}
function rangeMonthList(start, end) {
  const out = [];
  for (const d of rangeDayList(start, end)) {
    const m = d.slice(0, 7);
    if (!out.includes(m)) out.push(m);
  }
  return out;
}
/** 当前选择是否正好是某个整月（用于复用运力模块的整月缓存）。 */
function fullMonthOf(start, end) {
  if (!start || !end || start.slice(0, 7) !== end.slice(0, 7)) return "";
  const m = start.slice(0, 7);
  const b = monthBounds(m);
  return start === `${m}-01` && end === `${m}-${padDay(b.lastDay)}` ? m : "";
}
function monthSegments(month) {
  const b = monthBounds(month);
  const out = [];
  for (let d = 1; d <= b.maxDay; d += ATT_SEG_DAYS) {
    out.push([`${month}-${padDay(d)}`, `${month}-${padDay(Math.min(d + ATT_SEG_DAYS - 1, b.maxDay))}`]);
  }
  return out;
}

// ---------------------------------------------------------------- 网络层（与运力模块同款）
const SHARE_LS = "wb_wf_raw_v8_";     // 与运力模块同源共享的整月原始明细缓存（v8 起 recs 用紧凑数组，避免 5MB 配额写不进去）
/** v3.58.43：整月出勤 3.7 万行，对象格式 JSON 5.3MB 超过 localStorage 配额（写入静默失败）。
 *  改成「字段定序数组」后约 2.9MB，能稳定写进缓存。 */
const SHARE_REC_KEYS = ["rid", "name", "teamId", "siteName", "day", "per", "ok", "orders", "online"];
function packRecs(recs) {
  return (recs || []).map((r) => Array.isArray(r) ? r
    : SHARE_REC_KEYS.map((k) => (r[k] === undefined ? null : r[k])));
}
function unpackRecs(recs) {
  return (recs || []).map((a) => {
    if (!Array.isArray(a)) return a;
    const o = {};
    for (let i = 0; i < SHARE_REC_KEYS.length; i++) o[SHARE_REC_KEYS[i]] = a[i];
    return o;
  });
}
const ALLDAY_LS = "wb_ql_allday_v1";            // v3.48.0：全天班次达标标准（本机记忆、可编辑）
const ALLDAY_DEFAULT = { orders: 18, hours: 6 };// 默认：完单量 ≥ 18 单 且 有效在线时长 ≥ 6 小时
function loadAllDayCfg() {
  try {
    const v = JSON.parse(localStorage.getItem(ALLDAY_LS) || "null");
    if (v && isFinite(v.orders) && isFinite(v.hours)) {
      return {
        orders: Math.max(0, Math.min(200, Math.round(Number(v.orders)))),
        hours: Math.max(0, Math.min(24, Math.round(Number(v.hours) * 10) / 10))
      };
    }
  } catch (e) { /* 坏数据用默认值 */ }
  return Object.assign({}, ALLDAY_DEFAULT);
}
/** 「11小时06分钟」/「6小时」/「6」→ 小时数；空或无法识别 → null。 */
function parseHours(v) {
  const t = String(v == null ? "" : v).trim();
  if (!t) return null;
  let m = t.match(/^(\d+)\s*小时\s*(\d+)\s*分/);
  if (m) return Number(m[1]) + Number(m[2]) / 60;
  m = t.match(/^(\d+)\s*分/);
  if (m) return Number(m[1]) / 60;
  m = t.match(/^(\d+(?:\.\d+)?)\s*(?:小时|时|h)$/i);
  if (m) return Number(m[1]);
  if (/^\d+(?:\.\d+)?$/.test(t)) return Number(t);
  return null;
}
/** 全天班次按自定义标准判定：完单量 ≥ N 且 有效时长 ≥ H 才算达标，否则炸班；
 *  两项都没有数据 → -1「统计中」（不把无数据行误判成炸班）。 */
function allDayVerdict(rec, cfg) {
  const c = cfg || state.allDay || ALLDAY_DEFAULT;
  const orders = num(rec && rec.orders);
  const hours = parseHours(rec && rec.online);
  if (hours === null && !orders) return -1;
  return (orders >= c.orders && (hours || 0) >= c.hours) ? 1 : 0;
}
/** 统一的班次达成判定：全天走自定义标准，其余班次仍采信系统「是否达成」标记。 */
function recOk(rec) {
  if (!rec) return -1;
  if (rec.t0) return rec.ok;      // v3.53.0：T0 已按出勤达成口径（含全天开关）判定
  return rec.per === "全天" ? allDayVerdict(rec, state.allDay) : rec.ok;
}
function allDayLabel() { return `${state.allDay.orders}单 / ${state.allDay.hours}小时`; }
const state = {
  // v3.46.0：面板 iframe 内默认走「静默桥接」（后台标签取数，登录态稳定）；
  // 独立标签页默认直连。任一通道失败自动切另一条再试一次。
  via: (typeof window !== "undefined" && window.top !== window.self) ? "bridge" : "direct",
  gen: 0, loading: false, force: false, fromShared: false,
  month: curMonth(), start: "", end: "", dim: "agency", scopeKey: "", view: "shift",
  teams: [], teamErr: "",
  recs: [], attErr: "",
  orders: [], kpiErr: "",
  violMap: new Map(),         // v3.49.0：申诉/违规明细运单 → 仅元信息（不产生坏单标签）
  violList: [],               // v3.58.49：申诉明细逐条违规单（违规单号 / 类型 / 申诉状态 / 原因），供「违规单」视图
  violLoaded: false, violLoading: false,   // 共享缓存路径下按需拉取（点「违规单」才取）
  allDay: loadAllDayCfg(),    // v3.48.0：全天班次达标标准（可编辑）
  riderStats: null,           // v3.52.0：骑手维度过滤统计（共 N 名 / 显示 M 名 / 隐藏 X 名）
  t0AllDay: (() => { try { return localStorage.getItem("wb_ql_t0_allday") === "on"; }
    catch (e) { return false; } })(),   // v3.53.0：T0 全天开关（默认关，本机记忆）
  t0Raw: [], t0Info: null, t0Err: "", liveUsed: false
};
/** 读取运力模块写下的整月原始明细（localStorage 在扩展各页面间同源共享）。 */
function readShared(month) {
  try {
    const raw = JSON.parse(localStorage.getItem(SHARE_LS + month) || "null");
    if (!raw || raw.v !== 8 || raw.month !== month) return null;
    if (raw.complete === false) return null;      // 半份数据不复用
    if (!Array.isArray(raw.recs) || !Array.isArray(raw.orders)) return null;
    if (!raw.recs.length && !raw.orders.length) return null;
    if (!raw.ts || Date.now() - raw.ts > 12 * 3600 * 1000) return null;   // 12 小时内有效
    raw.recs = unpackRecs(raw.recs);
    return raw;
  } catch (e) { return null; }
}
/** v3.58.43：清掉旧版本遗留的整月缓存（wb_wf_raw_v1_/v2_ …）。
 *  旧 key 每份 2MB+，叠加后把 localStorage 撑满，新缓存写入静默失败，
 *  「复用运力整月明细」这条零请求快路径永远命中不了。 */
function purgeStaleShared() {
  try {
    const del = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (/^wb_wf_raw_v\d+_/.test(k) && !k.startsWith(SHARE_LS)) del.push(k);
    }
    for (const k of del) localStorage.removeItem(k);
    return del.length;
  } catch (e) { return 0; }
}
function writeShared(month, teams, recs, orders) {
  const payload = JSON.stringify({
    v: 8, month, ts: Date.now(),
    teams: (teams || []).map((t) => ({ id: String(t.id), name: String(t.name || "") })),
    recs: packRecs(recs), orders: orders || []
  });
  try {
    localStorage.setItem(SHARE_LS + month, payload);
  } catch (e) {
    // 配额不足：先清旧版本缓存再试一次
    try {
      if (purgeStaleShared()) localStorage.setItem(SHARE_LS + month, payload);
    } catch (e2) { /* 仍失败不影响出表 */ }
  }
}
function extMsg(msg) {
  return new Promise((resolve) => {
    try {
      if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.sendMessage) {
        chrome.runtime.sendMessage(msg, (r) => resolve(r || {}));
        return;
      }
    } catch (e) { /* 测试环境无扩展运行时 */ }
    resolve({});
  });
}
function checkJson(j, label) {
  if (!j || typeof j !== "object") throw new Error(label + " 未返回 JSON");
  const r = j.result;
  if (r && (r.success === false || String(r.code) === "500")) {
    throw new Error(label + "：" + (r.message || r.msg || "业务失败"));
  }
  if (j.err_code && String(j.err_code) !== "200" && String(j.code) !== "200") {
    throw new Error(label + "：" + (j.msg || "接口拒绝"));
  }
  return j;
}
async function direct(url, method, payload) {
  const opt = { method, credentials: "include", referrerPolicy: "unsafe-url" };
  if (method === "POST") {
    opt.headers = { "Content-Type": "text/plain;charset=UTF-8" };
    opt.body = JSON.stringify(payload || {});
  }
  const r = await fetch(url, opt);
  if (!r.ok) throw new Error("HTTP " + r.status);
  return checkJson(await r.json(), url.split("/").pop().split("/")[0]);
}
async function bridge(url, method, payload) {
  const msg = method === "GET"
    ? { type: "BRIDGE_GET", url }
    : { type: "BRIDGE_API", api: url, payload: payload || {} };
  const resp = await extMsg(msg);
  if (!resp || !resp.ok) throw new Error((resp && resp.error) || "静默桥接通道无响应（可能尚未登录风神）");
  return checkJson(resp.json, "静默桥接");
}
async function request(url, method, payload) {
  const first = state.via;
  const call = (via) => via === "direct" ? direct(url, method, payload) : bridge(url, method, payload);
  try { return await call(first); }
  catch (e) {
    // 限频不切通道：切通道同样撞同一个后端限流，交给 requestRL 退避重试
    if (/频繁|FREQUEN/i.test(String((e && e.message) || e))) throw e;
    const second = first === "direct" ? "bridge" : "direct";
    state.via = second;
    showNotice((first === "direct" ? "直连" : "静默桥接") + "未成功（" +
      (e.message || "未知原因") + "），已自动切到「" +
      (second === "direct" ? "直连" : "静默桥接") + "」重试。", "blue");
    try { return await call(second); }
    catch (e2) { state.via = first; throw e2; }
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** 带「请求太频繁」退避重试的请求：违规处罚 / 考核运单明细接口对连发敏感。 */
async function requestRL(url, method, payload, tries = 3) {
  for (let i = 0; ; i++) {
    try { return await request(url, method, payload); }
    catch (e) {
      const msg = String((e && e.message) || e);
      if (i < tries - 1 && /频繁|FREQUEN/i.test(msg)) {
        await sleep(1500 * (i + 1) + Math.round(Math.random() * 400));
        continue;
      }
      throw e;
    }
  }
}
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

// ---------------------------------------------------------------- UI 小件
function setStatus(t) { $("ql-state").textContent = t || ""; }
function setProgress(pct, text) {
  $("progress-wrap").hidden = pct == null;
  if (pct != null) {
    $("bar").style.width = Math.max(0, Math.min(100, pct)) + "%";
    $("progress-text").textContent = text || "";
  }
}
function showNotice(msg, tone) {
  const n = $("notice");
  if (!msg) { n.hidden = true; n.textContent = ""; return; }
  n.hidden = false;
  n.textContent = msg;
  n.style.borderColor = tone === "blue" ? "#93C5FD" : "#F59E0B";
  n.style.background = tone === "blue" ? "#EFF6FF" : "#FFFBEB";
}

// ---------------------------------------------------------------- 维度 / 范围
function teamNameById() {
  const m = Object.create(null);
  for (const t of state.teams) m[t.id] = t.name;
  return m;
}
function areaOf(teamId, siteName) {
  const names = teamNameById();
  const nm = str(siteName) || names[normId(teamId)] || "";
  const nmKey = String(nm).replace(/^福州/, "").replace(/-UB$/i, "").replace(/站$/, "").replace(/\s+/g, "");
  const stat = SITE_TO_AREA[nm] || Object.entries(SITE_TO_AREA).find(([k]) =>
    String(k).replace(/^福州/, "").replace(/-UB$/i, "").replace(/站$/, "").replace(/\s+/g, "") === nmKey)?.[1];
  const dynObj = dynSiteArea();
  const dyn = dynObj[nm] || Object.entries(dynObj).find(([k]) =>
    String(k).replace(/^福州/, "").replace(/-UB$/i, "").replace(/站$/, "").replace(/\s+/g, "") === nmKey)?.[1];
  return stat || dyn || nm || ("未映射站点 " + normId(teamId));
}
function areaList() {
  const set = new Set();
  for (const t of state.teams) set.add(SITE_TO_AREA[t.name] || dynSiteArea()[t.name] || t.name);
  return [...set];
}
function inScope() { return true; }   // v3.45.0：行实体随维度分组，不再按范围过滤记录（保留空实现兼容旧引用）
function dimNameCn() {
  return { agency: "整商", area: "商圈片", site: "站点", rider: "骑手" }[state.dim] || "";
}

// ---------------------------------------------------------------- 数据源 1/2：出勤明细（含今天实时快照）
async function loadTeams() {
  const j = await request(API_TEAMS, "POST", { metas: {}, params: { request: {} } });
  const d = (j && j.result && j.result.data) || [];
  const arr = Array.isArray(d) ? d : (d.teams || d.list || []);
  return (arr || []).filter((t) => t && t.id).map((t) => ({
    id: normId(t.id), name: String(t.team_name || t.name || t.id)
  }));
}
async function loadSheets(month, teamIds) {
  // 只取与所选区间有交集的段，近 7 天不必拉整月
  const segs = monthSegments(month).filter(([a, b]) => b >= state.start && a <= state.end);
  const sheets = [];
  for (let i = 0; i < segs.length; i++) {
    const [s, e] = segs[i];
    const j = await request(API_ATT_DETAIL, "POST", {
      params: { request: { teamIds, startDate: s, endDate: e } }
    });
    const d = (j && j.result && j.result.data) || {};
    const url = d.url || d.downloadUrl;
    if (!url || !/^https?:/.test(String(url))) throw new Error(`出勤明细 ${s}~${e} 未返回下载链接`);
    sheets.push(...(await XLSX_READER.read(await fetchBinary(String(url)))));
    setProgress(10 + Math.round(((i + 1) / segs.length) * 45), `出勤明细 ${s}~${e}（${i + 1}/${segs.length} 段）`);
    if (segs.length > 1) await new Promise((r) => setTimeout(r, 180));
  }
  return sheets;
}
/** 解析骑手 × 时段明细：返回记录数组。defaultDay 供无「考勤日期」列的实时快照使用。 */
function parseAttSheets(sheets, defaultDay) {
  const out = [];
  for (const sh of sheets || []) {
    const rows = sh && sh.rows;
    if (!rows || rows.length < 2) continue;
    const col = Object.create(null);
    rows[0].forEach((h, i) => {
      const k = str(h);
      if (k && col[k] === undefined) col[k] = i;
    });
    const idx = (...names) => { for (const n of names) if (col[n] !== undefined) return col[n]; return undefined; };
    const iR = idx("骑手ID", "骑手id", "骑手Id");
    const iName = idx("骑手姓名", "姓名", "骑手名称");
    const iS = idx("站点ID", "站点id", "站点Id");
    const iN = idx("站点名称", "团队名称", "站点");
    const iD = idx("考勤日期", "日期");
    const iP = idx("时段", "班次");
    const iOk = idx("是否达成");
    const iSched = idx("是否排班");
    const iStatus = idx("排班状态");    // 实时快照
    const iPlan = idx("排班时段");      // 实时快照：当天排班计划（「午高峰、晚高峰、…」）
    const iO = idx("时段完单量", "完单量");
    const iV = idx("时段有效在线时长", "有效在线时长", "有效在线");
    const iAO = idx("全天完单量");       // 实时快照的全天汇总行专用列
    const iAV = idx("全天有效在线时长");
    if (iR === undefined || iP === undefined) continue;
    for (const r of rows.slice(1)) {
      const rid = normId(r[iR]);
      if (!rid) continue;
      const per = str(r[iP]);
      if (!per) continue;
      const rawDay = iD !== undefined ? str(r[iD]) : str(defaultDay);
      const d8 = rawDay.replace(/\D/g, "").slice(0, 8);
      const day = /^\d{8}$/.test(d8) ? `${d8.slice(0, 4)}-${d8.slice(4, 6)}-${d8.slice(6, 8)}` : rawDay.slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
      const isAllDay = per === "全天";
      // 「是否排班」实际取值为 排班 / 未排班 / 休息 —— 只保留「排班」；
      // 未排班 / 休息行的「是否达成」必为空，不滤掉会把整片格子染成「统计中」。
      if (iSched !== undefined) {
        if (str(r[iSched]) !== "排班") continue;
      } else if (isAllDay) {
        // 实时快照的「全天」是汇总行，不在「排班时段」计划里 —— 改按「排班状态」判断
        if (iStatus !== undefined && str(r[iStatus]) !== "排班") continue;
      } else if (iPlan !== undefined) {
        const plan = str(r[iPlan]);
        const planArr = plan.split(/[、,，]/).map((x) => x.trim()).filter(Boolean);
        if (!planArr.includes(per)) continue;
      }
      const okRaw = iOk !== undefined ? str(r[iOk]) : "";
      const ok = okRaw === "达成" ? 1 : (okRaw === "未达成" ? 0 : -1);
      // 全天行优先取「全天完单量 / 全天有效在线时长」列（实时快照），
      // 历史明细只有「完单量 / 有效在线时长」，iAO/iAV 为 undefined 时自动回退。
      const orders = (isAllDay && iAO !== undefined) ? num(r[iAO]) : (iO !== undefined ? num(r[iO]) : 0);
      const online = (isAllDay && iAV !== undefined) ? str(r[iAV]) : (iV !== undefined ? str(r[iV]) : "");
      out.push({
        rid, name: iName !== undefined ? str(r[iName]) : "",
        teamId: iS !== undefined ? normId(r[iS]) : "",
        siteName: iN !== undefined ? str(r[iN]) : "",
        day, per, ok, orders, online
      });
    }
  }
  return out;
}
/** 当天 T0 实时考勤快照（exportAttendance 忽略日期、永远返回当前实时数据）。
 *  v3.53.0 恢复使用：由 loadT0() 解析后按出勤达成口径判定已结束班次。 */
async function loadLiveToday(teamIds, today) {
  const j = await request(API_ATT_LIVE, "POST", {
    params: { request: { teamIds, startDate: today, endDate: today } }
  });
  const d = (j && j.result && j.result.data) || {};
  const url = d.url || d.downloadUrl;
  if (!url || !/^https?:/.test(String(url))) throw new Error("实时考勤快照未返回下载链接");
  return await XLSX_READER.read(await fetchBinary(String(url)));
}

// ---------------------------------------------------------------- 数据源 3：坏单（Radio 4 筛选 + 违规处罚补全）
/** 解析一页考核运单明细（带日期），按运单ID 去重合并进 seen（同单标记取并集）。 */
/** 违规处罚 / 申诉明细 item → 仅解析元信息（v3.49.0）。
 *  用户口径：申诉明细只提供运单号用于回查「匹配」考核运单明细，坏单标签一律以考核明细
 *  的 6 个「是否XX单」列为准；违规分类（COMPLAIN / BAD_REVIEW）不再产生任何坏单标签。
 *  violationTime「2026-11-12T22:46:16」/ knightInfo「ID-姓名」/ teamInfo「ID-站点名」
 *  仅用于补全考核明细行缺失的日期 / 骑手 / 站点。 */
function violationMeta(x) {
  const tid = str(x && x.trackingId);
  if (!tid) return null;
  const d8 = String((x && x.violationTime) || "").replace(/\D/g, "").slice(0, 8);
  const day = /^\d{8}$/.test(d8) ? `${d8.slice(0, 4)}-${d8.slice(4, 6)}-${d8.slice(6, 8)}` : "";
  const ki = String((x && x.knightInfo) || "").split("-");
  const ti = String((x && x.teamInfo) || "").split("-");
  return {
    tid, day,
    vid: String((x && x.violationOrderId) || ""),        // 违规单号（申诉详情里的「违规单号」）
    time: String((x && x.violationTime) || ""),          // 违规时间（YYYY-MM-DDTHH:mm:ss）
    rid: normId(ki[0] || ""), rname: ki.slice(1).join("-"),
    teamId: normId(ti[0] || ""), siteName: ti.slice(1).join("-"),
    category: String((x && x.violationCategory) || "").toUpperCase(),
    vtype: num(x && x.violationType),
    status: num(x && x.violationStatus),
    appeal: num(x && x.appealStatus),
    reason: String((x && x.violationReason) || "").trim()
  };
}
/** v3.57.8：同一运单可能有多条违规，按分类收集违规原因。 */
function mergeViolMeta(prev, v) {
  if (!prev) return;
  if (!prev.reasons) prev.reasons = {};
  if (v.reason) {
    const arr = prev.reasons[v.category] || (prev.reasons[v.category] = []);
    if (!arr.includes(v.reason)) arr.push(v.reason);
  }
}
/** 按坏单标签挑对应分类的违规原因（物流责→取消、投诉/提前点→投诉、差评→差评、索赔→索赔）。 */
function violReasonOf(o, v) {
  if (!o || !v || !v.reasons) return "";
  const cats = [];
  for (const k of ["lgt", "complain", "negative", "claim", "early"]) {
    if (o[k] && VIOL_CAT_BY_TAG[k] && !cats.includes(VIOL_CAT_BY_TAG[k])) cats.push(VIOL_CAT_BY_TAG[k]);
  }
  const parts = [];
  for (const cat of cats) {
    for (const r of (v.reasons[cat] || [])) if (!parts.includes(r)) parts.push(r);
  }
  return parts.join("；");
}
/** v3.49.0：申诉明细只补元信息 —— 绝不产生坏单标签、绝不新建坏单行。
 *  v3.57.8：同时把违规原因挂到已命中的坏单上（所有坏单都能看具体原因）。 */
function applyViolationMeta(seen) {
  let filled = 0;
  for (const [tid, v] of state.violMap) {
    const cur = seen.get(tid);
    if (!cur || !hasKpiTag(cur)) continue;
    let hit = false;
    if (!cur.day && v.day) { cur.day = v.day; hit = true; }
    if (!cur.rid && v.rid) { cur.rid = v.rid; hit = true; }
    if (!cur.rname && v.rname) { cur.rname = v.rname; hit = true; }
    if (!cur.teamId && v.teamId) { cur.teamId = v.teamId; hit = true; }
    if (!cur.siteName && v.siteName) { cur.siteName = v.siteName; hit = true; }
    if (!cur.reason) {
      const reason = violReasonOf(cur, v);
      if (reason) { cur.reason = reason; hit = true; }
    }
    if (hit) filled++;
  }
  return { filled };
}
/** 坏单标签唯一来源 = 考核运单明细 5 列；全「否」的回查命中行不算坏单。 */
function hasKpiTag(o) { return !!(o && (o.lgt || o.complain || o.negative || o.early || o.claim || o.high)); }
function keepKpiTagged(seen) {
  let dropped = 0;
  for (const [tid, o] of seen) {
    if (!hasKpiTag(o)) { seen.delete(tid); dropped++; }
  }
  return dropped;
}
function parseBadRows(j, seen) {
  const d = (j && j.result && j.result.data) || {};
  const heads = (d.multiHeaders || [])[0] || [];
  const rows = Array.isArray(d.data) ? d.data : [];
  const ix = (n) => heads.indexOf(n);
  const iT = ix("运单ID"), iR = ix("骑手ID"), iD = ix("日期");
  const iName = ix("骑手姓名"), iS = ix("站点ID"), iN = ix("站点名称");
  const iCreate = ix("运单创建时间");
  const iF = KPI_COLS.map(ix);
  if (iT < 0 || iR < 0 || iF.some((i) => i < 0)) return { rows: 0 };
  for (const row of rows) {
    const cells = Array.isArray(row) ? row : [];
    const val = (i) => (i >= 0 && cells[i] && cells[i].content != null)
      ? String(cells[i].content).trim() : "";
    const tid = val(iT);
    if (!tid) continue;
    // 真机核实：「日期」列是 20261111 这类 8 位紧凑格式（也可能是 2026-11-11 / 带时间），
    // 统一归一成 YYYY-MM-DD；日期列缺失时退到「运单创建时间」。
    const d8 = (iD >= 0 ? val(iD) : "").replace(/\D/g, "").slice(0, 8)
      || (iCreate >= 0 ? val(iCreate) : "").replace(/\D/g, "").slice(0, 8);
    const day = /^\d{8}$/.test(d8) ? `${d8.slice(0, 4)}-${d8.slice(4, 6)}-${d8.slice(6, 8)}` : "";
    const early = val(iF[3]) === "是" ? 1 : 0;
    const lgtRaw = val(iF[0]) === "是";
    const high = lgtRaw && val(iF[5]) === "是" ? 1 : 0;
    const rec = {
      tid, day,
      rid: val(iR), rname: iName >= 0 ? val(iName) : "",
      teamId: iS >= 0 ? normId(val(iS)) : "",
      siteName: iN >= 0 ? val(iN) : "",
      // 高笔单未完成单：高笔单 + 物流责取消；两个标签同时保留（物流责 + 高笔单未完成单）
      lgt: lgtRaw ? 1 : 0,
      complain: val(iF[1]) === "是" ? 1 : 0,
      negative: val(iF[2]) === "是" ? 1 : 0,
      early,
      // 索赔单全量，排除提前点索赔（已计提前点，不重复）
      // v3.58.44：索赔按「是否索赔单」原值统计，不再扣掉提前点索赔 ——
      // 与 KPI 明细列口径一致（用户核对：11 月索赔 79 = 62 + 17 单同时命中提前点）。
      claim: val(iF[4]) === "是" ? 1 : 0,
      high
    };
    const prev = seen.get(tid);
    if (prev) {
      for (const k of ["lgt", "complain", "negative", "early", "claim", "high"]) prev[k] = Math.max(prev[k], rec[k]);
      if (!prev.day && rec.day) prev.day = rec.day;
      if (!prev.rname && rec.rname) prev.rname = rec.rname;
      if (!prev.siteName && rec.siteName) prev.siteName = rec.siteName;
      if (!prev.teamId && rec.teamId) prev.teamId = rec.teamId;
    } else {
      seen.set(tid, rec);
    }
  }
  return { rows: rows.length };
}
/** 违规处罚列表（申诉明细）：按 2 天分段拉整月。
 *  v3.57.17：新口径 —— 先取本月违规处罚全量，删掉「申诉成功」(appealStatus=30)
 *  和「违规分类 = 超时」(OVERTIME)，剩下的运单号批量回查考核明细确认坏单标签。
 *  接口对连发敏感（实测连发 6 段即触发「请求太频繁」），段间加 400ms 间隔 + 限频退避重试。 */
async function loadViolationTrackingIds(b) {
  const tids = new Set();
  const claimTids = new Set();
  state.violClaimCount = 0;
  state.violTotal = 0;
  state.violAppealPass = 0;
  state.violOvertime = 0;
  state.violMap = new Map();
  state.violExcluded = new Set();
  const violList = [];        // v3.58.49：逐条违规单（含超时），供「违规单」视图与导出
  for (let d = 1; d <= b.maxDay; d += VIOL_SEG_DAYS) {
    const segEnd = Math.min(d + VIOL_SEG_DAYS - 1, b.maxDay);
    const start = new Date(b.y, b.m - 1, d, 0, 0, 0).getTime();
    const end = new Date(b.y, b.m - 1, segEnd, 23, 59, 59, 999).getTime();
    for (let p = 1; p <= VIOL_MAX_PAGES; p++) {
      const j = await requestRL(API_VIOLATION, "POST", {
        params: { request: {
          violationStartTime: start, violationEndTime: end,
          pageNo: p, pageSize: 500
        } }
      });
      const d0 = (j && j.result && j.result.data) || {};
      const list = Array.isArray(d0.violationEventList) ? d0.violationEventList : [];
      for (const x of list) {
        state.violTotal += 1;
        const v = violationMeta(x);
        if (!v) continue;
        violList.push(v);        // 违规单视图要全量（含超时、含申诉成功，明细里标状态）
        if (v.appeal === 30) state.violAppealPass += 1;   // v3.58.44：只计数，不再整单剔除（KPI 列已反映申诉结果）
        if (v.category === "OVERTIME") { state.violOvertime += 1; continue; }   // 超时类不会产生坏单标签，跳过即可
        tids.add(v.tid);
        if (v.category === "CLAIM") claimTids.add(v.tid);
        const prev = state.violMap.get(v.tid);
        if (prev) {
          if (!prev.day && v.day) prev.day = v.day;
          if (!prev.rid && v.rid) prev.rid = v.rid;
          if (!prev.rname && v.rname) prev.rname = v.rname;
          if (!prev.teamId && v.teamId) prev.teamId = v.teamId;
          if (!prev.siteName && v.siteName) prev.siteName = v.siteName;
          mergeViolMeta(prev, v);
        } else {
          state.violMap.set(v.tid, v);
          mergeViolMeta(v, v);
        }
      }
      if (!list.length || list.length < 500 || (d0.count && p * 500 >= d0.count)) break;
    }
    setProgress(58 + Math.round((d / b.maxDay) * 22), `违规处罚 ${monthStr(new Date(b.y, b.m - 1, d))}-${padDay(d)} 段完成`);
    if (d + VIOL_SEG_DAYS <= b.maxDay) await sleep(400);   // 段间限速，避免触发「请求太频繁」
  }
  state.violClaimCount = claimTids.size;
  // 区间跨月时 loadBadOrders 会按月调用本函数，这里累加（loadAll 开头会清空）
  state.violList = state.violList.concat(violList);
  state.violLoaded = true;
  return [...tids];
}
/** 一次性提交全部运单号，结果分页合并；失败自动对半拆分。
 *  v3.58.42：必须带 ds —— 实测不带 ds 时接口默认只查「今天」，历史运单全部返回 0 行
 *  （坏单整月为 0 的根因）。ds 由调用方给出跨月回看窗口。 */
async function kpiQueryBadTids(tids, seen, ds) {
  const base = { trackingId: tids.join(",") };
  if (ds) base.ds = ds;
  for (let page = 1; page <= KPI_TID_MAX_PAGES; page++) {
    // v3.58.44：KPI 回查限流很敏感，重试 5 次再放弃（避免少 1~2 单）
    const j = await requestRL(API_KPI_DETAIL, "POST", {
      params: { request: {
        queryParam: base,
        planType: "UPLUS_AGENCY", tabCode: "TRACK_UB",
        pageIndex: page, pageSize: KPI_PAGE_SIZE
      } }
    }, 5);
    const d = (j && j.result && j.result.data) || {};
    const list = Array.isArray(d.data) ? d.data : [];
    parseBadRows(j, seen);
    if (!list.length || list.length < KPI_PAGE_SIZE) break;
    await sleep(120);
  }
}
async function kpiQueryAllBadTids(tids, seen, ds) {
  // v3.58.44：运单号改为按 300 个一组提交 —— 不再整单剔除后候选单从 ~425 涨到 ~900，
  // 一次拼接 900 个 id 容易触发接口限流 / 静默截断，分组后结果更稳。
  if (tids.length > KPI_TID_CHUNK) {
    let firstErr = "";
    for (let i = 0; i < tids.length; i += KPI_TID_CHUNK) {
      const err = await kpiQueryAllBadTids(tids.slice(i, i + KPI_TID_CHUNK), seen, ds);
      firstErr = firstErr || err;
      await sleep(500);
    }
    return firstErr;
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    try { await kpiQueryBadTids(tids, seen, ds); return ""; }
    catch (e) {
      const msg = String((e && e.message) || e);
      const transient = /频繁|TOO_FREQUENT|303|HTTP 5\d\d|Failed to fetch|network|timeout|超时/i.test(msg);
      if (transient && attempt === 0) { await sleep(1000); continue; }
      if (tids.length <= 1) return msg;
      const mid = Math.floor(tids.length / 2);
      const e1 = await kpiQueryAllBadTids(tids.slice(0, mid), seen, ds);
      const e2 = await kpiQueryAllBadTids(tids.slice(mid), seen, ds);
      return e1 || e2;
    }
  }
  return "";
}
/** v3.58.41：跨月坏单 —— 运单上月完成、违规本月才判定（差评/投诉/索赔终态晚于完单日）。
 *  本月矩阵按「违规日期」计入，否则按完单日过滤会整单丢失；原完单日保留在 orderDay 供明细展示。 */
function reattributeCrossMonth(orders, b) {
  const firstStr = `${b.y}-${padDay(b.m)}-01`;
  const lastStr = `${b.y}-${padDay(b.m)}-${padDay(b.lastDay)}`;
  const inMonth = (d) => d && d >= firstStr && d <= lastStr;
  let moved = 0;
  for (const o of orders) {
    const v = state.violMap && state.violMap.get(o.tid);
    const vd = v && v.day;
    if (!vd || inMonth(o.day) || !inMonth(vd)) continue;
    o.orderDay = o.orderDay || o.day;
    o.day = vd;
    o.crossMonth = true;
    moved++;
  }
  return moved;
}
/** 近 7 天兜底：直接用 4 类问题订单筛选扫考核明细（不跨本月）。 */
async function loadKpiRecentBad(b, seen) {
  const now = new Date();
  const today0 = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const month0 = new Date(b.y, b.m - 1, 1).getTime();
  const start = Math.max(today0 - (KPI_RECENT_DAYS - 1) * 86400000, month0);
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999).getTime();
  let firstErr = "";
  for (const f of KPI_FILTERS) {
    for (let page = 1; page <= 10; page++) {
      let j = null;
      try {
        j = await requestRL(API_KPI_DETAIL, "POST", { params: { request: {
          queryParam: Object.assign({ ds: [start, end] }, f),
          planType: "UPLUS_AGENCY", tabCode: "TRACK_UB",
          pageIndex: page, pageSize: KPI_PAGE_SIZE
        } } });
      } catch (e) { firstErr = firstErr || String((e && e.message) || e); break; }
      const d = (j && j.result && j.result.data) || {};
      const list = Array.isArray(d.data) ? d.data : [];
      parseBadRows(j, seen);
      if (!list.length || list.length < KPI_PAGE_SIZE) break;
      await sleep(120);
    }
  }
  return firstErr;
}

async function loadBadOrders(month, onStep) {
  const b = monthBounds(month);
  const seen = new Map();
  state.violMap = new Map();
  // v3.57.17：坏单唯一入口 = 本月违规处罚（去申诉成功 / 去超时）→ 考核运单确认，
  // 不再额外跑 4 个 Radio 筛选，避免把已申诉成功或超时单混进来。
  setProgress(55, "坏单：本月违规处罚拉取中（跳过超时类）…");
  // 与运力模块同款补全：4 个 Radio 筛选漏普通差评 / 投诉 / 索赔，用申诉明细运单号并集补齐
  try {
    const tids = await loadViolationTrackingIds(b);
    if (tids.length) {
      // v3.58.42：回查窗口向前回看，覆盖「上月完单、本月才判违规」的坏单
      const lookDs = [b.start - KPI_TID_LOOKBACK_DAYS * 86400000, b.end];
      setProgress(80, `坏单：违规运单号回查（整包 ${tids.length} 单）…`);
      const err = await kpiQueryAllBadTids(tids, seen, lookDs);
      if (err) console.warn("[viol] 运单回查部分失败:", err);
      setProgress(84, `坏单：违规运单号回查完成（${tids.length} 单）`);
    }
    // v3.58.11：违规明细有延迟，近 7 天用考核明细 4 类筛选兜底
    // v3.58.27：与运力模块共用限流，30 分钟内最多跑一次
    try {
      let allowed = false;
      try {
        const at = Number(localStorage.getItem("wb_kpi_recent_at") || 0);
        allowed = Date.now() - at > 30 * 60 * 1000;
        if (allowed) localStorage.setItem("wb_kpi_recent_at", String(Date.now()));
      } catch (e) { allowed = true; }
      if (allowed) await loadKpiRecentBad(b, seen);
    } catch (e) {
      console.warn("[viol] 近 7 天兜底失败:", e && e.message);
    }
    // v3.58.44：不再按「申诉成功 / 超时」整单剔除 —— 考核运单明细的 6 个标签列
    // 已经是申诉后的最终结果，整单删会把同单其它成立的标签（尤其索赔）一起删掉。
  } catch (e) {
    console.warn("[viol] 坏单补全失败（不影响 Radio 筛选结果）:", e && e.message);
  }
  // v3.57.16：索赔单只认考核运单明细「是否索赔单 = 是」的确认结果，未确认的不展示
  state.claimConfirmed = [...seen.values()].filter((o) => o.claim).length;
  setProgress(86, `索赔单：申诉明细 ${int(state.violClaimCount)} 单 → 考核运单确认 ${int(state.claimConfirmed)} 单（未确认不显示）`);
  // v3.49.0：坏单数量一律以考核运单明细 6 个标签列为准。
  // 申诉 / 违规明细只提供运单号用于回查匹配；命中但 4 列全「否」的单不计坏单
  // （v3.47.0 曾把违规分类当独立标签，导致 149 个成立单被计入、坏单虚高）。
  const vm = applyViolationMeta(seen);
  const crossMoved = reattributeCrossMonth([...seen.values()], b);
  if (crossMoved) setProgress(87, `跨月坏单：${crossMoved} 单按违规日期计入本月`);
  const dropped = keepKpiTagged(seen);
  if (vm.filled || dropped)
    setProgress(88, `按考核明细标签定稿：${vm.filled} 单补元信息 / ${dropped} 单无标签剔除`);
  return [...seen.values()];
}

/** 用保存的 T0 原始快照重算判定（切换「T0 全天」开关 / 改全天标准时立即重算，不重新取数）。 */
function refreshT0() {
  const t = todayYmd();
  const raw = (state.t0Raw || []).map((r) => Object.assign({}, r, { day: t }));
  const v = applyT0Verdict(raw, new Date());
  state.recs = [...(state.recs || []).filter((r) => !r.t0), ...v.recs];
  state.t0Info = {
    ended: v.ended, ongoing: v.ongoing,
    rows: v.recs.length, allDay: state.t0AllDay, used: state.liveUsed
  };
}
/** 当前月拉一次 T0 实时考勤快照，按出勤达成口径判定后并入 state.recs。
 *  快照只在内存里用，绝不写进同源共享缓存（缓存只存 T+1 结算的历史明细）。 */
async function loadT0(teamIds, gen) {
  state.t0Raw = []; state.t0Info = null; state.t0Err = "";
  const t0 = todayYmd();
  if (!(t0 >= state.start && t0 <= state.end) || !teamIds || !teamIds.length) return;
  try {
    const live = await loadLiveToday(teamIds, todayYmd());
    if (gen !== state.gen) return;
    state.t0Raw = parseAttSheets(live, todayYmd());
    state.liveUsed = true;
    refreshT0();
  } catch (e) {
    state.t0Err = String((e && e.message) || e);
    state.t0Raw = [];
  }
}
function toggleT0AllDay() {
  const t0 = todayYmd();
  if (!(t0 >= state.start && t0 <= state.end)) {
    showNotice("「T0 全天」只对当前区间包含今天时生效；把区间调到今天再调整。", "blue");
    return;
  }
  state.t0AllDay = !state.t0AllDay;
  try { localStorage.setItem("wb_ql_t0_allday", state.t0AllDay ? "on" : "off"); } catch (e) { /* 无痕忽略 */ }
  if (state.t0Raw.length) refreshT0();
  renderAll();
  showNotice(state.t0AllDay
    ? "T0「全天」已临时打开：一天没过完，这批人仅供参考，次日 T+1 结算后以历史明细为准。"
    : "T0「全天」已关闭（默认）：当天不判全天，避免未结算数据被算成大片炸班。", "blue");
}

// ---------------------------------------------------------------- 取数总流程
async function loadAll(force) {
  if (state.loading) return;
  state.loading = true;
  const gen = ++state.gen;
  $("btn-refresh").disabled = true;
  showNotice("");
  state.force = !!force;
  state.fromShared = false;
  state.teamErr = state.attErr = state.kpiErr = "";
  state.recs = []; state.orders = []; state.liveUsed = false;
  state.violList = []; state.violLoaded = false;   // v3.58.49：违规单视图数据（整月重拉时清空）
  const subEl = $("sub"); if (subEl) subEl.textContent = "";   // 清掉 HTML 里的初始提示，避免一直挂着「正在读取登录态」
  state.t0Raw = []; state.t0Info = null; state.t0Err = "";   // v3.53.0：切月不残留 T0 快照

  // v3.46.0：运力模块已把整月原始明细写进同源缓存 —— 质量运营直接复用，零重复请求。
  // 「立即刷新」= force，跳过缓存重新拉一遍。
  const months = rangeMonthList(state.start, state.end);
  const fullMonth = fullMonthOf(state.start, state.end);
  const shared = (!state.force && fullMonth) ? readShared(fullMonth) : null;
  if (shared) {
    state.teams = shared.teams || [];
    state.recs = settledRecs(shared.recs || [], fullMonth);
    state.orders = (shared.orders || []).filter((o) => o.day && hasKpiTag(o));
    state.claimConfirmed = state.orders.filter((o) => o.claim).length;   // 复用缓存时也把索赔确认数算出来
    state.fromShared = true;
    if (!state.teams.length) { try { state.teams = await loadTeams(); } catch (e) { /* 站点名映射降级 */ } }
    // v3.53.0：缓存只含 T+1 历史明细，当天 T0 另拉一次实时快照（出勤达成口径）
    await loadT0(state.teams.map((t) => t.id), gen);
    if (gen !== state.gen) { state.loading = false; return; }
    setProgress(null);
    renderAll();
    if (state.view === "viol" && !state.violLoaded) loadViolationsOnly();
    const at = new Date(shared.ts).toTimeString().slice(0, 5);
    showNotice(`已复用运力模块 ${fullMonth} 的整月明细（${at} 取数）：出勤 ${state.recs.length} 行 / 坏单 ${state.orders.length} 单；当天 T0 按出勤达成口径单独取数。需要最新数据点「立即刷新」强制重拉。`, "blue");
    setStatus(`复用运力模块 · ${at}`);
    $("btn-refresh").disabled = false;
    state.loading = false;
    state.force = false;
    return;
  }
  setProgress(2, "读取站点列表…");
  try {
    state.teams = await loadTeams();
  } catch (e) {
    state.teamErr = String((e && e.message) || e);
  }
  if (gen !== state.gen) { state.loading = false; return; }
  if (!state.teams.length) {
    setProgress(null);
    setStatus("");
    $("btn-refresh").disabled = false;
    showNotice("站点列表（getTeamsAll）未取到：" + state.teamErr + "。出勤明细需要站点列表才能拉取，可点「立即刷新」重试。");
    renderAll();
    state.loading = false;
    return;
  }
  const teamIds = state.teams.map((t) => t.id);
  try {
    const sheets = [];
    for (const m of months) {
      const part = await loadSheets(m, teamIds);
      if (gen !== state.gen) { state.loading = false; return; }
      sheets.push(...part);
    }
    state.recs = settledRecs(parseAttSheets(sheets));
  } catch (e) {
    state.attErr = String((e && e.message) || e);
    state.recs = [];
  }
  setProgress(55, "坏单明细拉取中…");
  try {
    const seenOrder = new Map();
    for (const m of months) {
      const part = await loadBadOrders(m);
      if (gen !== state.gen) { state.loading = false; return; }
      for (const o of part) if (o.tid && !seenOrder.has(o.tid)) seenOrder.set(o.tid, o);
    }
    state.orders = [...seenOrder.values()].filter((o) => o.day && hasKpiTag(o)
      && o.day >= state.start && o.day <= state.end);
  } catch (e) {
    state.kpiErr = String((e && e.message) || e);
    state.orders = [];
  }
  if (gen !== state.gen) { state.loading = false; return; }
  // v3.53.0：当天 T0 参考「出勤达成」—— 实时快照只统计已结束班次、双门槛判定，
  // 未结束显示「统计中」、全天默认不判；恢复当天这一列，不再整列砍掉。
  setProgress(92, "当天 T0 实时快照（出勤达成口径）…");
  await loadT0(teamIds, gen);
  if (gen !== state.gen) { state.loading = false; return; }
  setProgress(100, "");
  setProgress(null);
  // 共享缓存只写 T+1 结算的历史明细，T0 快照绝不入缓存
  if (fullMonth) writeShared(fullMonth, state.teams, settledRecs(state.recs), state.orders);
  renderAll();
  const errs = [state.teamErr && "站点列表", state.attErr && "出勤明细", state.kpiErr && "坏单明细"].filter(Boolean);
  if (errs.length) showNotice("部分数据源未取到：" + errs.join("、") + "，对应行列显示「—」，可点「立即刷新」重试。");
  setStatus(`取数完成 ${new Date().toTimeString().slice(0, 5)}${state.via === "bridge" ? " · 静默桥接" : ""}`);
  $("btn-refresh").disabled = false;
  state.loading = false;
  if (state.view === "viol" && !state.violLoaded) loadViolationsOnly();
}

// ---------------------------------------------------------------- 矩阵聚合（行 = 骑手，列 = 日期）
/** 行实体随维度变化（v3.45.0）：整商 = 1 行汇总；商圈片 / 站点 = 各一行；
 *  骑手 = 只显示本月有炸班或坏单的骑手。返回 [{key, name, sub}]。 */
function entityRows() {
  const d = state.dim;
  if (d === "agency") return [{ key: "__AGENCY__", name: "整商汇总", sub: "" }];
  if (d === "area") {
    const m = new Map();   // area -> {sites:Set}
    for (const r of state.recs) {
      const a = areaOf(r.teamId, r.siteName);
      if (!m.has(a)) m.set(a, new Set());
      m.get(a).add(normId(r.teamId) || a);
    }
    for (const o of state.orders) {
      if (!hasKpiTag(o)) continue;
      const a = areaOf(o.teamId, o.siteName);
      if (!m.has(a)) m.set(a, new Set());
      m.get(a).add(normId(o.teamId) || a);
    }
    for (const v of state.violList) {
      const a = areaOf(v.teamId, v.siteName);
      if (!m.has(a)) m.set(a, new Set());
      m.get(a).add(normId(v.teamId) || a);
    }
    return [...m.entries()].map(([a, sites]) =>
      ({ key: "A|" + a, name: a, sub: `${sites.size} 个站点` }))
      .sort((x, y) => x.name.localeCompare(y.name, "zh-CN"));
  }
  if (d === "site") {
    const names = teamNameById();
    const m = new Map();   // teamId -> name
    for (const r of state.recs) m.set(normId(r.teamId) || normId(r.siteName), str(r.siteName));
    for (const o of state.orders) {
      if (!hasKpiTag(o)) continue;
      m.set(normId(o.teamId) || normId(o.siteName), str(o.siteName));
    }
    for (const v of state.violList) {
      m.set(normId(v.teamId) || normId(v.siteName), str(v.siteName));
    }
    return [...m.entries()].map(([tid, sn]) =>
      ({ key: "S|" + tid, name: sn || names[tid] || ("站点 " + tid),
        sub: areaOf(tid, sn) }))
      .sort((x, y) => x.name.localeCompare(y.name, "zh-CN"));
  }
  // 骑手维度（v3.52.0）：严格只显示「当前视图」本月确实有问题的骑手 ——
  //   炸班次视图：整月炸班次数 > 0；坏单视图：整月坏单标签数 > 0。
  // 旧版取「炸班 ∪ 坏单」并集，导致坏单视图里出现大量整行空白、本月合计为「—」的
  // 骑手（整月累积有过一次炸班的人本就很多），看起来完全像没有过滤。
  // 汇总口径与矩阵行末「本月合计」完全一致：炸班 = recOk()===0 的班次数（全天走自定义标准），
  // 坏单 = 6 个标签数之和（一个订单命中多个标签各计一次）。
  const infos = riderInfoMap();
  const shiftTotal = new Map(), badTotal = new Map(), violTotal = new Map();
  const inc = (m, rid, n) => { const k = normId(rid); if (k) m.set(k, (m.get(k) || 0) + n); };
  for (const r of state.recs) if (recOk(r) === 0) inc(shiftTotal, r.rid, 1);
  for (const o of state.orders) {
    const n = (o.lgt || 0) + (o.complain || 0) + (o.negative || 0) + (o.early || 0);
    if (n) inc(badTotal, o.rid, n);
  }
  for (const v of state.violList) inc(violTotal, v.rid, 1);   // v3.58.49：违规单视图
  const viewShift = state.view === "shift";
  const viewViol = state.view === "viol";
  const all = [...infos.values()];
  const list = all.filter((r) => viewViol
    ? (violTotal.get(r.rid) || 0) > 0
    : (viewShift ? (shiftTotal.get(r.rid) || 0) : (badTotal.get(r.rid) || 0)) > 0);
  // 过滤效果可见化：标题显示「共 N 名 / 显示 M 名 / 隐藏 X 名」
  state.riderStats = {
    total: all.length, shown: list.length, hidden: all.length - list.length, view: state.view
  };
  // 主排序 = 当前视图的整月合计（多 → 少）；相同则按另一视图的整月合计（多 → 少）；最后按姓名
  list.sort((a, b) => {
    const as = shiftTotal.get(a.rid) || 0, bs = shiftTotal.get(b.rid) || 0;
    const ab = badTotal.get(a.rid) || 0, bb = badTotal.get(b.rid) || 0;
    const av = violTotal.get(a.rid) || 0, bv = violTotal.get(b.rid) || 0;
    const primary = viewViol ? bv - av : (viewShift ? bs - as : bb - ab);
    if (primary) return primary;
    const secondary = viewViol ? bb - ab : (viewShift ? bb - ab : bs - as);
    if (secondary) return secondary;
    return String(a.name || a.rid).localeCompare(String(b.name || b.rid), "zh-CN");
  });
  return list.map((r) => {
    const site = r.siteName || r.area || "";
    const sf = shiftTotal.get(r.rid) || 0, bd = badTotal.get(r.rid) || 0;
    const vd = violTotal.get(r.rid) || 0;
    return {
      key: "R|" + r.rid, name: r.name || r.rid,
      sub: (site ? site + " · " : "") + `整月炸班 ${sf} / 坏单 ${bd} / 违规单 ${vd}`
    };
  });
}
/** 骑手信息（主站点 = 本月班次最多的站点），供骑手维度行与弹层使用。 */
function riderInfoMap() {
  const map = new Map();
  const riderOf = (rid) => {
    if (!map.has(rid)) map.set(rid, { rid, name: "", sites: new Map() });
    return map.get(rid);
  };
  for (const rec of state.recs) {
    const rid = normId(rec.rid);
    if (!rid || rid === "0") continue;
    const r = riderOf(rid);
    if (rec.name && !r.name) r.name = rec.name;
    const key = normId(rec.teamId) + "\u0001" + str(rec.siteName);
    r.sites.set(key, (r.sites.get(key) || 0) + 1);
  }
  for (const o of state.orders) {
    const rid = normId(o.rid);
    if (!rid || rid === "0") continue;
    const r = riderOf(rid);
    if (o.rname && !r.name) r.name = o.rname;
    if (!r.sites.size) {
      const key = normId(o.teamId) + "\u0001" + str(o.siteName);
      r.sites.set(key, (r.sites.get(key) || 0) + 1);
    }
  }
  // v3.58.49：违规单里出现、但本月没有排班/坏单的骑手也要有行
  for (const v of state.violList) {
    const rid = normId(v.rid);
    if (!rid || rid === "0") continue;
    const r = riderOf(rid);
    if (v.rname && !r.name) r.name = v.rname;
    if (!r.sites.size) {
      const key = normId(v.teamId) + "\u0001" + str(v.siteName);
      r.sites.set(key, (r.sites.get(key) || 0) + 1);
    }
  }
  for (const r of map.values()) {
    let best = "", bestN = -1;
    for (const [k, n] of r.sites) if (n > bestN) { bestN = n; best = k; }
    const [teamId, siteName] = best ? best.split("\u0001") : ["", ""];
    r.teamId = teamId; r.siteName = siteName;
    r.area = areaOf(teamId, siteName);
  }
  return map;
}
/** 记录（出勤行 / 坏单）→ 当前维度下的行实体键（与 entityRows 的 key 一一对应）。 */
function entityKeyOf(rec) {
  const d = state.dim;
  if (d === "agency") return "__AGENCY__";
  if (d === "area") return "A|" + areaOf(rec.teamId, rec.siteName);
  if (d === "site") return "S|" + (normId(rec.teamId) || normId(rec.siteName));
  return "R|" + normId(rec.rid);          // rider
}
/** 按行实体分组的炸班次矩阵：Map(key -> Map(day -> {fails:Map(班次->人数), sched, unk, list}))。 */
function shiftMatrix() {
  const cells = new Map();
  for (const r of state.recs) {
    const ek = entityKeyOf(r);
    let m = cells.get(ek);
    if (!m) cells.set(ek, m = new Map());
    let c = m.get(r.day);
    if (!c) m.set(r.day, c = { fails: new Map(), sched: 0, unk: 0, list: [] });
    c.sched++;
    const ok = recOk(r);        // 全天按可编辑标准判定，其它班次采信系统标记
    if (ok === 0) c.fails.set(r.per, (c.fails.get(r.per) || 0) + 1);
    else if (ok === -1) c.unk++;
    if (r.t0) c.t0 = true;      // v3.53.0：T0 单元格即便已有炸班，也保留「统计中」提示
    c.list.push(r);
  }
  return cells;
}
/** 按行实体分组的坏单矩阵：Map(key -> Map(day -> {lgt, complain, negative, early, list}))。
  * 一个订单命中多个标签时每个标签各计一次（用户口径）。 */
function badMatrix() {
  const cells = new Map();
  for (const o of state.orders) {
    if (!hasKpiTag(o)) continue;
    const ek = entityKeyOf(o);
    let m = cells.get(ek);
    if (!m) cells.set(ek, m = new Map());
    let c = m.get(o.day);
    if (!c) m.set(o.day, c = { lgt: 0, complain: 0, negative: 0, early: 0, claim: 0, high: 0, list: [] });
    for (const [k] of BAD_COLS) if (o[k]) c[k]++;
    c.list.push(o);
  }
  return cells;
}

// ---------------------------------------------------------------- 违规单（申诉明细）视图 v3.58.49
/** 违规分类 → 中文（单元格按分类分组显示）。 */
const VIOL_CATS = [["OVERTIME", "超时"], ["CANCEL", "物流责"], ["COMPLAIN", "投诉"], ["BAD_REVIEW", "差评"], ["CLAIM", "索赔"]];
const violCatName = (c) => (VIOL_CATS.find(([k]) => k === c) || [c, c || "其它"])[1];
/** 申诉状态（风神「违规处罚 → 申诉状态」下拉的真实取值）：
 *  -1 不可申诉 / 10 待申诉 / 20 申诉中 / 30 申诉成功 / 40 申诉失败 / 50 申诉过期。 */
function violAppealName(v) {
  const n = num(v);
  if (n === -1) return "不可申诉";
  if (n === 10) return "待申诉";
  if (n === 20) return "申诉中";
  if (n === 30) return "申诉成功";
  if (n === 40) return "申诉失败";
  if (n === 50) return "申诉过期";
  return n ? `状态${n}` : "未申诉";
}
/** 违规单矩阵：Map(实体 key -> Map(日期 -> {n, cats, list}))。按违规时间归日。 */
function violMatrix() {
  const cells = new Map();
  for (const v of state.violList) {
    if (!v.day) continue;
    const ek = entityKeyOf(v);
    let m = cells.get(ek);
    if (!m) cells.set(ek, m = new Map());
    let c = m.get(v.day);
    if (!c) m.set(v.day, c = { n: 0, cats: {}, list: [] });
    c.n++;
    if (v.category) c.cats[v.category] = (c.cats[v.category] || 0) + 1;
    c.list.push(v);
  }
  return cells;
}
/** 违规单单元格：按分类显示「超时*N」等（红字），点击看逐条违规单。 */
function violCellHtml(c) {
  if (!c) return "";
  let html = "";
  for (const [k, name] of VIOL_CATS) if (c.cats[k]) html += `<span class="qf">${esc(name)}*${c.cats[k]}</span>`;
  for (const k of Object.keys(c.cats)) {
    if (!VIOL_CATS.some(([x]) => x === k)) html += `<span class="qf">${esc(k)}*${c.cats[k]}</span>`;
  }
  return html;
}
/** 某行某天（或整段）的违规单明细。 */
function violPop(month, key, day) {
  const list = state.violList
    .filter((v) => entityKeyOf(v) === key && (!day || v.day === day))
    .sort((a, b) => String(b.time).localeCompare(String(a.time)));
  if (!list.length) { openPop(`${day} 违规单明细`, '<div class="ql-pop-empty">该日无违规单记录</div>'); return; }
  const row = lastRows.find((r) => r.key === key);
  const name = row ? row.name : dimNameCn();
  const showRider = state.dim !== "rider";
  const showSite = state.dim === "agency" || state.dim === "area";
  let html = '<table><thead><tr><th class="nw">日期</th><th class="lft nw">违规单号</th><th class="lft">运单号</th>';
  if (showRider) html += '<th class="nw">骑手</th>';
  if (showSite) html += "<th>站点</th>";
  html += '<th class="nw">违规分类</th><th class="nw">申诉状态</th><th class="lft">违规原因</th></tr></thead><tbody>';
  for (const v of list) {
    html += `<tr><td class="nw">${esc(v.day || "—")}</td>` +
      `<td class="lft nw">` +
      (v.vid
        ? `<button type="button" class="ql-order-link" data-appeal-vid="${esc(v.vid)}" data-appeal-tid="${esc(v.tid)}" title="查看申诉详情">${esc(v.vid)}</button>`
        : "—") + `</td>` +
      `<td class="lft">` +
      `<button type="button" class="ql-order-link" data-order-tid="${esc(v.tid)}" ` +
      `data-order-team="${esc(v.teamId || "")}" title="点击查看运单详情">${esc(v.tid || "—")}</button></td>`;
    if (showRider) html += `<td class="nw">${esc(v.rname || v.rid || "—")}</td>`;
    if (showSite) html += `<td>${esc(v.siteName || areaOf(v.teamId, v.siteName))}</td>`;
    html += `<td class="nw">${esc(violCatName(v.category))}</td><td class="nw">${esc(violAppealName(v.appeal))}</td>` +
      `<td class="lft ql-reason">${esc(v.reason || "—")}</td></tr>`;
  }
  html += "</tbody></table>";
  const cats = {};
  for (const v of list) cats[v.category || "其它"] = (cats[v.category || "其它"] || 0) + 1;
  const catTxt = Object.entries(cats).map(([k, n]) => `${violCatName(k)} ${n}`).join(" / ");
  openPop(`${name} · ${day || "整月"} 违规单明细 · ${list.length} 单`, html +
    `<div class="ql-pop-note">分类：${esc(catTxt)}。违规单号 / 申诉状态 / 原因取「违规处罚 · 申诉明细」；` +
    `点<b>违规单号</b>看申诉详情（申诉进度 / 原因 / 说明 / 图片），点运单号看运单详情；整月明细可在工具条「导出 CSV」导出。</div>`);
}
/** 生成违规单明细 CSV 文本（纯函数，便于离线核对）。 */
function buildViolCsv() {
  const rows = state.violList
    .filter((v) => v.day && v.day >= state.start && v.day <= state.end)
    .sort((a, b) => String(a.day).localeCompare(String(b.day)) || String(a.time).localeCompare(String(b.time)));
  const head = ["日期", "违规时间", "违规单号", "运单号", "骑手ID", "骑手姓名", "站点ID", "站点名称", "违规分类", "申诉状态", "违规原因"];
  const esc2 = (v) => {
    const t = String(v == null ? "" : v);
    return /[",\n\r]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
  };
  const lines = [head.join(",")];
  for (const v of rows) {
    lines.push([v.day, v.time, v.vid, v.tid, v.rid, v.rname, v.teamId, v.siteName,
      violCatName(v.category), violAppealName(v.appeal), v.reason].map(esc2).join(","));
  }
  return { text: lines.join("\r\n"), rows: rows.length };
}
/** v3.58.50：违规单 → 申诉详情（对齐平台「查看申诉详情」弹层）。 */
const FAILED_APPEAL_TYPE = { 1001: "超时送达", 1005: "违规送达" };
function appealDetailHtml(d) {
  if (!d || typeof d !== "object") return '<div class="ql-order-error">没有取到申诉详情</div>';
  const rows = [];
  const row = (k, v) => {
    const t = (v == null || v === "") ? "—" : String(v);
    rows.push(`<tr><th>${esc(k)}</th><td>${esc(t)}</td></tr>`);
  };
  row("申诉进度", d.appealStatusName || (d.appealStatus != null ? `状态${d.appealStatus}` : "—"));
  row("违规单号", d.violationOrderId);
  row("运单号", d.trackingId);
  row("违规类型", FAILED_APPEAL_TYPE[num(d.violationType)] || (d.violationType != null ? `类型${d.violationType}` : "—"));
  row("违规原因", d.violationReason);
  row("申诉原因", d.appealReasonName || d.appealReason);
  row("申诉说明", d.appealRemark);
  row("驳回原因", d.refuseReason);
  const imgs = (Array.isArray(d.fileHashList) ? d.fileHashList : [])
    .map((u) => String(u || "").replace(/^http:/i, "https:"))
    .filter(Boolean);
  rows.push(`<tr><th>申诉图片</th><td class="lft">${imgs.length
    ? imgs.map((u) => mediaThumb(u, "image")).join(" ")
    : "未上传"}</td></tr>`);
  return `<table class="ql-appeal-tbl">${rows.join("")}</table>` +
    '<div class="ql-pop-note">数据取「申诉管理 → 违规处罚 → 查看申诉详情」同一接口；图片点击可看大图。</div>';
}
async function openAppealDetail(vid, tid) {
  const mask = $("ql-appeal-mask"), body = $("ql-appeal-body"), title = $("ql-appeal-title");
  if (!mask || !body) return;
  if (title) title.textContent = `申诉详情 · ${vid || ""}`;
  body.innerHTML = '<div class="ql-order-loading">正在获取申诉详情…</div>';
  mask.hidden = false;
  try {
    const j = await request(API_APPEAL_DETAIL, "POST", { params: { request: {
      violationOrderId: num(vid) || vid, trackingId: String(tid || "")
    } } });
    const d = (j && j.result && j.result.data) || null;
    if (!d) throw new Error((j && j.result && (j.result.msg || j.result.message)) || "接口没有返回申诉详情");
    body.innerHTML = appealDetailHtml(d);
  } catch (e) {
    body.innerHTML = `<div class="ql-order-error">获取申诉详情失败：${esc(String((e && e.message) || e))}</div>`;
  }
}
function closeAppealDetail() { const m = $("ql-appeal-mask"); if (m) m.hidden = true; }

/** 导出当前日期范围内的违规单明细 CSV。 */
function exportViolCsv() {
  if (!state.violList.length) {
    showNotice(state.violLoading ? "违规单明细还在读取中，稍后再导出。" : "当前没有可导出的违规单，先点「违规单」视图加载明细。", "blue");
    return;
  }
  const built = buildViolCsv();
  if (!built.rows) { showNotice("当前日期范围内没有违规单。", "blue"); return; }
  const blob = new Blob(["\ufeff" + built.text], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `质量运营_违规单_${state.start}_${state.end}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 300000);
  showNotice(`已导出 ${built.rows} 条违规单明细（${state.start} ~ ${state.end}）。`, "blue");
}
/** 共享缓存路径下没有拉申诉明细：点「违规单」时按需补一次。 */
async function loadViolationsOnly() {
  if (state.violLoading) return;
  state.violLoading = true;
  state.violList = [];
  showNotice("正在读取违规单（申诉明细，按 2 天分段）…", "blue");
  setProgress(20, "违规单：申诉明细拉取中…");
  try {
    for (const m of rangeMonthList(state.start, state.end)) {
      await loadViolationTrackingIds(monthBounds(m));
    }
    state.violLoaded = true;
    showNotice("");   // 读完后收掉「正在读取违规单…」
  } catch (e) {
    showNotice("违规单明细读取失败：" + String((e && e.message) || e) + "，可点「立即刷新」重试。");
  } finally {
    state.violLoading = false;
    setProgress(null);
    renderAll();
  }
}

// ---------------------------------------------------------------- 渲染
/** 炸班次单元格：只显示炸掉的班次（红，一行一个，含全天按系统标记）；
 *  同一班次炸的人数 > 1 时显示「班次*n」（人数降序）；空白 = 全部达成或无排班；
 *  实时快照缺「是否达成」列时显示琥珀「统计中」。 */
function shiftCellHtml(c) {
  if (!c) return "";
  let html = "";
  const fails = [...c.fails.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "zh-CN"));
  for (const [per, n] of fails) html += `<span class="qf">${esc(per)}${n > 1 ? "*" + n : ""}</span>`;
  // 历史日期有炸班时只显示炸班（沿用旧表现）；T0 还要保留「进行中班次统计中」提示
  if (c.unk > 0 && (!html || c.t0)) html += '<span class="qu">统计中</span>';
  return html;
}
/** 坏单单元格：只显示非零类型（红「类型*N」一行一个；一个订单命中多个标签各计一次）。 */
function badCellHtml(c) {
  if (!c) return "";
  let html = "";
  for (const [k, name] of BAD_COLS) {
    if (c[k]) html += `<span class="qf">${esc(name)}*${c[k]}</span>`;
  }
  return html;
}
/** v3.52.0：标题里显示骑手维度的过滤统计，让「只显示问题骑手」可见可核对。 */
function titleHtml(days) {
  const viewName = state.view === "shift" ? "炸班次" : (state.view === "viol" ? "违规单" : "坏单");
  const dimName = { agency: "整商", area: "商圈片", site: "站点", rider: "骑手" }[state.dim];
  const rs = state.dim === "rider" ? state.riderStats : null;
  const span = `${state.start} ~ ${state.end}`;
  const t0in = todayYmd() >= state.start && todayYmd() <= state.end;
  return `${esc(viewName)}矩阵 · <b>${esc(dimName)}</b>` +
    ` <span class="ql-sub">${esc(span)}（${int(days.length)} 天）· ${esc(dimName)}维度` +
    ` · 出勤明细 ${state.recs.length} 行 · 坏单 ${state.orders.length} 单` +
    (state.view === "viol" ? ` · 违规单 ${state.violLoading ? "读取中…" : int(state.violList.length) + " 单"}` : "") +
    (state.view === "shift" ? ` · 全天标准 ${esc(allDayLabel())}` : "") +
    (t0in && state.t0Info && state.view === "shift"
      ? ` · <b class="ql-stat">T0 已结束 ${state.t0Info.ended} 班 / 进行中 ${state.t0Info.ongoing} 班 · 全天${state.t0Info.allDay ? "开" : "关"}</b>` : "") +
    (rs ? ` · <b class="ql-stat">骑手共 ${rs.total} 名 / 只显示 ${rs.shown} 名问题骑手 / 隐藏 ${rs.hidden} 名</b>` : "") +
    ` · ${state.fromShared ? "运力模块缓存" : "独立取数"}</span>`;
}
function renderAll() {
  const days = rangeDayList(state.start, state.end);
  // 提前算骑手行，让标题能显示过滤统计（renderMatrixTable 复用同一份，不重复聚合）
  const preRows = state.dim === "rider" ? entityRows() : null;
  $("ql-title").innerHTML = titleHtml(days);
  const wrap = $("matrix-wrap");
  if (!state.recs.length && !state.orders.length && !state.violList.length) {
    wrap.innerHTML = `<div class="ql-pop-empty">${esc(state.attErr || state.kpiErr || state.teamErr || "所选区间暂无数据")}</div>`;
    renderFoot();
    return;
  }
  renderMatrixTable(wrap, days, preRows);
  if (state.dim === "rider") $("ql-title").innerHTML = titleHtml(days);  // 二次过滤后刷新统计
  renderFoot();
}
/** 单元格的汇总数量：炸班次 = 炸掉的班次数；坏单 = 各类型标签数之和。 */
function cellCount(c, view) {
  if (!c) return 0;
  if (view === "shift") { let n = 0; for (const v of c.fails.values()) n += v; return n; }
  if (view === "viol") return c.n || 0;
  return BAD_COLS.reduce((n, [k]) => n + (c[k] || 0), 0);
}
/** 行主体随维度变化的日期矩阵：行 = 行实体（首列冻结），列 = 本月日期 + 本月合计；
 *  表尾再加一行「合计」（每个日期的全维度汇总）。 */
let lastRows = [];          // 供点击弹层按行键查行名
function renderMatrixTable(wrap, days, preRows) {
  const rows = preRows || entityRows();
  lastRows = rows;
  const isShift = state.view === "shift";
  const isViol = state.view === "viol";
  const mat = isShift ? shiftMatrix() : (isViol ? violMatrix() : badMatrix());
  const kindName = isShift ? "炸班" : (isViol ? "违规单" : "坏单");
  const emptyHtml = state.dim === "rider"
    ? `<div class="ql-pop-empty">所选区间没有${kindName}的骑手</div>`
    : '<div class="ql-pop-empty">所选区间暂无数据</div>';
  if (!rows.length) { wrap.innerHTML = emptyHtml; return; }
  if (!days.length) {
    wrap.innerHTML = '<div class="ql-pop-empty">请选择有效的日期范围</div>';
    return;
  }
  const headLabel = { agency: "整商", area: "商圈片", site: "站点", rider: "骑手姓名" }[state.dim];
  const sumName = isShift ? "炸班合计" : (isViol ? "违规单" : "坏单合计");
  let html = `<table class="ql-tbl"><thead><tr><th class="lft ql-rider">${esc(headLabel)}</th>`;
  for (const ymd of days) {
    const mm = Number(ymd.slice(5, 7)), dd = Number(ymd.slice(8, 10));
    html += `<th title="${esc(ymd)}">${mm}月${dd}日</th>`;
  }
  html += `<th class="ql-sum-col" title="该行区间汇总数量">${esc(sumName)}</th></tr></thead><tbody>`;
  const dayTotals = new Array(days.length).fill(0);
  let grand = 0, renderedRows = 0;
  for (const rd of rows) {
    const m = mat.get(rd.key);
    let cells = "", rowSum = 0;
    const perDay = new Array(days.length).fill(0);
    days.forEach((ymd, di) => {
      const c = m && m.get(ymd);
      const body = isShift ? shiftCellHtml(c) : (isViol ? violCellHtml(c) : badCellHtml(c));
      const n = cellCount(c, state.view);
      rowSum += n; perDay[di] = n;
      const has = isShift ? (c && (c.fails.size || c.unk)) : (isViol ? (c && c.n) : (c && c.list.length));
      const kind = isShift ? "班次" : (isViol ? "违规单" : "坏单");
      cells += `<td class="ql-cell${has ? " clickable" : ""}"${has ? ` data-key="${esc(rd.key)}" data-day="${ymd}" title="点击看 ${esc(rd.name)} ${ymd} 的${kind}明细"` : ""}>${body}</td>`;
    });
    // v3.52.0 渲染层双保险：骑手维度区间合计为 0 的行一律不渲染
    if (state.dim === "rider" && rowSum === 0) continue;
    renderedRows++;
    for (let di = 0; di < days.length; di++) dayTotals[di] += perDay[di];
    grand += rowSum;
    html += `<th class="lft ql-rider"><span class="qr-name">${esc(rd.name)}</span>` +
      `<span class="qr-sub">${esc(rd.sub || "")}</span></th>`;
    html += cells;
    html += `<td class="ql-cell ql-sum${rowSum ? " clickable" : ""}"${rowSum ? ` data-key="${esc(rd.key)}" data-day="" title="点击查看 ${esc(rd.name)} 区间明细"` : ""}>` +
      `<span class="qs">${rowSum || "—"}</span></td>`;
    html += "</tr>";
  }
  if (!renderedRows) { wrap.innerHTML = emptyHtml; return; }
  // 表尾合计行：每日期的全维度汇总 + 总计
  html += `<tr class="ql-total-row"><th class="lft ql-rider"><span class="qr-name">合计</span>` +
    `<span class="qr-sub">${esc(isShift ? "炸班次数" : (isViol ? "违规单数" : "坏单标签数"))}</span></th>`;
  for (let di = 0; di < days.length; di++) html += `<td class="ql-cell"><span class="qs">${dayTotals[di] || "—"}</span></td>`;
  html += `<td class="ql-cell ql-sum ql-grand"><span class="qs">${grand || "—"}</span></td></tr>`;
  html += "</tbody></table>";
  wrap.innerHTML = html;
  // 二次过滤后回写真实显示/隐藏数量，供标题展示
  if (state.dim === "rider" && state.riderStats) {
    state.riderStats.shown = renderedRows;
    state.riderStats.hidden = Math.max(0, state.riderStats.total - renderedRows);
  }
}
function renderFoot() {
  const isCur = state.month === curMonth();
  $("ql-foot").innerHTML =
    "行随维度切换：整商 = 全部数据汇总成一行；商圈片 / 站点 = 每个商圈片 / 站点一行（副标题为站点数 / 所属商圈片）；" +
    "骑手 = <b>只显示当前视图本月确实有问题的骑手</b>：炸班次视图 = 整月有炸班，坏单视图 = 整月有坏单，违规单视图 = 整月有违规单；" +
    "全达成 / 无坏单的骑手一律不显示（标题给出「共 N 名 / 只显示 M 名 / 隐藏 X 名」可直接核对），" +
    "名下站点 = 该骑手本月班次最多的站点；" +
    "<b>骑手行按整月汇总排序</b>：当前视图的「本月合计」从多到少，相同则按另一视图的合计从多到少（炸班次↔坏单），" +
    "副标题同时显示该骑手整月炸班次数 / 坏单标签数 / 违规单数。列 = 本月日期。<br>" +
    "炸班次 = 出勤统计「导出明细数据」的骑手 × 时段明细（本月按 7 天分段）+ 当天 T0 实时考勤快照；" +
    "<b>历史日期（T+1 结算）</b>采信系统「是否达成」标记、全天走可编辑标准；" +
    "<b>今天 T0 参考「出勤达成」的方法</b>：只统计<b>已结束</b>的班次（与 ASSESS.PERIOD_DEFS 同一套时段结束时间），" +
    "用「有效在线时长 ≥ 时段标准 且 完单量 ≥ 时段标准」双门槛判定、不采信系统标记；" +
    "未结束 / 整班次数据还没跑出来的显示琥珀「统计中」、<b>不算炸班</b>；" +
    "T0「全天」默认不参与判定（一天没过完，18单/6小时判不准），工具条「T0 全天」开关可临时打开仅供参考，" +
    "标题给出「T0 已结束 N 班 / 进行中 M 班」。只统计「是否排班 = 排班」的班次；" +
    "红字 = 当天炸掉的班次（同一班次炸多人显示「班次*n」，人数降序）。" +
    `<b>「全天」单独定义、不采信系统「是否达成」标记</b>：完单量 ≥ ${state.allDay.orders} 单 <b>且</b> 有效在线时长 ≥ ${state.allDay.hours} 小时才算达标，否则计为炸班 —— 工具条「全天标准 <b>${esc(allDayLabel())}</b>」可编辑、本机记忆，改完立即重算；其余班次仍按系统标记。` +
    "空白 = 全部达成或无排班；历史明细缺达成标记、T0 未结束 / 数据未出时显示琥珀「统计中」（不算炸班）；" +
    "点击单元格看该行当天的排班班次明细（骑手 / 班次 / 完单量 / 有效在线）。<br>" +
    "坏单 = <b>本月违规处罚（跳过「超时」类）→ 运单号批量回查考核运单明细</b>，读 6 个「是否XX单」列（物流责 / 投诉 / 差评 / 提前点 / 索赔 / 高笔单未完成单）；" +
    "高笔单只有同时命中物流责取消单才算坏单；同时命中时两个标签都保留：物流责 + 高笔单未完成单；" +
    "<b>坏单标签与数量一律以考核运单明细的 6 个「是否XX单」列为准</b> —— 申诉明细的违规分类本身不算标签，" +
    "回查命中但 6 列全「否」的单不计入坏单（避免虚高）；一个订单命中多个标签时每个标签单独计算。与运力模块同口径；" +
    "点开明细的「违规原因」取申诉明细的 <code>violationReason</code>；<b>索赔按「是否索赔单」列原值统计</b>（同一单既索赔又提前点时两个标签各计一次，与该列口径一致）。" +
    (state.violTotal ? `（本月违规处罚 ${int(state.violTotal)} 单：跳过超时 ${int(state.violOvertime || 0)} 单、申诉成功 ${int(state.violAppealPass || 0)} 单只计数不剔除，回查 ${int((state.violMap || new Map()).size)} 单 → 坏单 ${int(state.orders.length)} 单）` : "") +
    (state.violClaimCount ? `（其中索赔：申诉明细 ${int(state.violClaimCount)} 单 → 考核运单确认 ${int(state.claimConfirmed || 0)} 单，未确认不显示）` : "") +
    "红字「类型*N」 = 当天各类型坏单数，点击单元格看运单明细。" +
    "<b>违规单视图</b>：取「违规处罚 · 申诉明细」的逐条违规（含超时、含申诉成功的单，明细里标申诉状态），按违规时间归日，" +
    "单元格显示「违规分类*N」，点击看违规单号 / 运单号 / 申诉状态 / 原因；工具条「导出 CSV」导出当前日期范围的全部违规单。" +
    "右侧「本月合计」= 该行整月汇总数量（点击看整月明细），表尾「合计」= 每个日期的全维度汇总；坏单视图在合计行下方另列「坏单标签汇总」（各标签总数 + 去重单数）；" +
    "数据优先复用运力模块已取到的整月明细（同源缓存，零重复请求），点「立即刷新」强制重拉；" +
    "缓存只含 T+1 历史明细；T0 实时快照只存内存、绝不写入缓存。" +
    (isCur ? "今天（T0）按出勤达成口径显示已结束班次的炸班，次日 T+1 结算后由历史明细覆盖。" : "");
}

// ---------------------------------------------------------------- 详情弹层
let lastPopTitle = "", lastPopHtml = "";
function openPop(title, tableHtml) {
  lastPopTitle = title; lastPopHtml = tableHtml;
  $("ql-pop-title").textContent = title;
  $("ql-pop-body").innerHTML = tableHtml;
  const mask = $("ql-pop-mask");
  mask.hidden = false;
  // v3.46.0：面板 iframe 里浮层可能被宿主裁剪 —— 尺寸为 0 时自动在独立标签打开明细
  try {
    const r = $("ql-pop").getBoundingClientRect();
    if (window.top !== window.self && (!r.width || !r.height)) {
      mask.hidden = true; popInNewTab(); return;   // 仅面板 iframe 内自动兜底
    }
  } catch (e) { /* 测试环境无布局 */ }
}
function closePop() { $("ql-pop-mask").hidden = true; }
/** 弹层兜底：把明细表写到独立标签页（iframe 内弹窗失败时也能看）。 */
function popInNewTab() {
  if (typeof window.open !== "function") return;      // 离线测试桩无窗口 API
  const w = window.open("", "_blank");
  if (!w) {
    showNotice("浏览器拦截了新标签，请允许弹窗，或点面板右上角「↗ 新标签打开」后再点单元格。");
    return;
  }
  const css = "body{font:13px/1.5 -apple-system,BlinkMacSystemFont,'PingFang SC',sans-serif;padding:22px;color:#1F2937}" +
    "h2{font-size:16px;margin:0 0 14px}table{border-collapse:collapse;width:100%;font-size:12px}" +
    "th,td{border:1px solid #EEF0F3;padding:5px 8px;text-align:center}th{background:#FAFBFD;font-weight:600}" +
    "td.lft,th.lft{text-align:left}.mk{display:inline-block;padding:0 8px;border-radius:8px;font-size:12px;font-weight:600}" +
    ".mk.yes{background:#E7F6EC;color:#15803D}.mk.no{background:#FDECEC;color:#C22F2F}.mk.tp{background:#EEF2FF;color:#4338CA}" +
    ".ql-pop-note{margin-top:8px;font-size:12px;color:#6B7280}";
  w.document.write(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">` +
    `<title>${esc(lastPopTitle)}</title><style>${css}</style></head><body>` +
    `<h2>${esc(lastPopTitle)}</h2><div class="ql-pop-body">${lastPopHtml}</div></body></html>`);
  w.document.close();
}
/** 某行某天的班次明细：该实体当天全部排班班次 + 达成标记 + 完单 + 有效在线。 */
function shiftPop(month, key, day) {
  const list = state.recs.filter((r) => entityKeyOf(r) === key && (!day || r.day === day));
  if (!list.length) { openPop(`${day} 班次明细`, '<div class="ql-pop-empty">该日无排班记录</div>'); return; }
  const row = lastRows.find((r) => r.key === key);
  const name = row ? row.name : dimNameCn();
  const showRider = state.dim !== "rider";
  const showSite = state.dim === "agency" || state.dim === "area";
  let html = "<table><thead><tr>";
  if (showRider) html += "<th>骑手</th>";
  if (showSite) html += "<th>站点</th>";
  html += '<th>班次</th><th>是否达成</th><th>完单</th><th class="lft">有效在线</th></tr></thead><tbody>';
  // v3.52.0：问题优先 —— 未达成排最前，其次统计中，最后达成；同类再按班次 / 姓名
  const okRank = (r) => { const v = recOk(r); return v === 0 ? 0 : (v === -1 ? 1 : 2); };
  const ordered = list.slice().sort((a, b) =>
    okRank(a) - okRank(b) || a.per.localeCompare(b.per, "zh-CN") ||
    (a.name || "").localeCompare(b.name || "", "zh-CN"));
  for (const r of ordered) {
    const ok = recOk(r);
    const mk = ok === 1 ? '<span class="mk yes">达成</span>'
      : ok === 0 ? '<span class="mk no">未达成</span>' : '<span class="mk tp">统计中</span>';
    const perCell = r.per === "全天"
      ? `<span title="按自定义全天标准判定">全天<sup class="ql-sup">自定义</sup></span>` : esc(r.per);
    html += "<tr>";
    if (showRider) html += `<td>${esc(r.name || r.rid)}</td>`;
    if (showSite) html += `<td>${esc(r.siteName || areaOf(r.teamId, r.siteName))}</td>`;
    html += `<td>${perCell}</td><td>${mk}</td><td>${int(r.orders)}</td><td class="lft">${esc(r.online || "—")}</td></tr>`;
  }
  html += "</tbody></table>";
  if (list.some((r) => r.per === "全天")) {
    html += `<div class="ql-pop-note">「全天」班次不采信系统「是否达成」标记，按自定义标准判定：` +
      `完单量 ≥ ${state.allDay.orders} 单 <b>且</b> 有效在线时长 ≥ ${state.allDay.hours} 小时为达标，否则计为炸班` +
      `（工具条「全天标准」可修改，当前 ${esc(allDayLabel())}）。</div>`;
  }
  if (list.some((r) => r.t0)) {
    html += `<div class="ql-pop-note">今天（T0）参考「出勤达成」口径：只判已结束班次，` +
      `按「有效在线时长 + 完单量」双门槛达标判定；未结束 / 数据未出显示「统计中」不算炸班；` +
      `全天默认不判（当前${state.t0AllDay ? "已临时打开，仅供参考" : "关闭"}）。</div>`;
  }
  const bad = list.filter((r) => recOk(r) === 0).length;
  openPop(`${name} · ${day || "整月"} 班次明细 · 排班 ${list.length} 班${bad ? ` · 炸 ${bad} 班` : " · 全部达成"}`, html);
}
/** 某行某天的坏单明细：运单ID + 类型标签（多标签全列）。 */
function badPop(month, key, day) {
  const list = state.orders.filter((o) => entityKeyOf(o) === key && (!day || o.day === day) && hasKpiTag(o));
  if (!list.length) { openPop(`${day} 坏单明细`, '<div class="ql-pop-empty">该日无坏单记录</div>'); return; }
  const row = lastRows.find((r) => r.key === key);
  const name = row ? row.name : dimNameCn();
  const showRider = state.dim !== "rider";
  let html = "<table><thead><tr><th>日期</th><th class=\"lft\">运单ID</th>";
  if (showRider) html += "<th>骑手</th><th>站点</th>";
  html += '<th class="lft">类型</th><th class="lft">违规原因</th></tr></thead><tbody>';
  for (const o of list) {
    const chips = BAD_COLS.filter(([k]) => o[k]).map(([, n]) => `<span class="mk tp">${esc(n)}</span>`).join(" ");
    html += `<tr><td>${esc(o.day)}${o.crossMonth
      ? `<sup class="ql-sup" title="上月完单、本月才判定，按违规日期计入本月（完单日 ${esc(o.orderDay || "—")}）">跨月</sup>`
      : ""}</td><td class="lft">` +
      `<button type="button" class="ql-order-link" data-order-tid="${esc(o.tid)}" ` +
      `data-order-team="${esc(o.teamId || "")}" title="点击查看运单详情">${esc(o.tid)}</button></td>`;
    if (showRider) html += `<td>${esc(o.rname || o.rid || "—")}</td><td>${esc(o.siteName || areaOf(o.teamId, o.siteName))}</td>`;
    html += `<td class="lft">${chips || "—"}</td>`;
    html += `<td class="lft ql-reason">${esc(o.reason || "—")}</td></tr>`;
  }
  html += "</tbody></table>";
  const tags = list.reduce((n, o) => n + BAD_COLS.filter(([k]) => o[k]).length, 0);
  const cross = list.filter((o) => o.crossMonth).length;
  openPop(`${name} · ${day || "整月"} 坏单明细 · ${list.length} 单 / ${tags} 个标签`, html +
    (cross ? `<div class="ql-pop-note">其中 <b>${cross}</b> 单为「跨月坏单」：运单在上个月完成、本月才判定违规，按违规日期计入本月</div>` : "") +
    '<div class="ql-pop-note">注：一个订单命中多个标签时，每个标签各单独计算一次（同时索赔与提前点的单两边都会计入）；违规原因取申诉明细；<b>点击运单号可在插件内查看运单详情</b>（订单 / 骑手 / 时间轴 / 照片）。</div>');
}
function badName(k) { const f = BAD_COLS.find(([key]) => key === k); return f ? f[1] : k; }

// ---------------------------------------------------------------- v3.57.20 运单详情
const ORDER_STATE_TEXT = { 10: "待指派", 20: "待到店", 80: "待取货", 30: "待送达", 40: "已完成", 90: "已取消" };
/** 运单接口的时间是毫秒时间戳；秒级 / 字符串也兼容。 */
function orderTime(v) {
  if (v == null || v === "" || v === "0" || v === 0) return "—";
  let n = Number(v);
  if (!Number.isFinite(n)) {
    const d = new Date(v);
    n = d.getTime();
    if (!Number.isFinite(n)) return String(v);
  }
  if (n < 1e12) n *= 1000;
  const d = new Date(n);
  if (isNaN(d.getTime())) return String(v);
  const p = (x) => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} `
    + `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
function orderStateHtml(s) {
  const n = num(s);
  const text = ORDER_STATE_TEXT[n] || (s == null || s === "" ? "—" : String(s));
  const cls = n === 40 ? " ok" : (n === 90 ? " cancel" : "");
  return `<span class="ql-order-status${cls}">${esc(text)}</span>`;
}
function orderRow(k, v, wide) {
  return `<div class="${wide ? "wide" : ""}"><span class="k">${esc(k)}：</span>${v == null || v === "" ? "—" : v}</div>`;
}
function orderPayText(v) {
  const n = num(v);
  if (n === 1) return "在线支付";
  if (n === 2) return "在线结算";
  if (n === 3) return "货到付款";
  return v == null || v === "" ? "—" : String(v);
}
function orderDur(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return "";
  const m = Math.floor(ms / 60000), sec = Math.floor(ms % 60000 / 1000);
  if (m <= 0) return `${sec}秒`;
  if (m < 60) return `${m}分${sec ? sec + "秒" : ""}`;
  return `${Math.floor(m / 60)}小时${m % 60 ? (m % 60) + "分" : ""}`;
}
/** 从任意结构里捞 URL：报备接口的图片 / 视频 / 录音字段结构不完全固定。 */
function mediaUrls(v) {
  const out = [];
  const walk = (x) => {
    if (!x) return;
    if (typeof x === "string") {
      if (/^https?:\/\//i.test(x.trim())) out.push(x.trim());
      return;
    }
    if (Array.isArray(x)) { x.forEach(walk); return; }
    if (typeof x === "object") for (const val of Object.values(x)) walk(val);
  };
  walk(v);
  return [...new Set(out)];
}
function mediaKind(url, hint) {
  if (hint) return hint;
  const s = String(url).toLowerCase().split("?")[0];
  if (/\.(mp4|mov|m3u8|avi|webm|flv)$/.test(s)) return "video";
  if (/\.(mp3|m4a|wav|aac|amr|ogg)$/.test(s)) return "audio";
  if (/\.(jpg|jpeg|png|gif|webp|bmp)$/.test(s)) return "image";
  return "image";
}
function mediaThumb(url, kind, label) {
  const k = mediaKind(url, kind);
  const u = esc(url);
  if (k === "video") {
    return `<button type="button" class="ql-media-thumb video" data-media-url="${u}" data-media-kind="video" title="点击播放视频">` +
      `<span class="ico">▶</span><em>${esc(label || "视频")}</em></button>`;
  }
  if (k === "audio") {
    return `<button type="button" class="ql-media-thumb audio" data-media-url="${u}" data-media-kind="audio" title="点击播放录音">` +
      `<span class="ico">🎧</span><em>${esc(label || "录音")}</em></button>`;
  }
  return `<button type="button" class="ql-media-thumb" data-media-url="${u}" data-media-kind="image" title="点击查看大图">` +
    `<img src="${u}" loading="lazy" alt="" onerror="this.parentNode.style.display='none'"></button>`;
}
function abnormalCardHtml(x) {
  if (!x || typeof x !== "object") return "";
  const proof = x.proofsShow || {};
  const texts = Array.isArray(proof.textProofsList) ? proof.textProofsList : [];
  const pics = mediaUrls(proof.picProofsList);
  const videos = mediaUrls(proof.videoProofsList);
  const records = mediaUrls(proof.recordingDTOList);
  const process = (x.process && Array.isArray(x.process.timelines)) ? x.process.timelines : [];
  const rights = x.rights || {};
  const judge = x.judgmentResponsibility || {};
  const status = str(x.statusDesc || x.statusName || "");
  const bad = /不通过|驳回|成立|失败/.test(str(x.judgmentResponsibility && x.judgmentResponsibility.judgmentResponsibility) + status);
  const textHtml = texts.length ? `<div class="ql-abn-sub">` + texts.map((t) =>
    `<div><b>${esc(t.title || "证明")}</b>：${esc(t.content || "—")}</div>`).join("") + "</div>" : "";
  const media = pics.length || videos.length || records.length
    ? `<div class="ql-abn-proofs">` +
      pics.map((u) => mediaThumb(u, "image", "图片")).join("") +
      videos.map((u) => mediaThumb(u, "video", "视频")).join("") +
      records.map((u) => mediaThumb(u, "audio", "录音")).join("") + "</div>"
    : "";
  const procHtml = process.length ? `<ul class="ql-abn-process">` + process.slice().sort((a, b) =>
    num(a.sequence) - num(b.sequence)).map((p) =>
    `<li><time>${esc(orderTime(p.occurAt))}</time>` +
    `<b>${esc(p.title || "—")}</b>` +
    (p.operator ? ` <span>${esc(p.operator)}</span>` : "") +
    (p.content ? `：${esc(p.content)}` : "") + "</li>").join("") + "</ul>" : "";
  const rightBits = [
    rights.free ? `免罚：${rights.free}` : "",
    rights.reduce ? `减罚：${rights.reduce}` : "",
    rights.compensation ? `补偿：${rights.compensation}` : "",
    rights.duty ? `责任：${rights.duty}` : "",
    rights.right ? `权益：${rights.right}` : ""
  ].filter(Boolean);
  const judgeBits = [
    judge.falseReportJudgment ? `虚假报备：${judge.falseReportJudgment}` : "",
    judge.judgmentResponsibility ? `判责：${judge.judgmentResponsibility}` : "",
    judge.punishResult && judge.punishResult !== "-" ? `处罚：${judge.punishResult}` : ""
  ].filter(Boolean);
  const rightsHtml = rightBits.length || judgeBits.length
    ? `<div class="ql-abn-rights">${[...rightBits, ...judgeBits].map(esc).join("　·　")}</div>` : "";
  return `<div class="ql-abn-card">` +
    `<div class="ql-abn-head"><b>${esc(x.eventSubName || x.eventName || "异常报备")}</b>` +
    (status ? `<span class="ql-abn-badge${bad ? " bad" : ""}">${esc(status)}</span>` : "") +
    `<span>${esc(orderTime(x.createdAt || x.createTime))}</span>` +
    `<span>${esc(x.reportSource || "—")}${x.reporterName || x.knightName ? " · " + esc(x.reporterName || x.knightName) : ""}</span>` +
    (x.carrierName ? `<span>${esc(x.carrierName)}</span>` : "") + "</div>" +
    textHtml + media + procHtml + rightsHtml + "</div>";
}
function renderAbnormal(detailList, fallbackList) {
  const list = Array.isArray(detailList) ? detailList : (detailList && Array.isArray(detailList.list) ? detailList.list : []);
  if (list.length) return list.map(abnormalCardHtml).join("");
  const fb = Array.isArray(fallbackList) ? fallbackList : [];
  if (!fb.length) return '<div class="ql-order-tip">无异常报备</div>';
  const adjMap = { MERCHANT_DELAYED: "商户出餐慢", MERCHANT_NO_MEAL: "商户无餐", TRAFFIC_JAM: "交通拥堵",
    WEATHER: "天气原因", ELEVATOR: "电梯故障", CONTACT_CUSTOMER: "联系不上顾客",
    CONTACT_MERCHANT: "联系不上商户", LOSE_CONTACT_WITH_CUSTOMER: "联系不上顾客", OTHER: "其他" };
  return `<ul class="ql-order-timeline">` + fb.map((e) => {
    const nm = e.feedbackDesc || e.eventSubName || e.eventName || e.reason || "异常报备";
    const adj = adjMap[e.adjustType] || e.adjustType || "";
    const st = e.statusDesc || e.statusName || e.statusText || "";
    return `<li><time>${esc(orderTime(e.createdAt || e.createTime || e.reportTime))}</time>` +
      `<span class="bad">${esc(nm)}</span>` +
      (adj && adj !== nm ? ` <span style="color:#6B7280">（${esc(adj)}）</span>` : "") +
      (st ? ` <span style="color:#B45309">${esc(st)}</span>` : "") + "</li>";
  }).join("") + "</ul>";
}
function openMedia(url, kind, caption) {
  const mask = $("ql-media-mask"), body = $("ql-media-body"), cap = $("ql-media-cap");
  if (!mask || !body) return;
  const k = mediaKind(url, kind);
  const u = esc(String(url));
  if (k === "video") body.innerHTML = `<video src="${u}" controls autoplay playsinline preload="metadata"></video>`;
  else if (k === "audio") body.innerHTML = `<audio src="${u}" controls autoplay preload="metadata"></audio>`;
  else if (k === "image") body.innerHTML = `<img src="${u}" alt="">`;
  else body.innerHTML = `<iframe src="${u}" title="附件"></iframe>`;
  if (cap) cap.textContent = caption || (k === "video" ? "视频" : k === "audio" ? "录音" : "图片");
  mask.hidden = false;
}
function closeMedia() { const mask = $("ql-media-mask"); if (mask) mask.hidden = true; }
function orderDetailHtml(d, tid, abnormalData) {
  if (!d || typeof d !== "object") return '<div class="ql-order-error">没有取到运单详情</div>';
  const ev = (Array.isArray(d.eventList) ? d.eventList : (Array.isArray(d.displayEventList) ? d.displayEventList : []))
    .slice().sort((a, b) => num(a.eventTime) - num(b.eventTime));
  const findEv = (...names) => ev.find((e) => names.some((n) => String(e.eventName || "").includes(n)));
  const assignEv = findEv("分配", "接单");
  const arriveEv = findEv("到店");
  const fetchEv = findEv("取餐", "取货");
  const deliverEv = findEv("送达", "配送完成", "配送成功");
  const badEv = findEv("配送失败", "异常", "取消", "超时");
  const stateN = num(d.state);
  const isBad = stateN === 90 || !!badEv;
  const stateText = (stateN === 90 && badEv && /失败/.test(String(badEv.eventName || "")))
    ? "配送失败" : (ORDER_STATE_TEXT[stateN] || (d.state == null ? "—" : String(d.state)));
  const tags = (Array.isArray(d.orderTagList) ? d.orderTagList : [])
    .map((t) => str(t && (t.displayName || t.tagName))).filter(Boolean);
  const tagHtml = tags.length ? `<span class="ql-otags">` + tags.map((t) =>
    `<span class="ql-otag${/异常|报备|失败|申诉/.test(t) ? " warn" : ""}">${esc(t)}</span>`).join("") + "</span>" : "";
  const expect = num(d.customerExpectDeliveryAt);
  const deliverAt = num(d.driverExamDeliveryAt) || num(deliverEv && deliverEv.eventTime) || num(badEv && badEv.eventTime);
  const assignAt = num(assignEv && assignEv.eventTime);
  const lateMin = expect && deliverAt ? Math.round((deliverAt - expect) / 60000) : null;
  const rideMin = assignAt && deliverAt ? Math.round((deliverAt - assignAt) / 60000) : null;
  const lateText = lateMin == null ? "—" : (lateMin >= 0 ? `超 ${lateMin} 分钟` : `提前 ${Math.abs(lateMin)} 分钟`);
  const rideText = rideMin == null ? "—" : `${rideMin} 分钟`;
  const steps = [{ label: "骑手接单", event: assignEv }, { label: "到店", event: arriveEv }];
  if (badEv) steps.push({ label: "异常", event: badEv, bad: true });
  steps.push({ label: "取餐", event: fetchEv }, { label: "送达", event: deliverEv });
  let prevAt = null;
  const stepHtml = steps.map((st) => {
    const at = st.event ? num(st.event.eventTime) : 0;
    const du = at && prevAt ? orderDur(at - prevAt) : "";
    if (at) prevAt = at;
    const cls = st.bad ? " bad" : (at ? " done" : "");
    const mark = st.bad ? "!" : (at ? "✓" : "");
    return `<div class="ql-ostep${cls}"><div class="dot">${mark}</div>` +
      `<div class="nm">${esc(st.label)}</div>` +
      `<div class="tm">${at ? esc(orderTime(at)) : "—"}</div>` +
      `<div class="du">${esc(du)}</div></div>`;
  }).join("");
  const items = Array.isArray(d.itemList) ? d.itemList : [];
  const itemHtml = items.length ? `<table class="ql-order-items"><thead><tr><th>商品</th><th class="n">数量</th><th class="n">重量</th><th class="n">单价</th></tr></thead><tbody>` +
    items.map((it) => `<tr><td>${esc(it.name || "—")}</td><td class="n">×${int(it.quantity || 1)}</td>` +
      `<td class="n">${esc(it.weight == null ? "" : String(it.weight) + "g")}</td>` +
      `<td class="n">¥${num(it.price).toFixed(2)}</td></tr>`).join("") + "</tbody></table>" :
    '<div class="ql-order-tip">暂无商品明细</div>';
  const abnormal = renderAbnormal(abnormalData, d.reportAbnormalEventList);
  const photoGroups = [];
  const op = d.orderPhotos || {};
  const photoMap = [
    ["到店照片", op.arrivalNormalList], ["到店异常", op.arrivalIllegalList],
    ["取货照片", op.fetchNormalList], ["取货异常", op.fetchIllegalList],
    ["送达照片", op.completePhotos], ["送达异常", op.completeIllegalList],
    ["其他照片", op.txdPhotos]
  ];
  for (const [label, urls] of photoMap) {
    if (Array.isArray(urls) && urls.length) photoGroups.push([label, [...new Set(urls.filter(Boolean))]]);
  }
  if (!photoGroups.length && Array.isArray(d.photoList)) {
    const urls = [...new Set(d.photoList.filter(Boolean))];
    if (urls.length) photoGroups.push(["", urls]);
  }
  const photos = photoGroups.length ? photoGroups.map(([label, urls]) =>
    (label ? `<div class="ql-order-tip">${esc(label)}</div>` : "") +
    `<div class="ql-order-photos">` + urls.slice(0, 12).map((u) => {
      const url = String(u);
      return mediaThumb(url, "image", "照片");
    }).join("") + "</div>").join("") : '<div class="ql-order-tip">暂无照片</div>';
  const eventsFull = ev.length ? `<details class="ql-order-events"><summary>完整事件 ${ev.length} 条</summary>` +
    `<ul class="ql-order-timeline">` + ev.map((e) => {
      const nm = str(e.eventName || e.name);
      return `<li><time>${esc(orderTime(e.eventTime))}</time>` +
        `<span class="${/失败|取消|异常|超时|申诉/.test(nm) ? "bad" : ""}">${esc(nm || "—")}</span>` +
        (e.eventDetail ? ` <span style="color:#94A3B8">${esc(e.eventDetail)}</span>` : "") + "</li>";
    }).join("") + "</ul></details>" : "";
  return `
    <div class="ql-order-statusbar${isBad ? " bad" : ""}">
      <div class="top">
        <span class="ql-ostatus-big">${esc(stateText)}</span>
        ${tagHtml}
      </div>
      <div class="ql-ometa">
        <span>距平台期望 <b>${esc(lateText)}</b></span><span class="sep">|</span>
        <span>距骑手时间 <b>${esc(rideText)}</b></span><span class="sep">|</span>
        <span>配送骑手：${esc(d.carrierDriverName || "—")} ${esc(d.carrierDriverPhone || "")}</span><span class="sep">|</span>
        <span>运单号：${esc(tid || d.trackingId || "—")}</span>
        <button type="button" class="ql-copy" data-copy="${esc(tid || d.trackingId || "")}">复制</button>
      </div>
    </div>
    <div class="ql-order-steps">${stepHtml}</div>
    <div class="ql-order-cols">
      <div>
        <div class="ql-order-sec"><h4>取餐信息</h4><div class="ql-order-grid">
          ${orderRow("商家名称", esc(d.merchantName || "—"), true)}
          ${orderRow("取餐地址", esc(d.merchantAddress || "—"), true)}
          ${orderRow("联系电话", esc(d.merchantPhone || "—"))}
          ${orderRow("商家结算", esc(orderPayText(d.merchantPaymentType)))}
          ${orderRow("预计出餐", esc(orderTime(d.predictCookingTime || d.predictCookingAt)))}
          ${orderRow("配送距离", d.merchantConsumerDistance ? `${esc(d.merchantConsumerDistance)} km` : "—")}
        </div></div>
        <div class="ql-order-sec"><h4>送餐信息</h4><div class="ql-order-grid">
          ${orderRow("顾客姓名", esc(d.customerName || "—"), true)}
          ${orderRow("顾客地址", esc(d.customerAddress || "—"), true)}
          ${orderRow("联系电话", esc(d.customerPhone || "—"))}
          ${orderRow("用户支付", esc(orderPayText(d.customerPaymentType)))}
          ${orderRow("平台期望送达", esc(orderTime(d.customerExpectDeliveryAt)))}
          ${orderRow("骑手送达时间", esc(orderTime(d.driverExamDeliveryAt || (deliverEv && deliverEv.eventTime))))}
        </div></div>
        <div class="ql-order-sec"><h4>订单信息</h4><div class="ql-order-grid">
          ${orderRow("订单来源", esc(d.source || "—"))}
          ${orderRow("订单号", `${esc(d.platformTrackingId || "—")} <button type="button" class="ql-copy" data-copy="${esc(d.platformTrackingId || "")}">复制</button>`, true)}
          ${orderRow("下单时间", esc(orderTime(d.platformCreatedTime)))}
          ${orderRow("订单金额", `¥${num(d.totalAmount || d.payAmount).toFixed(2)}`)}
          ${orderRow("实付金额", `¥${num(d.payAmount).toFixed(2)}`)}
          ${orderRow("商品件数", `${int(d.shopCount)} 件`)}
          ${orderRow("订单备注", esc(d.customerRemark || "无"), true)}
        </div></div>
      </div>
      <div>
        <div class="ql-order-sec"><h4>商品信息</h4>${itemHtml}
          <div class="ql-order-total">合计 <b>${int(d.shopCount)} 件</b><span>实付 <b>¥${num(d.payAmount).toFixed(2)}</b></span></div>
        </div>
        <div class="ql-order-sec"><h4>异常报备</h4>${abnormal}</div>
        <div class="ql-order-sec"><h4>到取送照片</h4>${photos}</div>
      </div>
    </div>
    <div class="ql-order-sec"><h4>配送时效</h4>${eventsFull || '<div class="ql-order-tip">暂无事件</div>'}</div>`;
}
async function openOrderDetail(tid, teamId) {
  const id = str(tid);
  if (!id) return;
  const mask = $("ql-order-mask"), body = $("ql-order-body"), title = $("ql-order-title");
  if (!mask || !body) return;
  const team = str(teamId) || str((state.orders.find((o) => o.tid === id) || {}).teamId)
    || str((state.teams[0] || {}).id);
  if (title) title.textContent = `运单详情 · ${id}`;
  body.innerHTML = '<div class="ql-order-loading">正在获取运单详情…</div>';
  mask.hidden = false;
  if (!team) {
    body.innerHTML = '<div class="ql-order-error">缺少站点ID，无法查询运单详情。<br>可回到列表后点「立即刷新」再试。</div>';
    return;
  }
  try {
    const teamNum = Number(team) || team;
    const j = await request(API_ORDER_DETAIL, "POST", {
      metas: { teamid: teamNum },
      params: { teamId: teamNum, trackingId: id }
    });
    const d = (j && j.result && j.result.data) || null;
    if (!d) {
      const msg = (j && j.result && (j.result.msg || j.result.message)) || "接口没有返回运单详情";
      body.innerHTML = `<div class="ql-order-error">获取运单详情失败：${esc(msg)}</div>`;
      return;
    }
    // v3.57.22：报备单再拉一次报备详情（证明 / 图片 / 视频 / 录音 / 处理流程）
    let abnormalData = [];
    const hasReport = (Array.isArray(d.reportAbnormalEventList) && d.reportAbnormalEventList.length)
      || (Array.isArray(d.orderTagList) && d.orderTagList.some((t) => /异常报备/.test(str(t && (t.displayName || t.tagName)))));
    if (hasReport) {
      try {
        const aj = await request(API_ORDER_ABNORMAL, "POST", {
          metas: { teamid: teamNum },
          params: { request: { trackingId: id, teamIds: [teamNum] } }
        });
        abnormalData = (aj && aj.result && aj.result.data) || [];
      } catch (e) { abnormalData = []; }
    }
    body.innerHTML = orderDetailHtml(d, id, abnormalData);
  } catch (e) {
    body.innerHTML = `<div class="ql-order-error">获取运单详情失败：${esc((e && e.message) || e)}</div>`;
  }
}
function closeOrderDetail() {
  const mask = $("ql-order-mask");
  if (mask) mask.hidden = true;
}

// ---------------------------------------------------------------- 控件
function setDim(d) {
  state.dim = d;
  for (const b of document.querySelectorAll(".ql-dim")) b.classList.toggle("active", b.dataset.dim === d);
  renderAll();
}
function setView(v) {
  state.view = v;
  for (const b of document.querySelectorAll(".ql-view")) b.classList.toggle("active", b.dataset.view === v);
  const exp = $("btn-ql-export");
  if (exp) exp.hidden = v !== "viol";
  renderAll();
  // v3.58.49：复用运力缓存的快路径不会拉申诉明细，点「违规单」时按需补一次
  if (v === "viol" && !state.violLoaded && !state.violLoading && !state.loading) loadViolationsOnly();
}
/** v3.56.0：月份步进控件状态统一刷新（与运力模块同款交互：边界置灰 + 当前月高亮）。 */
function syncMonthUI() {
  const sEl = $("ql-start"), eEl = $("ql-end");
  const minStart = `${shiftMonth(curMonth(), -MONTHS_BACK)}-01`;
  const maxEnd = `${curMonth()}-${padDay(monthBounds(curMonth()).lastDay)}`;
  if (sEl) { sEl.value = state.start; sEl.min = minStart; sEl.max = state.end || maxEnd; }
  if (eEl) { eEl.value = state.end; eEl.min = state.start || minStart; eEl.max = maxEnd; }
}

function setRange(s, e) {
  const okYmd = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ""));
  if (!okYmd(s) || !okYmd(e)) return;
  if (s > e) { const t = s; s = e; e = t; }
  const minStart = `${shiftMonth(curMonth(), -MONTHS_BACK)}-01`;
  const maxEnd = `${curMonth()}-${padDay(monthBounds(curMonth()).lastDay)}`;
  if (s < minStart) s = minStart;
  if (e > maxEnd) e = maxEnd;
  if (s > e) s = e;
  state.start = s;
  state.end = e;
  state.month = e.slice(0, 7);
  try { localStorage.setItem(LS_RANGE, JSON.stringify({ start: s, end: e })); } catch (err) { /* 无痕忽略 */ }
  syncMonthUI();
  loadAll();
}

// ---------------------------------------------------------------- 全天标准设置（v3.48.0）
function openAllDayCfg() {
  $("cfg-orders").value = state.allDay.orders;
  $("cfg-hours").value = state.allDay.hours;
  $("ql-cfg-mask").hidden = false;
}
function closeAllDayCfg() { $("ql-cfg-mask").hidden = true; }
function saveAllDayCfg(reset) {
  let o, h;
  if (reset) { o = ALLDAY_DEFAULT.orders; h = ALLDAY_DEFAULT.hours; }
  else {
    o = Number($("cfg-orders").value); h = Number($("cfg-hours").value);
    if (!isFinite(o) || o < 0 || o > 200 || !isFinite(h) || h < 0 || h > 24) {
      showNotice("全天标准请输入有效范围：完单量 0~200 单、有效在线时长 0~24 小时。");
      return;
    }
  }
  state.allDay = { orders: Math.round(o), hours: Math.round(h * 10) / 10 };
  try { localStorage.setItem(ALLDAY_LS, JSON.stringify(state.allDay)); } catch (e) { /* 配额不足 */ }
  $("allday-cfg").textContent = allDayLabel();
  closeAllDayCfg();
  if (state.t0Raw && state.t0Raw.length) refreshT0();   // v3.53.0：T0 全天开关打开时同步重算
  renderAll();                 // 只重算矩阵，不重新取数
  showNotice(`全天标准已设为「完单 ≥ ${state.allDay.orders} 单 且 有效时长 ≥ ${state.allDay.hours} 小时」，矩阵已立即重算。`, "blue");
}

// ---------------------------------------------------------------- 启动
function boot() {
  try {
    const m = chrome.runtime.getManifest();
    if (m && m.version) $("tb-ver").textContent = "v" + m.version;
  } catch (e) { /* 测试环境 */ }
  purgeStaleShared();   // 启动先清旧版本遗留的整月缓存，给新缓存腾配额
  const defStart = `${curMonth()}-01`;
  const defEnd = `${curMonth()}-${padDay(monthBounds(curMonth()).lastDay)}`;
  let savedRange = null;
  try { savedRange = JSON.parse(localStorage.getItem(LS_RANGE) || "null"); } catch (e) { savedRange = null; }
  const okYmd = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ""));
  state.start = savedRange && okYmd(savedRange.start) ? savedRange.start : defStart;
  state.end = savedRange && okYmd(savedRange.end) ? savedRange.end : defEnd;
  if (!okYmd(state.start) || !okYmd(state.end) || state.start > state.end) {
    state.start = defStart;
    state.end = defEnd;
  }
  state.month = state.end.slice(0, 7);
  syncMonthUI();
  for (const id of ["ql-start", "ql-end"]) {
    const el = $(id);
    if (el) el.addEventListener("change", () => setRange($("ql-start").value, $("ql-end").value));
  }
  const full = $("btn-full-month");
  if (full) full.addEventListener("click", () => setRange(defStart, defEnd));
  const last7 = $("btn-last-7");
  if (last7) last7.addEventListener("click", () => setRange(ymdAdd(todayYmd(), -7), ymdAdd(todayYmd(), -1)));
  $("btn-refresh").addEventListener("click", () => loadAll(true));   // 强制重拉，跳过运力模块缓存
  const qlExp = $("btn-ql-export");
  if (qlExp) qlExp.addEventListener("click", exportViolCsv);
  $("allday-cfg").textContent = allDayLabel();
  $("btn-allday").addEventListener("click", openAllDayCfg);
  try { $("t0-allday-cfg").textContent = state.t0AllDay ? "开" : "关"; } catch (e) { /* 测试桩 */ }
  $("btn-t0-allday").addEventListener("click", () => {
    toggleT0AllDay();
    try { $("t0-allday-cfg").textContent = state.t0AllDay ? "开" : "关"; } catch (e) { /* 测试桩 */ }
  });
  $("ql-cfg-close").addEventListener("click", closeAllDayCfg);
  $("cfg-reset").addEventListener("click", () => saveAllDayCfg(true));
  $("cfg-save").addEventListener("click", () => saveAllDayCfg(false));
  $("ql-cfg-mask").addEventListener("click", (ev) => { if (ev.target === $("ql-cfg-mask")) closeAllDayCfg(); });
  $("ql-pop-newtab").addEventListener("click", popInNewTab);
  for (const b of document.querySelectorAll(".ql-dim")) b.addEventListener("click", () => setDim(b.dataset.dim));
  for (const b of document.querySelectorAll(".ql-view")) b.addEventListener("click", () => setView(b.dataset.view));
  $("matrix-wrap").addEventListener("click", (ev) => {
    const td = ev.target.closest("td.ql-cell.clickable");
    if (!td || !td.dataset.key || td.dataset.day === undefined) return;
    try {
      if (state.view === "shift") shiftPop(state.month, td.dataset.key, td.dataset.day);
      else if (state.view === "viol") violPop(state.month, td.dataset.key, td.dataset.day);
      else badPop(state.month, td.dataset.key, td.dataset.day);
    } catch (e) {
      showNotice("弹窗打开失败（" + (e.message || "未知原因") + "），已尝试在独立标签打开明细；也可点面板右上角「↗ 新标签打开」。");
      popInNewTab();
    }
  });
  $("ql-pop-close").addEventListener("click", closePop);
  $("ql-pop-mask").addEventListener("click", (ev) => { if (ev.target === $("ql-pop-mask")) closePop(); });
  // v3.57.20：坏单明细里点运单号 → 插件内弹运单详情
  const popBody = $("ql-pop-body");
  if (popBody) popBody.addEventListener("click", (ev) => {
    // v3.58.50：违规单号 → 申诉详情
    const av = ev.target.closest && ev.target.closest("[data-appeal-vid]");
    if (av) {
      ev.preventDefault();
      ev.stopPropagation();
      openAppealDetail(av.dataset.appealVid, av.dataset.appealTid);
      return;
    }
    const b = ev.target.closest && ev.target.closest("[data-order-tid]");
    if (!b) return;
    ev.preventDefault();
    ev.stopPropagation();
    openOrderDetail(b.dataset.orderTid, b.dataset.orderTeam);
  });
  // v3.58.50：申诉详情弹层（图片可点开大图）
  const apClose = $("ql-appeal-close"), apMask = $("ql-appeal-mask"), apBody = $("ql-appeal-body");
  if (apClose) apClose.addEventListener("click", closeAppealDetail);
  if (apMask) apMask.addEventListener("click", (ev) => { if (ev.target === apMask) closeAppealDetail(); });
  if (apBody) apBody.addEventListener("click", (ev) => {
    const media = ev.target.closest && ev.target.closest("[data-media-url]");
    if (!media) return;
    ev.preventDefault();
    ev.stopPropagation();
    openMedia(media.dataset.mediaUrl, media.dataset.mediaKind, "申诉图片");
  });
  const orderClose = $("ql-order-close"), orderMask = $("ql-order-mask");
  const mediaClose = $("ql-media-close"), mediaMask = $("ql-media-mask");
  if (mediaClose) mediaClose.addEventListener("click", closeMedia);
  if (mediaMask) mediaMask.addEventListener("click", (ev) => { if (ev.target === mediaMask) closeMedia(); });
  const orderBody = $("ql-order-body");
  if (orderBody) orderBody.addEventListener("click", (ev) => {
    const media = ev.target.closest && ev.target.closest("[data-media-url]");
    if (media) {
      ev.preventDefault();
      ev.stopPropagation();
      openMedia(media.dataset.mediaUrl, media.dataset.mediaKind,
        (media.dataset.mediaKind === "video" ? "视频" : media.dataset.mediaKind === "audio" ? "录音" : "图片"));
      return;
    }
    const b = ev.target.closest && ev.target.closest("[data-copy]");
    if (!b) return;
    const text = String(b.dataset.copy || "");
    if (!text) return;
    const done = () => { const old = b.textContent; b.textContent = "已复制"; setTimeout(() => { b.textContent = old; }, 1200); };
    if (navigator && navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(() => {});
    } else {
      const ta = document.createElement("textarea");
      ta.value = text; ta.style.position = "fixed"; ta.style.left = "-9999px";
      document.body.appendChild(ta); ta.select(); document.execCommand("copy"); ta.remove(); done();
    }
  });
  if (orderClose) orderClose.addEventListener("click", closeOrderDetail);
  if (orderMask) orderMask.addEventListener("click", (ev) => {
    if (ev.target === orderMask) closeOrderDetail();
  });
  document.addEventListener("keydown", (ev) => {
    if (ev.key !== "Escape") return;
    if (mediaMask && !mediaMask.hidden) { closeMedia(); return; }
    if (orderMask && !orderMask.hidden) { closeOrderDetail(); return; }
    const apm = $("ql-appeal-mask");
    if (apm && !apm.hidden) { closeAppealDetail(); return; }
    closePop(); closeAllDayCfg();
  });
  loadAll();
}

// 测试桩（离线单元回归可用 window.__QL__ 取纯函数）
Object.assign(window.__QL__ = window.__QL__ || {}, {
  state, parseAttSheets, parseBadRows, loadViolationTrackingIds, loadBadOrders,
  monthBounds, monthSegments, entityRows, shiftMatrix, badMatrix, entityKeyOf,
  areaOf, shiftCellHtml, badCellHtml, requestRL, riderInfoMap,
  readShared, writeShared, cellCount, popInNewTab, renderMatrixTable, titleHtml,
  violationMeta, applyViolationMeta, hasKpiTag, keepKpiTagged, settledRecs, shiftDayMax,
  violMatrix, violCellHtml, violPop, exportViolCsv, buildViolCsv, loadViolationsOnly, violCatName, violAppealName,
  reattributeCrossMonth, kpiQueryAllBadTids,
  T0_PERIODS, t0Ongoing, applyT0Verdict, refreshT0, loadT0, toggleT0AllDay,
  parseHours, allDayVerdict, recOk, loadAllDayCfg, saveAllDayCfg, openAllDayCfg, closeAllDayCfg,
  allDayLabel, ALLDAY_DEFAULT, ALLDAY_LS,
  API_ATT_DETAIL, API_ATT_LIVE, API_TEAMS, API_KPI_DETAIL, API_VIOLATION,
  SITE_TO_AREA, KPI_FILTERS, KPI_COLS, BAD_COLS, VIOL_SEG_DAYS, VIOL_BATCH,
  openOrderDetail, closeOrderDetail, orderDetailHtml, openMedia, closeMedia, mediaThumb, API_ORDER_DETAIL, API_ORDER_ABNORMAL,
  openAppealDetail, closeAppealDetail, appealDetailHtml, API_APPEAL_DETAIL,
  setDim, setView, setRange, loadAll, renderAll, shiftPop, badPop
});

// v3.48.1：面板 iframe 内脚本已加载 → 回报宿主「READY」；宿主 3 秒没收到就说明
// 扩展页被浏览器/其它扩展拦截（例如显示「此页面已被屏蔽」），会给出新标签/重试兜底。
// 独立标签页、离线测试桩下 parent 不可用，静默跳过。
try {
  if (typeof window.parent !== "undefined" && window.parent !== window.self &&
      typeof window.parent.postMessage === "function") {
    window.parent.postMessage({ __wbAssess: true, type: "READY" }, "*");
  }
} catch (e) { /* ignore */ }

boot();

// 自动刷新：间隔取全局设置（默认 5 分钟，可在工具栏改）
if (window.WBAutoRefresh) WBAutoRefresh.register(() => {
  try {
    if (document.hidden || state.loading) return;
    if (document.querySelector(".wf-pop:not([hidden])")) return;
    const mask = document.getElementById("ql-pop-mask");
    if (mask && !mask.hidden) return;
    const ae = document.activeElement;
    if (ae && (ae.tagName === "INPUT" || ae.tagName === "SELECT" || ae.tagName === "TEXTAREA" || ae.isContentEditable)) return;
    loadAll(false);
  } catch (e) { /* ignore */ }
});
