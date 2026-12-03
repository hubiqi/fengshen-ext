/* 运力模块（独立页面 v3.15.0，v3.16.0 增补出勤 / 考核运单明细，v3.16.1 改复合键）
 * ---------------------------------------------------------------------------
 * 五个数据源，账单主表按「骑手 id」合并成一行一条账单；
 * 后两源（出勤 / 异常订单）按「骑手 id ＋ 站点 id」复合键归集，跨站骑手各站分开计：
 *   1) 骑手账单管家 → 账单查询（targetId=58484 / salary-bill-ub）
 *      POST xtop.lpd.price.mng.zsSalaryBillQueryFs.pageQuerySalaryBill/1.0
 *      → 账单ID / 站点 / 骑手 / 基础薪资方案 / 排班内外单量 / 一口价单量明细
 *        （取分离 / 送分离）/ 账单总金额(income) / 预支(prepaymentBonus)
 *        / 住宿费用(accommodationFee) + 车辆租金(vehicleRental)
 *   2) 人资综合服务 → 成员管理 · 全部（targetId=61068 / staffManagement）
 *      GET app2-edu.ele.me/kunkka-svr/ehr/staff/knight/list（不带 workStatus = 全部状态）
 *      → 是否在职(workStatus) / 入职时间(entryTime) / 离职时间(leaveTime)
 *   3) 招募缺口管理 → 线索结果明细（targetId=61364 / tab=station）
 *      POST xtop.knight.task.mng.growth.knightRecruitResultRead.queryAgencyKnightRecruitResult/1.0
 *      → 是否三方人资（命中带 headHunterCompanyName 的线索）
 *   4) 出勤统计 → 导出明细数据（骑手 × 日期 × 时段），单次最多 7 天、按 7 天分段拉整月
 *      POST xtop.fs.special.examine.exportStatisticsDetail/1.0 → OSS xlsx
 *      → 「本月班次异常数（除全天）」= 是否达成 = 未达成 且 时段 ≠ 全天 的行数
 *      → 「本月跑单天数」= 「全天」行完单量 > 0 的天数（v3.58.45）
 *      → 「首跑时间」= 本月入职骑手，入职日期起第一次「全天」行完单量 > 0 的日期
 *   5) KPI管理 → 考核数据明细 · UB考核运单明细（targetId=56740 / kpi/detail）
 *      POST xtop.performance.fs.opp.perfDetail.queryDetailList/1.0，tabCode=TRACK_UB
 *      v3.57.17：本月违规处罚（跳过超时）→ 运单号批量回查考核运单明细（v3.58.44 起不再整单剔除申诉成功），
 *      读 6 个「是否XX单」列，按复合键计数
 *      → 物流责 / 投诉 / 差评 / 提前点 / 索赔（排除提前点索赔）/ 高笔单未完成单
 *   v3.51.0：坏单链路与质量运营完全对齐 —— 违规 / 申诉明细只做回查匹配、
 *      坏单只认考核明细 4 列（hasKpiTag / keepKpiTagged 单一真源）、
 *      写共享缓存的原始出勤行用 settledRows 过滤当天 T0。
 *   6) v3.41.0 差评 / 投诉补全：违规处罚（targetId=57532 / ZSViolationPunish）
 *      POST xtop.lpd.quality.control.violation.violationOrderAeolusCenterApi.queryList/1.0
 *      违规状态=成立、违规分类=差评+投诉，接口单次窗口 ≤2 天 → 按 2 天分段拉整月；
 *      运单号去重后逗号拼接（50 单/批）回查「匹配」考核运单明细；
 *      v3.49.0 起坏单标签一律以考核运单明细「是否XX单」列为准，
 *      违规分类本身不算标签、回查命中但 4 列全「否」的单不计入。
 *
 * 与另两个页面一样：直连优先、失败自动切「静默桥接」；跟随当前登录态，不依赖本地服务。
 * 前三源并行取数先出主表，后两源异步补齐（失败只让对应列显示「—」，不阻断出表）。
 * v3.16.0：账单ID 默认不在页面/导出图里显示，只在「导出 CSV」时带上。
 * v3.16.1：出勤异常 / 首跑 / 坏单改按「骑手 id ＋ 站点 id」聚合，
 *          两个源都读「站点ID」列（与账单 teamId 同体系）；缺站点ID 时归通配键，
 *          仅当该骑手在账单里只有一个站点时才兜底采用，避免跨站串数。
 * v3.18.0：表头点击排序（升序 → 降序 → 取消）＋ 每列漏斗筛选（唯一值多选）；
 *          表头纵向冻结，左侧列可自定义冻结（一列或几列、localStorage 记忆）。
 *          排序与筛选统一作用于页面 / CSV / 复制图片；冻结只是屏幕上的滚动行为，
 *          导出图由 capture.js 关掉 sticky 后还原成完整表格。
 */

const XT = "https://httpizza.ele.me/xtop/";
const API_BILL = XT + "xtop.lpd.price.mng.zsSalaryBillQueryFs.pageQuerySalaryBill/1.0";
const API_CLUE = XT + "xtop.knight.task.mng.growth.knightRecruitResultRead.queryAgencyKnightRecruitResult/1.0";
const API_STAFF = "https://app2-edu.ele.me/kunkka-svr/ehr/staff/knight/list";
const API_ATT_DETAIL = XT + "xtop.fs.special.examine.exportStatisticsDetail/1.0";
// v3.36.0：与「出勤达成」T0 同源 —— 实时考勤当日快照（忽略日期参数，永远返回当前实时数据）
const API_ATT_LIVE = XT + "xtop.fs.special.realtimeattendance.exportAttendance/1.0";
const API_KPI_DETAIL = XT + "xtop.performance.fs.opp.perfDetail.queryDetailList/1.0";
// v3.41.0：违规处罚列表（违规状态=成立 / 违规分类=差评+投诉），单次查询窗口不能超过 2 天
const API_VIOLATION = XT + "xtop.lpd.quality.control.violation.violationOrderAeolusCenterApi.queryList/1.0";
const VIOL_SEG_DAYS = 2;          // 违规处罚接口硬限制：单次查询 ≤ 2 天
const VIOL_BATCH = 300;           // 整包回查失败时的兜底分批大小（实测一次 300+ 运单号可行）
const KPI_TID_MAX_PAGES = 50;     // v3.58.9：整包回查最多 50 页（pageSize=100，即 5000 单）
const KPI_TID_LOOKBACK_DAYS = 75; // v3.58.42：按运单号回查的日期窗口向前回看天数
const KPI_TID_CHUNK = 300;        // v3.58.44：一次请求最多带 300 个运单号
const VIOL_MAX_PAGES = 6;         // 每个 2 天段最多翻 6 页（pageSize=500，异常情况防全量翻页）
const API_TEAMS = XT + "xtop.lpd.intelligentConfig.getTeamsAll/1.0";
// v3.58.51：骑手离职申请（骑手管理 → 离职申请），取「期望离职时间」做预离职提示
const API_RESIGN_LIST = XT + "xtop.lpd.rights.knightSepAgrmtFsWeb.listPage/1.0";
const SHARE_LS = "wb_wf_raw_v8_";      // v3.58.43：质量运营复用运力模块整月原始明细（v8 起 recs 用紧凑数组，避免超 localStorage 配额）
/** v3.58.43：整月出勤 3.7 万行，对象 JSON 5.3MB 超过 localStorage 配额（写入静默失败）；
 *  改「字段定序数组」后约 2.9MB。字段顺序必须与 quality.js 的 SHARE_REC_KEYS 一致。 */
const SHARE_REC_KEYS = ["rid", "name", "teamId", "siteName", "day", "per", "ok", "orders", "online"];
function packShareRecs(recs) {
  return (recs || []).map((r) => Array.isArray(r) ? r
    : SHARE_REC_KEYS.map((k) => (r[k] === undefined ? null : r[k])));
}

/** v3.58.43：清掉旧版本遗留的整月缓存（wb_wf_raw_v1_/v2_ …），避免撑满 localStorage 让新缓存写不进去。 */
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
const SCALE_LS = "wb_wf_scale_v1";        // v3.31.0：手填的规模目标 / 招募目标 / 招聘缺口 / 渠道名称
const SCALE_HEAD_LS = "wb_wf_scale_head_v1"; // v3.57.12：可编辑的「规模目标 Wxx」标题（按周次记忆）
const SCALE_LS_DAYS = "wb_wf_scale_days_v1"; // v3.34.0 两个可调统计天数；v3.35.0 增加首跑对比天数
const SCALE_DAYS = 5;                      // 有效出勤规模默认近 5 天
const SCALE_ONJOB_DAYS = 7;                // 在职规模默认近 7 天
const SCALE_FIRST_DAYS = 14;               // v3.35.0：今日首跑对比窗口默认近 14 天（T-14 ~ T-1）
const SCALE_DAYS_MIN = 1, SCALE_DAYS_MAX = 10;              // 有效出勤规模可选 1~10 天
const SCALE_ONJOB_DAYS_MIN = 1, SCALE_ONJOB_DAYS_MAX = 15;  // 在职规模可选 1~15 天（v3.58.1：放开 1/2 天）
const SCALE_FIRST_DAYS_MIN = 1, SCALE_FIRST_DAYS_MAX = 30;  // 首跑对比窗口可选 1~30 天
const SCALE_NEAR_DAYS = 7;                 // v3.57.75：近 N 天入职/首跑/离职/流失，默认 7 天
const SCALE_NEAR_MIN = 1, SCALE_NEAR_MAX = 30;
const SCALE_MODE_LABEL = {
  any: "有效在线时长>0 或 完单量>0",
  both: "有效在线时长>0 且 完单量>0",
  achieved: "是否达成=达成（不含全天）"
};
// v3.32.0：规模汇总按商圈片聚合，站点→商圈片与考核看板 / 排班 / 实时出勤同一套映射。
// 映射不到的站点按自己的站点名自成一组，不会漏数。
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
// 片区显示顺序与考核看板一致，未识别的片区按名称排在后面。
const SCALE_AREA_ORDER = [
  "福州仓山区城门商圈片", "福州台江区台江商圈片", "福州鼓楼区茶亭西湖商圈片",
  "福州福清市老城商圈片", "福州福清市万达宏路商圈片",
  "福州仓山区仓山商圈片", "福州晋安区商圈片"
];
const PAGE_SIZE = 500;
const KPI_PAGE_SIZE = 100;       // 实测 pageSize > 100 接口返回空数据
const KPI_MAX_PAGES = 10;       // 每类问题订单最多 10 页 = 1000 单，防止异常情况下退化成全量翻页
const ATT_SEG_DAYS = 7;          // 出勤明细接口硬限制：单次最多导出 7 天
const MONTHS_BACK = 11;          // 当前月 + 往前 11 个月 = 最近 12 个月
const MAX_PAGES = 20;
const SRC_LABEL = { bill: "薪资账单", staff: "人资名单", clue: "线索结果明细",
  att: "本月出勤明细", kpi: "考核运单明细", viol: "违规处罚明细" };

// v3.57.17：旧 4 个 Radio 筛选已停用 —— 坏单统一走「本月违规处罚 → 去申诉成功 / 超时
// → 运单号批量回查考核明细」。常量保留仅为兼容旧测试引用。
const KPI_FILTERS = [
  { is_lgt_duty_incompleted_order: "1" },
  { is_early_delivery_complain_order: "1" },
  { is_early_delivery_negative_rating_order: "1" },
  { is_early_delivery_claim_order: "1" }
];
const KPI_COLS = ["是否物流责取消单", "是否投诉单", "是否差评单", "是否提前点送达不满意单", "是否索赔单", "是否高笔单"];
// v3.57.17：高笔单只有同时命中物流责取消单才算坏单，且标签显示为「高笔单未完成单」
const KPI_HIGH_TAG = "高笔单未完成单";
// 违规分类 → 坏单标签：只取与坏单类型对应的分类，OVERTIME 不参与坏单原因
const VIOL_CAT_BY_TAG = { lgt: "CANCEL", complain: "COMPLAIN", negative: "BAD_REVIEW", claim: "CLAIM", early: "COMPLAIN", high: "CANCEL" };

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g,
  (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const int = (v) => String(Math.round(num(v)));
const money = (v) => "¥" + num(v).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dash = (v) => (v == null || String(v).trim() === "" ? "—" : String(v));
const shortTime = (v) => {
  const s = String(v == null ? "" : v).trim();
  return s ? s.replace(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}).*$/, "$1 $2") : "—";
};
const monthStr = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
const curMonth = () => monthStr(new Date());
const shiftMonth = (m, delta) => {
  const [y, mm] = String(m).split("-").map(Number);
  return monthStr(new Date(y, mm - 1 + delta, 1));
};
const validMonth = (s) => /^\d{4}-\d{2}$/.test(String(s || ""));

// v3.16.1：一个骑手可能在不同站点各有一条账单。出勤异常 / 首跑 / 坏单
// 必须按「骑手 id + 站点 id」归集，否则 A 站的问题订单会被重复记到 B 站账单行上。
// 两个数据源都有「站点ID」列，且与账单 teamId 是同一套 id（实测 7/7 站点全命中）。
const normId = (v) => {
  const s = String(v == null ? "" : v).trim();
  return /^\d+\.0+$/.test(s) ? s.replace(/\.0+$/, "") : s;
};
const ANY_SITE = "*";
const pairKey = (rid, teamId) => normId(rid) + "\u0001"
  + normId(teamId == null || String(teamId).trim() === "" ? ANY_SITE : teamId);
// 数据源偶尔缺「站点ID」列时归到通配键；仅当该骑手在账单里只有一个站点时才采用，
// 避免把没有站点信息的数据摊到跨站骑手的某一行上。
function pairGet(map, rid, teamId) {
  const hit = map.get(pairKey(rid, teamId));
  if (hit !== undefined) return hit;
  if (state.singleSiteRiders && state.singleSiteRiders.has(normId(rid)))
    return map.get(pairKey(rid, ANY_SITE));
  return undefined;
}

// 23 列：h 表头 / k 页面字段 / cls 单元格 class / csv 导出字段 / page:false = 只在 CSV 里出现。
// v3.16.0：账单ID 默认不显示（页面与「复制图片」都不含），只有「导出 CSV」才带。
// 页面金额 / 单量用 *Text（带 ¥ 与千分位），CSV 用原始数值，Excel 才能直接求和。
const COLS = [
  { h: "账单ID", k: "billId", cls: "c-bill", csv: "billId", page: false },
  { h: "站点id", k: "teamId", cls: "c-id", csv: "teamId" },
  { h: "站点", k: "team", cls: "c-site", csv: "team" },
  { h: "骑手id", k: "riderId", cls: "c-id", csv: "riderId" },
  { h: "骑手姓名", k: "riderName", cls: "c-name", csv: "riderName" },
  { h: "基础薪资方案名称", k: "scheme", cls: "c-scheme", csv: "scheme" },
  { h: "排班内单量", k: "inOrdersText", cls: "num", csv: "inOrders" },
  { h: "排班外单量", k: "outOrdersText", cls: "num", csv: "outOrders" },
  { h: "取分离单量", k: "takeSepText", cls: "num", csv: "takeSep" },
  { h: "送分离", k: "giveSepText", cls: "num", csv: "giveSep" },
  { h: "账单总金额", k: "totalText", cls: "num c-total", csv: "total" },
  { h: "预支", k: "prepayText", cls: "num c-prepay", csv: "prepay" },
  { h: "绑定扣款", k: "bindText", cls: "num c-bind", csv: "bind" },
  { h: "是否在职", k: "onJobHtml", cls: "", csv: "onJob" },
  { h: "入职时间", k: "entry", cls: "c-ts", csv: "entry" },
  { h: "离职时间", k: "leave", cls: "c-ts", csv: "leave" },
  { h: "预离职时间", k: "resignText", cls: "c-ts c-run", csv: "resign" },
  { h: "是否三方人资", k: "thirdHtml", cls: "", csv: "thirdYesRaw" },
  { h: "本月班次异常数（除全天）", k: "badText", cls: "num c-bad", csv: "bad" },
  { h: "本月跑单天数", k: "runDaysText", cls: "num c-run", csv: "runDays" },
  { h: "首跑时间", k: "firstRunText", cls: "c-ts c-run", csv: "firstRun" },
  { h: "物流责", k: "lgtText", cls: "num c-flag", csv: "lgt" },
  { h: "投诉", k: "complainText", cls: "num c-flag", csv: "complain" },
  { h: "差评", k: "negativeText", cls: "num c-flag", csv: "negative" },
  { h: "提前点", k: "earlyText", cls: "num c-flag", csv: "early" },
  { h: "索赔", k: "claimText", cls: "num c-flag", csv: "claim" },
  { h: "高笔单未完成单", k: "highText", cls: "num c-flag", csv: "high" }
];
const PAGE_COLS = COLS.filter((c) => c.page !== false);

// v3.18.0：排序用「原始数值」而不是带 ¥ / 千分位的显示串；这些 csv 字段都是数值型。
const NUM_CSV = new Set(["inOrders", "outOrders", "takeSep", "giveSep", "total",
  "prepay", "bind", "bad", "runDays", "lgt", "complain", "negative", "early", "claim", "high"]);
const COLLATOR = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });
const LS_FROZEN = "wb_wf_frozen";
const DEFAULT_FROZEN = ["teamId", "team"];   // 默认冻结最左两列，可在面板里任意改
const MAX_FROZEN = 6;                        // 冻结太多会把可滚动区盖住，给个上限
function loadFrozen() {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_FROZEN) || "null");
    if (Array.isArray(raw)) {
      const valid = raw.filter((k) => PAGE_COLS.some((c) => c.k === k));
      return [...new Set(valid)].slice(0, MAX_FROZEN);
    }
  } catch (e) { /* 偏好损坏则用默认 */ }
  return DEFAULT_FROZEN.slice();
}

const state = {
  via: localStorage.getItem("wb_via") || "direct",
  month: validMonth(localStorage.getItem("wb_wf_month")) ? localStorage.getItem("wb_wf_month") : curMonth(),
  query: "", site: "", third: "",
  // 表头视图状态：排序（key + 1 升 / -1 降 / 0 无）、列筛选（k -> Set(显示值)）、冻结列 key 列表
  sort: { key: "", dir: 0 },
  colFilters: Object.create(null),
  frozen: loadFrozen(),
  pop: { type: "", key: "", anchor: null },
  loading: false, gen: 0,
  bills: [], staff: new Map(), clues: new Map(),
  staffList: [], clueList: [],          // v3.31.0：汇总要按站点聚合，保留原始人资 / 线索列表
  errors: {}, rows: [], loadedAt: null,
  // v3.32.0 规模汇总：渠道 1 行 + 商圈片明细 N 行；
  // effective / onJob / firstRun = 商圈片名 -> Set(骑手id)，均已排除人资名单里的离职状态。
  scale: {
    days: loadScaleDays().days, onJobDays: loadScaleDays().onJobDays,
    firstDays: loadScaleDays().firstDays, nearDays: loadScaleDays().nearDays,
    start: "", end: "", mode: "any", week: "",
    teams: [], areas: [], byTeam: Object.create(null),
    effective: new Map(), onJob: new Map(), firstRun: new Map(), left: new Set(),
    firstDiag: [],                 // v3.35.0：今日首跑逐人判定明细（姓名 / 完单 / 排除原因）
    manual: loadScaleManual(), heads: loadScaleHeads(),
    ready: false, onJobReady: false, firstReady: false,
    sheets: null, todayRows: null, liveToday: false,
    loading: false, err: "", attAt: ""
  },
  // 主表先出图，这两组明细异步补：失败只让对应列显示「—」，不阻断出表
  // 三组明细统一以「骑手id \u0001 站点id」为键（站点id 缺失时用 "*" 通配）
  resignMap: new Map(),     // v3.58.51：骑手id -> 离职申请（期望离职时间 / 协议离职时间 / 申请状态）
  resignReady: false, resignErr: "",
  attBad: new Map(),        // 复合键 -> 本月除「全天」外「未达成」班次数
  attRun: new Map(),        // 复合键 -> Set(全天行完单量 > 0 的日期)
  kpi: new Map(),           // 复合键 -> { lgt, complain, negative, early, claim }
  violMap: new Map(),       // v3.49.0：申诉/违规明细运单 → 仅元信息（不产生坏单标签）
  singleSiteRiders: new Set(),  // 账单里只出现一个站点的骑手，允许通配键兜底
  crossSiteRiders: 0,          // 账单里跨站点的骑手人数（仅用于页面提示）
  attReady: false, kpiReady: false,
  pendingAtt: false, pendingKpi: false, detailLoading: false,
  // v3.54.0 子模块「三方人资监控」：独立视图状态，不影响骑手账单的排序 / 列筛选
  hr: {
    // target 在 init() 里读 localStorage（常量定义在文件后半段，避免 TDZ）
    active: false, target: 16,
    sort: { key: "remainText", dir: 1 },
    // v3.56.0：表头列筛选（k -> Set(显示值)），与骑手账单各自独立
    colFilters: Object.create(null),
    company: "", status: "", pendingOnly: false, cardFilter: "", riskFilter: "",
    price: 2500, rows: []
  },
  // v3.55.0：本月出勤明细原始「全天」行（含 day / orders），供 T-3 / T-2 / T-1 单量列使用
  attRows: []
};

// ---------------------------------------------------------------- 请求通道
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
  if (state.via === "direct") {
    try { return await direct(url, method, payload); }
    catch (e) {
      state.via = "bridge";       // 只在本页切换，不改写全局通道偏好
      showNotice("直连未成功（" + (e.message || "未知原因") + "），已自动切到「静默桥接」后台标签取数。", "blue");
    }
  }
  try {
    return await bridge(url, method, payload);
  } catch (e) {
    // v3.57.96：桥接标签可能被 Chrome 休眠，失败后一律退回直连，避免整页取不到数；
    // 同时把通道偏好写回直连，后续刷新不再先卡在死掉的桥接上。
    state.via = "direct";
    try { localStorage.setItem("wb_via", "direct"); } catch (x) { /* ignore */ }
    const btn = $("btn-channel");
    if (btn) btn.textContent = "通道：直连";
    showNotice("后台桥接失败（" + ((e && e.message) || "未知原因") + "），已切回直连重试。", "blue");
    return await direct(url, method, payload);
  }
}

// ---------------------------------------------------------------- 月份 / 二进制
function monthBounds(month) {
  const [y, m] = String(month).split("-").map(Number);
  const lastDay = new Date(y, m, 0).getDate();
  const maxDay = month === curMonth() ? Math.min(lastDay, new Date().getDate()) : lastDay;
  return {
    y, m, maxDay,
    start: new Date(y, m - 1, 1, 0, 0, 0).getTime(),
    end: new Date(y, m - 1, maxDay, 23, 59, 59).getTime()
  };
}
const padDay = (d) => String(d).padStart(2, "0");
// v3.58.43：本文件在违规处罚 / 考核明细的分段限速里用到 sleep，却一直没定义 ——
// 一调用就抛 ReferenceError，被上层 catch 吞掉，导致坏单链路整月取不到数。
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** v3.58.44：带「请求太频繁」退避重试的请求（与质量运营同款），KPI / 违规接口对连发敏感。 */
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
function monthSegments(month) {
  const b = monthBounds(month);
  const out = [];
  for (let d = 1; d <= b.maxDay; d += ATT_SEG_DAYS) {
    out.push([`${month}-${padDay(d)}`, `${month}-${padDay(Math.min(d + ATT_SEG_DAYS - 1, b.maxDay))}`]);
  }
  return out;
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

// ---------------------------------------------------------------- 分页取数
async function loadBills(month) {
  const out = [];
  for (let p = 1; p <= MAX_PAGES; p++) {
    const j = await request(API_BILL, "POST", {
      params: { request: { bizType: 3, billCycle: month, teamIds: null, settleStatusList: [], pageNum: p, pageSize: PAGE_SIZE } }
    });
    const r = j.result || {};
    const rows = Array.isArray(r.data) ? r.data : [];
    out.push(...rows);
    const total = num(r.total);
    if (!rows.length || rows.length < PAGE_SIZE || (total && out.length >= total)) break;
  }
  return out;
}
async function loadStaff() {
  const out = [];
  for (let p = 1; p <= MAX_PAGES; p++) {
    const j = await request(`${API_STAFF}?pageIndex=${p}&pageSize=${PAGE_SIZE}`, "GET", null);
    const d = j.data || {};
    const list = Array.isArray(d.list) ? d.list : [];
    out.push(...list);
    const count = num(d.count);
    if (!list.length || list.length < PAGE_SIZE || (count && out.length >= count)) break;
  }
  return out;
}
async function loadClues() {
  const out = [];
  for (let p = 1; p <= MAX_PAGES; p++) {
    const j = await request(API_CLUE, "POST", {
      params: { knightRecruitResultRequest: { pageNum: p, pageSize: PAGE_SIZE } }
    });
    const d = (j.result && j.result.data) || {};
    const list = Array.isArray(d.data) ? d.data : [];
    out.push(...list);
    const count = num(d.count);
    if (!list.length || list.length < PAGE_SIZE || (count && out.length >= count)) break;
  }
  return out;
}

// ---------------------------------------------------------------- 本月出勤明细
// 接口单次最多 7 天，按 7 天分段导出 xlsx（OSS 文件，不是全量 JSON 列表）。
async function loadAttendance(month, teamIds) {
  // 串行逐段请求：导出接口对并发敏感，5 段一起发容易触发「请求过于频繁」限流
  const segs = monthSegments(month);
  const bufs = [];
  for (const [s, e] of segs) {
    const j = await request(API_ATT_DETAIL, "POST", {
      params: { request: { teamIds, startDate: s, endDate: e } }
    });
    const d = (j && j.result && j.result.data) || {};
    const url = d.url || d.downloadUrl;
    if (!url || !/^https?:/.test(String(url))) throw new Error(`出勤明细 ${s}~${e} 未返回下载链接`);
    bufs.push(await fetchBinary(String(url)));
    if (segs.length > 1) await new Promise((r) => setTimeout(r, 180));
  }
  const sheets = [];
  for (const buf of bufs) sheets.push(...(await XLSX_READER.read(buf)));
  return attStatsFromSheets(sheets);
}
function attStatsFromSheets(sheets) {
  const bad = new Map(), run = new Map(), rawRows = [];   // v3.46.0：rawRows 供质量运营复用
  for (const sh of sheets || []) {
    const rows = sh && sh.rows;
    if (!rows || !rows.length) continue;
    const col = Object.create(null);
    rows[0].forEach((h, i) => {
      const k = String(h == null ? "" : h).trim();
      if (k && col[k] === undefined) col[k] = i;
    });
    const iR = col["骑手ID"] != null ? col["骑手ID"] : col["骑手id"];
    const iS = col["站点ID"] != null ? col["站点ID"]
      : (col["站点id"] != null ? col["站点id"] : col["站点Id"]);
    const iD = col["考勤日期"] != null ? col["考勤日期"] : col["日期"];
    const iP = col["时段"], iOk = col["是否达成"];
    const iO = col["完单量"] != null ? col["完单量"] : col["时段完单量"];
    const iName = col["骑手姓名"] != null ? col["骑手姓名"] : col["姓名"];
    const iN = col["站点名称"] != null ? col["站点名称"] : col["团队名称"];
    const iSched = col["是否排班"];
    const iPlan = col["排班时段"];
    const iV = col["时段有效在线时长"] != null ? col["时段有效在线时长"] : col["有效在线时长"];
    if ([iR, iD, iP, iOk, iO].some((i) => i === undefined)) continue;
    for (const r of rows.slice(1)) {
      const rid = normId(r[iR]);
      if (!rid) continue;
      const key = pairKey(rid, iS === undefined ? "" : r[iS]);
      const per = String(r[iP] == null ? "" : r[iP]).trim();
      const day = String(r[iD] == null ? "" : r[iD]).slice(0, 10);
      const d8 = String(r[iD] == null ? "" : r[iD]).replace(/\D/g, "").slice(0, 8);
      const dayN = /^\d{8}$/.test(d8) ? `${d8.slice(0, 4)}-${d8.slice(4, 6)}-${d8.slice(6, 8)}` : day;
      // v3.46.0：与质量运营同口径保留原始排班行（只留「排班」，快照按「排班时段」过滤）
      const schedRaw = iSched === undefined ? "" : String(r[iSched] == null ? "" : r[iSched]).trim();
      const isSched = iSched === undefined
        ? (iPlan === undefined || String(r[iPlan] == null ? "" : r[iPlan]).split(/[、,，]/).map(x => x.trim()).includes(per))
        : schedRaw === "排班";
      const okRaw = String(r[iOk] == null ? "" : r[iOk]).trim();
      if (isSched && per && /^\d{4}-\d{2}-\d{2}$/.test(dayN)) {
        rawRows.push({
          rid, name: iName === undefined ? "" : String(r[iName] == null ? "" : r[iName]).trim(),
          teamId: iS === undefined ? "" : normId(r[iS]),
          siteName: iN === undefined ? "" : String(r[iN] == null ? "" : r[iN]).trim(),
          day: dayN, per, ok: okRaw === "达成" ? 1 : (okRaw === "未达成" ? 0 : -1),
          orders: num(r[iO]),
          online: iV === undefined ? "" : String(r[iV] == null ? "" : r[iV]).trim()
        });
      }
      // 口径按用户确认：直接采信系统「是否达成」标记，排除「全天」
      if (per && per !== "全天" && String(r[iOk] == null ? "" : r[iOk]).trim() === "未达成")
        bad.set(key, (bad.get(key) || 0) + 1);
      // 首跑：全天行完单量 > 0 的日期集合，后面按入职日期过滤取最早一天
      if (per === "全天" && num(r[iO]) > 0 && /^\d{4}-\d{2}-\d{2}$/.test(day)) {
        if (!run.has(key)) run.set(key, new Set());
        run.get(key).add(day);
      }
    }
  }
  return { bad, run, rows: rawRows };
}

// ---------------------------------------------------------------- 考核运单明细
// 只按 4 个 Radio 筛选拉「有问题」的订单，绝不发起不带筛选的全量运单查询
// （本月约 6 万单、整月可达 20 万单）。multiHeaders + data 逐行读 6 个「是否XX单」列，
// 按运单ID 去重后按「骑手 id + 站点 id」汇总。
// 「提前点送达不满意单」没有独立筛选项，实测 3 个 is_early_delivery_* 子筛选的并集
// 完整覆盖该列。
// v3.41.0 差评 / 投诉补全：4 个 Radio 筛选只能覆盖「提前点送达不满意单」的子类，
// 普通差评 / 投诉单会漏。改从违规处罚列表（违规状态=成立、违规分类=差评+投诉）
// 拉整月运单号（接口单次 ≤2 天 → 按 2 天分段），去重后逗号拼接 50 单/批回查
// 考核运单明细，把「是否投诉单 / 是否差评单」等标记与 Radio 筛选的结果取并集。
// 解析一页考核运单明细：读 6 个「是否XX单」列，按运单ID去重合并进 seen。
// 已存在的运单取各标记的并集（max），补全路不会把 Radio 路已拿到的标记冲掉。
/** 违规处罚 / 申诉明细 item → 仅解析元信息（v3.49.0，与质量运营同口径）。
 *  用户口径：申诉明细只提供运单号用于回查匹配考核运单明细，坏单标签一律以考核明细
 *  6 个「是否XX单」列为准；违规分类（COMPLAIN / BAD_REVIEW）不再产生任何标签。 */
function violationMeta(x) {
  const tid = String((x && x.trackingId) || "").trim();
  if (!tid) return null;
  const d8 = String((x && x.violationTime) || "").replace(/\D/g, "").slice(0, 8);
  const day = /^\d{8}$/.test(d8) ? `${d8.slice(0, 4)}-${d8.slice(4, 6)}-${d8.slice(6, 8)}` : "";
  const ki = String((x && x.knightInfo) || "").split("-");
  const ti = String((x && x.teamInfo) || "").split("-");
  return {
    tid, day,
    rid: normId(ki[0] || ""), rname: ki.slice(1).join("-"),
    teamId: normId(ti[0] || ""), siteName: ti.slice(1).join("-"),
    category: String((x && x.violationCategory) || "").toUpperCase(),
    vtype: num(x && x.violationType),
    status: num(x && x.violationStatus),
    appeal: num(x && x.appealStatus),
    reason: String((x && x.violationReason) || "").trim()
  };
}
/** v3.57.8：同一运单可能有多条违规（投诉 / 差评 / 索赔等），按分类收集违规原因。 */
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
/** v3.49.0：申诉明细只补元信息，绝不产生坏单标签、绝不新建坏单行。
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
/** v3.58.41：跨月坏单 —— 运单上月完成、违规本月才判定（差评/投诉/索赔终态晚于完单日）。
 *  按违规日期计入本月，原完单日保留在 orderDay。 */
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
/** v3.51.0：与质量运营 settledRecs 同口径 —— 共享缓存只写 T+1 结算的历史出勤行。
 *  当天 T0 未结算，若写进缓存会被质量运营按「全天」自定义标准误判成大片炸班。
 *  运力模块自身的主表 / 规模汇总不受影响（那里用独立的实时快照）。 */
function settledRows(rows, month) {
  const m = month || state.month;
  if (m !== curMonth()) return rows || [];
  const t = todayYmd();
  return (rows || []).filter((r) => r.day !== t);
}
function parseKpiRows(j, seen) {
  const d = (j && j.result && j.result.data) || {};
  const heads = (d.multiHeaders || [])[0] || [];
  const rows = Array.isArray(d.data) ? d.data : [];
  const ix = (n) => heads.indexOf(n);
  const iT = ix("运单ID"), iR = ix("骑手ID"), iS = ix("站点ID");
  const iD = ix("日期"), iName = ix("骑手姓名"), iN = ix("站点名称"), iCreate = ix("运单创建时间");
  const iF = KPI_COLS.map(ix);
  if (iR < 0 || iF.some((i) => i < 0)) return { rows: 0 };
  for (const row of rows) {
    const cells = Array.isArray(row) ? row : [];
    const val = (i) => (i >= 0 && cells[i] && cells[i].content != null)
      ? String(cells[i].content).trim() : "";
    const tid = val(iT);
    // 「日期」列实际是 20261111 这样的 8 位紧凑格式（真机核实），统一归一为 YYYY-MM-DD
    const d8 = (iD >= 0 ? val(iD) : "").replace(/\D/g, "").slice(0, 8)
      || (iCreate >= 0 ? val(iCreate) : "").replace(/\D/g, "").slice(0, 8);
    const day = /^\d{8}$/.test(d8) ? `${d8.slice(0, 4)}-${d8.slice(4, 6)}-${d8.slice(6, 8)}` : "";
    const early = val(iF[3]) === "是" ? 1 : 0;
    const lgtRaw = val(iF[0]) === "是";
    const high = lgtRaw && val(iF[5]) === "是" ? 1 : 0;
    const flags = {
      rid: val(iR), teamId: iS >= 0 ? val(iS) : "",
      tid, day, rname: iName >= 0 ? val(iName) : "", siteName: iN >= 0 ? val(iN) : "",
      // 高笔单未完成单：高笔单 + 物流责取消；两个标签同时保留（物流责 + 高笔单未完成单）
      lgt: lgtRaw ? 1 : 0,
      complain: val(iF[1]) === "是" ? 1 : 0,
      negative: val(iF[2]) === "是" ? 1 : 0,
      early,
      // 索赔单全量，但排除提前点索赔（已计入提前点，不重复计）
      // v3.58.44：索赔按「是否索赔单」原值统计，不再扣掉提前点索赔 ——
      // 与 KPI 明细列口径一致（用户核对：11 月索赔 79 = 62 + 17 单同时命中提前点）。
      claim: val(iF[4]) === "是" ? 1 : 0,
      high
    };
    const prev = tid && seen.get(tid);
    if (prev) {
      prev.lgt = Math.max(prev.lgt, flags.lgt);
      prev.complain = Math.max(prev.complain, flags.complain);
      prev.negative = Math.max(prev.negative, flags.negative);
      prev.early = Math.max(prev.early, flags.early);
      prev.claim = Math.max(prev.claim, flags.claim);
      prev.high = Math.max(prev.high, flags.high);
      if (!prev.day && flags.day) prev.day = flags.day;
      if (!prev.rname && flags.rname) prev.rname = flags.rname;
      if (!prev.siteName && flags.siteName) prev.siteName = flags.siteName;
    } else {
      seen.set(tid || ("__" + seen.size), flags);
    }
  }
  return { rows: rows.length };
}

// 违规处罚列表（申诉明细）：按 2 天分段拉整月。
// v3.57.17：新口径 —— 先取本月违规处罚全量，删掉「申诉成功」(appealStatus=30)
// 和「违规分类 = 超时」(OVERTIME)，剩下的运单号批量回查考核明细确认坏单标签。
async function loadViolationTrackingIds(b) {
  const tids = new Set();
  const claimTids = new Set();
  state.violClaimCount = 0;
  state.violTotal = 0;
  state.violAppealPass = 0;
  state.violOvertime = 0;
  state.violMap = new Map();
  state.violExcluded = new Set();     // 申诉成功 / 超时：近 7 天兜底扫描时要剔除
  let violErr = "";
  const isTransient = (msg) => /频繁|TOO_FREQUENT|303|HTTP 5\d\d|Failed to fetch|network|timeout|超时/i.test(String(msg || ""));
  for (let d = 1; d <= b.maxDay; d += VIOL_SEG_DAYS) {
    const segEnd = Math.min(d + VIOL_SEG_DAYS - 1, b.maxDay);
    const start = new Date(b.y, b.m - 1, d, 0, 0, 0).getTime();
    const end = new Date(b.y, b.m - 1, segEnd, 23, 59, 59, 999).getTime();
    for (let p = 1; p <= VIOL_MAX_PAGES; p++) {
      // v3.58.7：限流 / 网络抖动自动重试；某一段彻底失败只跳过该段，不丢掉其它天的坏单
      let j = null, lastErr = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          j = await request(API_VIOLATION, "POST", {
            params: { request: {
              violationStartTime: start, violationEndTime: end,
              pageNo: p, pageSize: 500
            } }
          });
          break;
        } catch (e) {
          lastErr = e;
          const msg = String((e && e.message) || e);
          if (!isTransient(msg) || attempt >= 2) break;
          await sleep(1200 * (attempt + 1));
        }
      }
      if (!j) {
        violErr = violErr || String((lastErr && lastErr.message) || lastErr || "违规处罚明细未返回");
        break;
      }
      const d0 = (j && j.result && j.result.data) || {};
      const list = Array.isArray(d0.violationEventList) ? d0.violationEventList : [];
      for (const x of list) {
        state.violTotal += 1;
        const v = violationMeta(x);
        if (!v) continue;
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
      await sleep(120);
    }
    if (segEnd < b.maxDay) await sleep(150);
  }
  state.violClaimCount = claimTids.size;
  state.errors = state.errors || {};
  state.errors.viol = violErr ? `部分区间未取到：${violErr}` : "";
  if (violErr) { try { console.warn("[viol] 违规处罚明细部分失败:", violErr); } catch (e) { /* ignore */ } }
  return [...tids];
}

const KPI_RECENT_DAYS = 7;   // v3.58.8：违规处罚明细有生成延迟，近 7 天用考核明细直接兜底
/** 近 7 天（不跨本月）按 4 类问题订单直接查考核运单明细，结果合并进 seen。 */
async function loadKpiRecent(b, seen) {
  const now = new Date();
  const today0 = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const month0 = new Date(b.y, b.m - 1, 1).getTime();
  const start = Math.max(today0 - (KPI_RECENT_DAYS - 1) * 86400000, month0);
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999).getTime();
  let firstErr = "";
  for (const f of KPI_FILTERS) {
    for (let page = 1; page <= KPI_MAX_PAGES; page++) {
      const payload = { params: { request: {
        queryParam: Object.assign({ ds: [start, end] }, f),
        planType: "UPLUS_AGENCY", tabCode: "TRACK_UB",
        pageIndex: page, pageSize: KPI_PAGE_SIZE
      } } };
      let j = null;
      for (let attempt = 0; attempt < 2 && !j; attempt++) {
        try {
          j = await request(API_KPI_DETAIL, "POST", payload);
        } catch (e) {
          const msg = String((e && e.message) || e);
          firstErr = firstErr || msg;
          if (!/频繁|TOO_FREQUENT|303|HTTP 5\d\d|Failed to fetch|network|timeout|超时/i.test(msg) || attempt >= 1) break;
          await sleep(900);
        }
      }
      if (!j) break;
      const d = (j && j.result && j.result.data) || {};
      const list = Array.isArray(d.data) ? d.data : [];
      parseKpiRows(j, seen);
      if (!list.length || list.length < KPI_PAGE_SIZE) break;
      await sleep(120);
    }
  }
  return firstErr;
}

/** 一次性提交全部运单号；失败自动对半拆分重试（不设固定批次上限，二分到单条为止）。 */
async function kpiQueryAllTids(tids, run) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try { await run(tids); return ""; }
    catch (e) {
      const msg = String((e && e.message) || e);
      const transient = /频繁|TOO_FREQUENT|303|HTTP 5\d\d|Failed to fetch|network|timeout|超时/i.test(msg);
      if (transient && attempt === 0) { await sleep(1000); continue; }
      if (tids.length <= 1) return msg;
      const mid = Math.floor(tids.length / 2);
      const e1 = await kpiQueryAllTids(tids.slice(0, mid), run);
      const e2 = await kpiQueryAllTids(tids.slice(mid), run);
      return e1 || e2;
    }
  }
  return "";
}

/** v3.58.9：所有运单号一次性回查，结果分页合并进 seen。
 *  v3.58.42：必须带 ds —— 不带 ds 时接口默认只查「今天」，历史运单全部返回 0 行。 */
async function kpiQueryTrackingIds(tids, seen, maxPages, ds) {
  const base = { trackingId: tids.join(",") };
  if (ds) base.ds = ds;
  for (let page = 1; page <= maxPages; page++) {
    // v3.58.44：改用带退避重试的 requestRL（重试 5 次），限流时不再整批丢单
    const j = await requestRL(API_KPI_DETAIL, "POST", {
      params: { request: {
        queryParam: base,
        planType: "UPLUS_AGENCY", tabCode: "TRACK_UB",
        pageIndex: page, pageSize: KPI_PAGE_SIZE
      } }
    }, 5);
    const d = (j && j.result && j.result.data) || {};
    const list = Array.isArray(d.data) ? d.data : [];
    parseKpiRows(j, seen);
    if (!list.length || list.length < KPI_PAGE_SIZE) break;
    await sleep(120);
  }
}

async function loadKpiFlags(month) {
  const b = monthBounds(month);
  const seen = new Map();
  state.violMap = new Map();
  // v3.57.17：坏单唯一入口 = 本月违规处罚（去申诉成功 / 去超时）→ 考核运单确认，
  // 不再额外跑 4 个 Radio 筛选，避免把已申诉成功或超时单混进来。
  try {
    const tids = await loadViolationTrackingIds(b);
    if (tids.length) {
      // v3.58.42：回查窗口向前回看，覆盖「上月完单、本月才判违规」的坏单
      const lookDs = [b.start - KPI_TID_LOOKBACK_DAYS * 86400000, b.end];
      // v3.58.44：按 300 个运单号一组回查，避免一次拼接上百个 id 触发限流 / 静默截断
      let err = "";
      for (let i = 0; i < tids.length; i += KPI_TID_CHUNK) {
        const part = await kpiQueryAllTids(tids.slice(i, i + KPI_TID_CHUNK), (batch) =>
          kpiQueryTrackingIds(batch, seen, KPI_TID_MAX_PAGES, lookDs));
        err = err || part;
        await sleep(500);
      }
      if (err) {
        state.errors = state.errors || {};
        state.errors.viol = ((state.errors.viol ? state.errors.viol + "；" : "") +
          `运单回查部分失败：${err}`).slice(0, 220);
      }
    }
  } catch (e) {
    console.warn("[viol] 坏单确认失败:", e && e.message);
  }
  // v3.58.8：违规处罚明细往往晚几天才生成，近 7 天直接用考核明细 4 类筛选兜底
  // v3.58.27：该兜底要发 4 类 × 多页请求，和出勤达成的 KPI 共用同一接口；改为 30 分钟最多跑一次
  let recentAllowed = false;
  try {
    const at = Number(localStorage.getItem("wb_kpi_recent_at") || 0);
    recentAllowed = Date.now() - at > 30 * 60 * 1000;
    if (recentAllowed) localStorage.setItem("wb_kpi_recent_at", String(Date.now()));
  } catch (e) { recentAllowed = true; }
  if (recentAllowed) {
    try {
      const recentErr = await loadKpiRecent(b, seen);
      if (recentErr) {
        state.errors = state.errors || {};
        state.errors.viol = ((state.errors.viol ? state.errors.viol + "；" : "") +
          `近 ${KPI_RECENT_DAYS} 天兜底部分失败：${recentErr}`).slice(0, 240);
      }
    } catch (e) {
      state.errors = state.errors || {};
      state.errors.viol = ((state.errors.viol ? state.errors.viol + "；" : "") +
        `近 ${KPI_RECENT_DAYS} 天兜底失败：${String((e && e.message) || e)}`).slice(0, 240);
    }
  }
  // v3.58.44：不再按「申诉成功 / 超时」整单剔除，理由同质量运营 ——
  // 考核明细的标签列已是申诉后终态，整单删除会连带删掉同单其它成立的标签。
  // 索赔单同样只认考核运单明细的确认结果
  state.claimConfirmed = [...seen.values()].filter((o) => o.claim).length;
  // v3.49.0：坏单标签与数量一律以考核运单明细 4 列为准 —— 申诉 / 违规明细只提供
  // 运单号做回查匹配，违规分类不再产生标签；4 列全「否」的回查命中行直接剔除。
  applyViolationMeta(seen);
  // v3.58.41：跨月坏单 —— 运单上月完成、本月才判定违规，按违规日期计入本月
  reattributeCrossMonth([...seen.values()], b);
  keepKpiTagged(seen);
  // v3.46.0：把带日期 / 运单号 / 骑手 / 站点的原始坏单留给质量运营复用
  state.rawOrders = [...seen.values()]
    .filter((v) => v.tid && v.day && hasKpiTag(v))
    .map((v) => ({ tid: v.tid, day: v.day, rid: v.rid, rname: v.rname || "",
      teamId: normId(v.teamId || ""), siteName: v.siteName || "",
      lgt: v.lgt, complain: v.complain, negative: v.negative, early: v.early,
      claim: v.claim || 0, high: v.high || 0, reason: v.reason || "",
      orderDay: v.orderDay || "", crossMonth: v.crossMonth || 0 }));
  const out = new Map();
  for (const v of seen.values()) {
    if (!v.rid) continue;
    const key = pairKey(v.rid, v.teamId);
    const cur = out.get(key) || { lgt: 0, complain: 0, negative: 0, early: 0, claim: 0, high: 0 };
    cur.lgt += v.lgt; cur.complain += v.complain;
    cur.negative += v.negative; cur.early += v.early;
    cur.claim += v.claim || 0; cur.high += v.high || 0;
    out.set(key, cur);
  }
  return out;
}

// ---------------------------------------------------------------- 合并口径
function staffMap(list) {
  const m = new Map();
  for (const s of list || []) {
    const rid = String(s.knightId == null ? s.id : s.knightId).trim();
    if (!rid || rid === "0") continue;
    const prev = m.get(rid);
    if (!prev) { m.set(rid, s); continue; }
    // 同一个人有多条记录时优先在职，其次取更晚的入职时间
    const a = num(s.workStatus) === 1 ? 1 : 0, b = num(prev.workStatus) === 1 ? 1 : 0;
    if (a > b || (a === b && String(s.entryTime || "") > String(prev.entryTime || ""))) m.set(rid, s);
  }
  return m;
}
function clueMap(list) {
  const m = new Map();
  for (const c of list || []) {
    const rid = String(c.knightId == null ? "" : c.knightId).trim();
    const hh = String(c.headHunterCompanyName == null ? "" : c.headHunterCompanyName).trim();
    if (!rid || rid === "0" || !hh) continue;
    if (!m.has(rid)) m.set(rid, hh);
  }
  return m;
}
/** 骑手的人资商：线索结果明细里有 headHunterCompanyName 就用它，没有就是「自招」。 */
function hunterOf(rid) {
  const key = String(rid == null ? "" : rid).trim();
  if (!key) return "";
  const hh = state.clues.get(key);
  if (hh) return hh;
  // 线索接口失败时信息不可信，显示「—」而不是把所有三方骑手误标成自招
  return state.errors && state.errors.clue ? "" : "自招";
}
function splitSep(list) {
  let take = 0, give = 0;
  for (const x of list || []) {
    const desc = String(x && x.priceTypeDesc != null ? x.priceTypeDesc : "");
    const n = num(x && x.orderCount);
    if (/取分离/.test(desc)) take += n;
    else if (/送分离/.test(desc)) give += n;
  }
  return { take, give };
}
function buildRows(bills, staff, clues) {
  return (bills || []).map((b) => {
    const riderId = normId(b.knightId);
    const st = staff.get(riderId);
    const hh = clues.get(riderId);
    const sep = splitSep(b.specialOrderCountDetailList);
    const workStatus = st ? num(st.workStatus) : null;
    const onJob = workStatus === 1 ? "是" : (workStatus === 2 ? "否" : "—");
    const bind = num(b.accommodationFee) + num(b.vehicleRental);
    const bindTip = `住宿费用 ${money(b.accommodationFee)} ＋ 车辆租金 ${money(b.vehicleRental)}`;
    return {
      billId: String(b.settleNum || ""), teamId: normId(b.teamId),
      team: String(b.teamName || ""), riderId, riderName: String(b.knightName || ""),
      scheme: String(b.baseRuleName || ""),
      inOrders: num(b.scheduleOrderCount), outOrders: num(b.noScheduleOrderCount),
      takeSep: sep.take, giveSep: sep.give,
      total: num(b.income), prepay: num(b.prepaymentBonus), bind,
      onJob, entry: shortTime(st && st.entryTime), leave: shortTime(st && st.leaveTime),
      resign: "", resignText: "—", resignState: "",
      thirdYes: !!hh, thirdName: hh || "",
      // 展示用
      inOrdersText: int(b.scheduleOrderCount), outOrdersText: int(b.noScheduleOrderCount),
      takeSepText: int(sep.take), giveSepText: int(sep.give),
      totalText: money(b.income), prepayText: money(b.prepaymentBonus), bindText: money(bind),
      onJobHtml: onJob === "是" ? '<i class="mk yes">是</i>'
        : onJob === "否" ? '<i class="mk no">否</i>' : '<i class="mk na">—</i>',
      thirdHtml: hh
        ? `<i class="mk third" title="${esc(hh)}">是</i>`
        : '<i class="mk na">否</i>',
      bindTip, staffFound: !!st,
      thirdYesRaw: hh ? "是" : "否",
      bad: 0, runDays: 0, firstRun: "", lgt: 0, complain: 0, negative: 0, early: 0, claim: 0, high: 0
    };
  });
}

// ---------------------------------------------------------------- 异步补列
// 没取到数据时显示「—」而不是 0，避免被误读成「确实没有异常」。
function attachDetail(rows) {
  for (const r of rows) {
    // 同一骑手跨站时按「骑手 id + 站点 id」取各自的数据，不串站、不重复计数
    const rid = r.riderId, tid = r.teamId;
    r.bad = pairGet(state.attBad, rid, tid) || 0;
    r.badText = state.pendingAtt ? "…" : (state.attReady ? int(r.bad) : "—");
    // 首跑时间只给本月入职骑手：入职日期起第一个「全天」完单 > 0 的日期
    const isNew = /^\d{4}-\d{2}-\d{2}/.test(r.entry) && r.entry.slice(0, 7) === state.month;
    const days = pairGet(state.attRun, rid, tid);
    // v3.58.45：本月跑单天数 = 本月出勤明细里「全天」完单量 > 0 的天数（按骑手id＋站点id 归集）
    r.runDays = days ? days.size : 0;
    r.runDaysText = state.pendingAtt ? "…" : (state.attReady ? int(r.runDays) : "—");
    const first = isNew && days
      ? ([...days].filter((d) => d >= r.entry.slice(0, 10)).sort()[0] || "") : "";
    r.firstRun = first;
    r.firstRunText = state.pendingAtt ? "…" : (isNew ? (first || "—") : "—");
    // v3.58.52：预离职时间 = 期望离职时间，且必须晚于昨天（历史 / 已撤销的不显示）
    const rj = state.resignMap.get(rid);
    r.resign = rj && rj.future ? (rj.expect || "") : "";
    r.resignText = !state.resignReady && state.loading ? "…" : (r.resign || "—");
    r.resignState = rj ? (rj.state || "") : "";
    r.resignTip = rj
      ? `离职申请：期望 ${rj.expect || "—"}｜协议 ${rj.agreement || "—"}｜状态 ${rj.state || "—"}｜发起 ${rj.init || "—"}`
      : "";
    const f = pairGet(state.kpi, rid, tid) || {};
    r.lgt = f.lgt || 0; r.complain = f.complain || 0;
    r.negative = f.negative || 0; r.early = f.early || 0;
    r.claim = f.claim || 0; r.high = f.high || 0;
    const kt = (n) => state.pendingKpi ? "…" : (state.kpiReady ? int(n) : "—");
    r.lgtText = kt(r.lgt); r.complainText = kt(r.complain);
    r.negativeText = kt(r.negative); r.earlyText = kt(r.early);
    r.claimText = kt(r.claim); r.highText = kt(r.high);
  }
  return rows;
}

/* ================================================================ v3.54.0
 * 子模块「三方人资监控」：以招募缺口管理 → 线索结果明细里带
 * headHunterCompanyName 的骑手为主表，左连人资名单 / 本月出勤 / 考核运单明细。
 * 全部数据都来自运力模块已经取到的五份数据，切子模块零额外请求。
 *
 * 真机口径（2026-11：139 条线索 / 114 名去重骑手 / 3 家人资商）：
 *   - v3.57.4：主表一行 = 一个结算批次（骑手 × effectiveMonth），同一骑手多个
 *     结算月显示多行，结算金额取该批次自己的金额；人数类汇总仍按骑手去重。
 *   - effectiveRetentionDays（有效留存天数）= 达标天数
 *   - finishOrderNum（结算完单量）        = 达标单量
 *   - level（结算档位）只在 effectiveRetentionDays >= 16 时出现 → 结算达标门槛 16 天
 *   - settlementInfo / attributionStateDesc / finalSettlementAmount = 结算状态与金额
 *   - resultTeam / resultTeamName = 归属站点，可直接与「骑手id＋站点id」明细对齐
 * 「结算剩余达标天数」= max(0, 结算标准 − 达标天数)；已出结算档位 / 已结算完成 /
 * 达标天数已过门槛的显示「已达标 / 已结算」。结算标准默认 16 天、可在工具条修改。
 */
const HR_LS = "wb_wf_hr_target_v1";
const HR_TARGET_DEFAULT = 16;
const HR_TARGET_MIN = 1, HR_TARGET_MAX = 90;
const HR_NEAR_DAYS = 5;          // v3.55.0：概览卡片「差 ≤5 天」，与琥珀高亮同阈值
const HR_CARDS = [
  { k: "all", h: "三方骑手", cls: "" },
  { k: "onJob", h: "在职", cls: "ok" },
  { k: "reached", h: "已达标 / 已结算", cls: "ok" },
  { k: "pending", h: "未达标", cls: "warn" },
  { k: "near5", h: `差 ≤${HR_NEAR_DAYS} 天`, cls: "warn" },
  { k: "leftPending", h: "离职未达标", cls: "risk" },
  { k: "hasOrders", h: "达标单量合计", cls: "" },
  { k: "hasBad", h: "本月异常合计", cls: "" }
];
/* v3.57.0：结算预警 —— 重点是「达到结算标准前后不要走」。
 * 风险优先级从高到低，一行只打一个主预警：
 *   结算后 ≤7 天离职 > 结算后离职 > 离职未结算
 *   > 待确认且有效留存 ≥7 天 > 已达标未结算 > 在职且差额 ≤5 天。
 * 已结算 = 归因状态「成功」或「结算完成」，且结算金额 > 0；
 * 待结算 = 归因状态「待确认」。状态「成功」但金额为 0 的按未结算处理。
 * 只有真正已结算的离职才算「结算后离职」；其余已离职未结算的统一归到
 * 「离职未结算」，绝不混算。 */
const HR_SETTLED_STATES = ["成功", "结算完成"];
const HR_PENDING_STATE = "待确认";
const HR_SETTLED_RE = /^(成功|结算完成)$/;
const HR_PENDING_RE = /待确认|待结算/;
const HR_PENDING_MIN_DAYS = 7;      // 待确认且有效留存 ≥7 天开始按单价预估成本
const HR_PRICE_LS = "wb_wf_hr_price_v1";
const HR_PRICE_DEFAULT = 2500;      // 待结算每人单价（元），可在「待结算单价」里改
const HR_PRICE_MIN = 1, HR_PRICE_MAX = 100000;
const HR_RISK_ORDER = ["postLeave7", "postLeave", "leftUnsettled", "pending7", "reachedOn", "near5"];
const HR_RISK_META = {
  postLeave7: { h: "结算后≤7天离职", cls: "risk" },
  postLeave: { h: "结算后离职", cls: "risk" },
  leftUnsettled: { h: "离职未结算", cls: "risk" },
  pending7: { h: "待结算达标", cls: "warn" },
  reachedOn: { h: "已达标未结算", cls: "warn" },
  near5: { h: "即将达标", cls: "warn" }
};
const HR_RISK_CARDS = [
  { k: "__any", h: "预警总数", cls: "risk" },
  { k: "pending7", h: "待结算达标", cls: "warn" },
  { k: "leftUnsettled", h: "离职未结算", cls: "risk" },
  { k: "reachedOn", h: "已达标未结算", cls: "warn" },
  { k: "near5", h: "在职差≤5天", cls: "warn" },
  { k: "postLeave7", h: "结算后≤7天离职", cls: "risk" },
  { k: "postLeave", h: "结算后离职（累计）", cls: "risk" }
];
const HR_COLS = [
  { h: "人资商", k: "company", csv: "company", cls: "h-company" },
  { h: "站点", k: "team", csv: "team", cls: "h-site" },
  { h: "骑手 / id", k: "riderHtml", csv: "riderCsv", cls: "h-rider", html: true },
  { h: "是否在职", k: "onJobHtml", csv: "onJob", cls: "", html: true },
  { h: "结算剩余达标天数", k: "remainText", csv: "remain", cls: "h-remain" },
  { h: "结算预警", k: "riskHtml", csv: "riskText", cls: "h-risk", html: true },
  { h: "结算金额", k: "settleAmountText", csv: "settleAmount", cls: "h-money" },
  { h: "结算月", k: "settleMonthText", csv: "settleMonth", cls: "h-ts" },
  { h: "入职时间", k: "entry", csv: "entry", cls: "h-ts" },
  { h: "离职时间", k: "leave", csv: "leave", cls: "h-ts" },
  { h: "首跑时间", k: "firstRun", csv: "firstRun", cls: "h-ts" },
  { h: "达标天数", k: "effDaysText", csv: "effDays", cls: "h-num" },
  { h: "达标单量", k: "finishText", csv: "finishOrders", cls: "h-num" },
  { h: "T-3单量", k: "t3Text", csv: "t3", cls: "h-num h-day" },
  { h: "T-2单量", k: "t2Text", csv: "t2", cls: "h-num h-day" },
  { h: "T-1单量", k: "t1Text", csv: "t1", cls: "h-num h-day" },
  { h: "本月班次异常数", k: "badText", csv: "bad", cls: "h-num" },
  { h: "物流责", k: "lgtText", csv: "lgt", cls: "h-num" },
  { h: "投诉", k: "complainText", csv: "complain", cls: "h-num" },
  { h: "差评", k: "negativeText", csv: "negative", cls: "h-num" },
  { h: "提前点", k: "earlyText", csv: "early", cls: "h-num" }
];
const HR_NUM_CSV = new Set(["remain", "effDays", "finishOrders", "t3", "t2", "t1",
  "bad", "lgt", "complain", "negative", "early", "settleAmount"]);

function loadHrTarget() {
  try {
    const n = Number(localStorage.getItem(HR_LS));
    if (Number.isFinite(n) && n >= HR_TARGET_MIN && n <= HR_TARGET_MAX) return Math.round(n);
  } catch (e) { /* 偏好损坏则用默认 */ }
  return HR_TARGET_DEFAULT;
}
function saveHrTarget(n) {
  try { localStorage.setItem(HR_LS, String(n)); } catch (e) { /* 配额不足不影响出表 */ }
}
function loadHrPrice() {
  try {
    const n = Number(localStorage.getItem(HR_PRICE_LS));
    if (Number.isFinite(n) && n >= HR_PRICE_MIN && n <= HR_PRICE_MAX) return Math.round(n);
  } catch (e) { /* 偏好损坏则用默认 */ }
  return HR_PRICE_DEFAULT;
}
function saveHrPrice(n) {
  try { localStorage.setItem(HR_PRICE_LS, String(n)); } catch (e) { /* ignore */ }
}
function hrPrice() {
  const n = num(state.hr.price);
  return Number.isFinite(n) && n > 0 ? n : HR_PRICE_DEFAULT;
}
/** 把任意时间值（"YYYY-MM-DD HH:mm:ss" / 毫秒或秒时间戳）收敛成 YYYY-MM-DD。 */
function hrYmd(v) {
  const t = hrTime(v);
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(t);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : "";
}
/** 结算日期：优先 settlementInfo 里带 date/time/day 的字段，
 *  取不到就退回「结算月份的最后一天」，避免结算后离职天数整列空着。 */
function hrSettleYmd(si, c) {
  for (const k of Object.keys(si || {})) {
    if (!/date|time|day/i.test(k)) continue;
    const y = hrYmd(si[k]);
    if (y) return y;
  }
  const m = /^(\d{4})(\d{2})$/.exec(String((c && c.effectiveMonth) || ""));
  if (!m) return "";
  const y = Number(m[1]), mo = Number(m[2]);
  const last = new Date(y, mo, 0);
  return ymdOf(last);
}
/** 两个 YYYY-MM-DD 相差的自然日（b - a），任一非法返回 null。 */
function hrDayDiff(a, b) {
  const da = parseYmd(a), db = parseYmd(b);
  if (!da || !db) return null;
  return Math.round((db - da) / 86400000);
}
/** settlementInfo 是 JSON 字符串，解析失败按空对象处理，绝不让整张表挂掉。 */
function hrSettlement(c) {
  try { return JSON.parse(String((c && c.settlementInfo) || "{}")) || {}; }
  catch (e) { return {}; }
}
/** 同一骑手可能横跨多个结算批次（真机 22 人）。
 *  v3.57.4：一个批次一行 —— 按「骑手 id + 结算月」去重，保留同月最新一条线索，
 *  不同结算月各占一行，结算金额取该批次自己的 finalSettlementAmount。 */
function hrClueRank(c) { return num(c && c.effectiveMonth) * 1e9 + num(c && c.id); }
function hrClueBatchKey(c) {
  return normId(c && c.knightId) + "|" + String((c && c.effectiveMonth) || "");
}
function hrClueRows() {
  const by = new Map();
  for (const c of state.clueList || []) {
    const hh = String((c && c.headHunterCompanyName) || "").trim();
    const rid = normId(c && c.knightId);
    if (!hh || !rid) continue;
    const key = hrClueBatchKey(c);
    const prev = by.get(key);
    if (!prev || hrClueRank(c) > hrClueRank(prev)) by.set(key, c);
  }
  return [...by.values()];
}
/** 结算月 202610 → 2026-10；取不到原样返回。 */
function hrMonthText(v) {
  const m = /^(\d{4})(\d{2})$/.exec(String(v || "").trim());
  return m ? `${m[1]}-${m[2]}` : (v == null || v === "" ? "—" : String(v));
}
/** 人资名单 / 线索里的时间既有 "YYYY-MM-DD HH:mm:ss" 也有毫秒时间戳。 */
function hrTime(v) {
  if (v == null || String(v).trim() === "") return "—";
  const s = String(v).trim();
  if (/^\d{10,13}$/.test(s)) {
    const n = Number(s), d = new Date(n < 1e11 ? n * 1000 : n);
    if (!isNaN(d.getTime())) {
      const p = (x) => String(x).padStart(2, "0");
      return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} `
        + `${p(d.getHours())}:${p(d.getMinutes())}`;
    }
  }
  return shortTime(s);
}
/** v3.55.0：T-3 / T-2 / T-1 的基准日 —— 当月取今天，历史月取该月最后一天。
 *  T-1/T-2/T-3 分别是基准日往前 1/2/3 个自然日。
 *  出勤明细是 T+1 / T+2 结算（真机 11-14 只有到 11-12 的数据），若 T-1 整天没数据，
 *  就把「最近一个已结算日」当作 T-1，往前顺推 T-2 / T-3，避免整列恒为 0。
 *  实际日期会显示在表头 title 与概览说明里，口径不藏着。 */
function hrBaseDay() {
  const b = monthBounds(state.month);
  const d = state.month === curMonth() ? new Date() : new Date(b.y, b.m - 1, b.maxDay);
  const p = (n) => String(n).padStart(2, "0");
  const ymd = (x) => `${x.getFullYear()}-${p(x.getMonth() + 1)}-${p(x.getDate())}`;
  const shift = (from, n) => ymd(new Date(from.getFullYear(), from.getMonth(), from.getDate() - n));
  const base = ymd(d);
  const stdT1 = shift(d, 1), stdT2 = shift(d, 2), stdT3 = shift(d, 3);
  let dataDay = "";
  for (const r of state.attRows || []) {
    if (r && r.per === "全天" && r.day && r.day > dataDay) dataDay = r.day;
  }
  const shifted = !!dataDay && dataDay < stdT1;
  if (shifted) {
    const dd = new Date(dataDay + "T00:00:00");
    return { base, t1: ymd(dd), t2: shift(dd, 1), t3: shift(dd, 2),
      dataDay, shifted: true, stdT1 };
  }
  return { base, t1: stdT1, t2: stdT2, t3: stdT3, dataDay, shifted: false, stdT1 };
}
/** 本月出勤明细原始行里「全天」行的完单量，按「骑手id＋站点id＋日期」聚合。
 *  同一键出现多行时取最大值（不重复累加），没有记录就是当天 0 单。 */
function hrDayOrderMap() {
  const m = new Map();
  for (const r of state.attRows || []) {
    if (!r || r.per !== "全天" || !r.day) continue;
    const key = pairKey(r.rid, r.teamId) + "|" + r.day;
    const v = num(r.orders);
    if (!m.has(key) || m.get(key) < v) m.set(key, v);
  }
  return m;
}
function hrDayOrder(map, rid, keys, day) {
  for (const k of keys) {
    const v = map.get(pairKey(rid, k) + "|" + day);
    if (v !== undefined) return v;
  }
  return undefined;
}
/** 按多个候选站点 id 依次查「骑手id＋站点id」明细（归属站点 → 账单站点）。 */
function hrPick(map, rid, keys, dflt) {
  for (const k of keys) {
    const v = pairGet(map, rid, k);
    if (v !== undefined) return v;
  }
  return dflt;
}
/** 结算状态串：线索自己的优先，其次 settlementInfo 里的同义字段。 */
function hrSettleStateOf(c, si) {
  return String((c && c.attributionStateDesc)
    || (si && si.attributionStateDesc) || (si && si.attributionState) || "").trim();
}
/** 是否已经结算达标：过了门槛 / 系统已出档位 / 已结算完成且有金额。
 *  v3.57.6：归因状态「成功 / 结算完成」= 账单已确认，若金额为 0 则确认不达标，
 *  不再拿达标天数或档位反推「已达标」。 */
function hrReached(c, effDays, target, si) {
  const amount = num(c.finalSettlementAmount != null
    ? c.finalSettlementAmount : si.finalSettlementAmount);
  const state = hrSettleStateOf(c, si);
  const pending = HR_PENDING_RE.test(state);
  const finalized = !pending && HR_SETTLED_RE.test(state);
  if (finalized) return amount > 0;
  return effDays >= target || c.level != null
    || (String(c.attributionStateDesc || "").trim() === "结算完成" && amount > 0);
}
function hrBuildRows() {
  const target = state.hr.target;
  const days = hrBaseDay();
  const dayOrders = hrDayOrderMap();
  const billByRider = new Map();
  for (const r of state.rows || []) if (!billByRider.has(r.riderId)) billByRider.set(r.riderId, r);
  const staff = state.staff || new Map();
  const out = [];
  for (const c of hrClueRows()) {
    const rid = normId(c.knightId);
    const si = hrSettlement(c);
    const st = staff.get(rid);
    const bill = billByRider.get(rid);
    const company = String(c.headHunterCompanyName || "").trim();
    const team = String(c.resultTeamName || c.entryTeamName || c.pushingTeamName || "").trim()
      || (bill ? bill.team : "");
    const teamId = normId(c.resultTeam || c.entryTeam || c.pushingTeam || "");
    const keys = [...new Set([teamId, bill ? bill.teamId : "", ANY_SITE].filter(Boolean))];
    const riderName = String(c.riderName || (bill && bill.riderName) || "").trim();
    const workStatus = st ? num(st.workStatus) : null;
    const onJob = workStatus === 1 ? "是" : (workStatus === 2 ? "否" : "—");
    const effDays = num(c.effectiveRetentionDays);
    const finishOrders = num(c.finishOrderNum);
    const settleState = hrSettleStateOf(c, si);
    const settleAmountRaw = c.finalSettlementAmount != null
      ? c.finalSettlementAmount : si.finalSettlementAmount;
    const settleAmount = num(settleAmountRaw);
    // 待确认优先；「成功 / 结算完成」且金额 >0 才算真正已结算。
    // 真机上大量归因状态「成功」但金额 ¥0 的骑手其实还没结算，不能算结算后离职。
    const pending = HR_PENDING_RE.test(settleState);
    const settledState = !pending && HR_SETTLED_RE.test(settleState);
    const settled = settledState && settleAmount > 0;
    // v3.57.6：账单已确认（成功 / 结算完成）但金额 0 → 确认不达标
    const notQualified = settledState && !settled;
    const isLeft = onJob === "否" || (onJob !== "是" && !!leaveYmd);
    const reached = hrReached(c, effDays, target, si);
    const remain = reached ? 0 : Math.max(0, target - effDays);
    const entryYmd = hrYmd(st && st.entryTime != null ? st.entryTime : c.entryTime);
    const leaveYmd = hrYmd(st && st.leaveTime != null ? st.leaveTime : c.leaveTime);
    const settleYmd = hrSettleYmd(si, c);
    const postSettleDays = (settled && leaveYmd && settleYmd)
      ? hrDayDiff(settleYmd, leaveYmd) : null;
    // 严格口径：只有「真正已结算（状态成功/结算完成且金额>0）且已离职」才算结算后离职
    const postLeave = settled && isLeft;
    const postLeave7 = postLeave && postSettleDays != null && postSettleDays <= 7;
    const leftUnsettled = isLeft && !settled;
    // 结算预警：一行只给一个最需要跟的主状态，优先级见 HR_RISK_ORDER
    let riskKey = "";
    if (postLeave) {
      riskKey = postLeave7 ? "postLeave7" : "postLeave";
    } else if (leftUnsettled) {
      riskKey = "leftUnsettled";
    } else if (pending && effDays >= HR_PENDING_MIN_DAYS) {
      riskKey = "pending7";
    } else if (onJob === "是" && !settled && reached) {
      riskKey = "reachedOn";
    } else if (onJob === "是" && !notQualified && !reached && remain <= HR_NEAR_DAYS) {
      riskKey = "near5";
    }
    const riskMeta = HR_RISK_META[riskKey];
    const riskRank = riskKey ? HR_RISK_ORDER.indexOf(riskKey) + 1 : 99;
    const riskText = riskKey === "near5" ? `即将达标（差 ${remain} 天）`
      : (riskMeta ? riskMeta.h : "—");
    const riskHtml = riskKey
      ? `<i class="mk ${riskMeta.cls}">${esc(riskText)}</i>`
      : '<i class="mk na">—</i>';
    const riskTip = riskKey
      ? (riskKey === "postLeave7" || riskKey === "postLeave"
        ? `已结算后离职：结算 ${settleYmd || "—"}，离职 ${leaveYmd || "—"}`
          + (postSettleDays != null ? `（结算后 ${postSettleDays} 天）` : "")
          + `；归因状态 ${settleState || "—"}，金额 ¥${settleAmount}`
        : riskKey === "leftUnsettled"
          ? `归因状态 ${settleState || "—"}${notQualified ? "（账单已确认、不达标）" : ""}`
            + `，结算金额 ¥0，未真正结算但已离职，不能算结算后离职；有效留存 ${effDays} 天`
        : riskKey === "pending7"
          ? `归因状态待确认且有效留存 ${effDays} 天 ≥ ${HR_PENDING_MIN_DAYS} 天，`
            + `按待结算单价预估成本，别在结算前流失`
          : riskKey === "reachedOn"
            ? `有效留存 ${effDays} 天已达标但账单还没确认，离职就白招了`
            : `在职，离结算标准还差 ${remain} 天（≤${HR_NEAR_DAYS} 天）`)
      : "无结算流失风险";

    const runDays = hrPick(state.attRun, rid, keys, null);
    const firstRun = runDays && runDays.size ? [...runDays].sort()[0] : "";
    const bad = num(hrPick(state.attBad, rid, keys, 0));
    const f = hrPick(state.kpi, rid, keys, {}) || {};
    const bt = (n) => state.pendingAtt ? "…" : (state.attReady ? int(n) : "—");
    const kt = (n) => state.pendingKpi ? "…" : (state.kpiReady ? int(n) : "—");
    // v3.55.0：T-3 / T-2 / T-1 单量 = 对应日期「全天」行完单量，未取到出勤明细显示「—」
    const v3 = hrDayOrder(dayOrders, rid, keys, days.t3);
    const v2 = hrDayOrder(dayOrders, rid, keys, days.t2);
    const v1 = hrDayOrder(dayOrders, rid, keys, days.t1);
    const ot = (v) => state.pendingAtt ? "…" : (state.attReady ? int(v || 0) : "—");
    const oc = (v) => state.attReady ? num(v || 0) : "";
    out.push({
      riderId: rid, riderName, riderCsv: `${riderName} (${rid})`,
      riderHtml: `${esc(riderName)}<small>${esc(rid)}</small>`,
      company, team, teamId,
      onJob, onJobHtml: onJob === "是" ? '<i class="mk yes">是</i>'
        : onJob === "否" ? '<i class="mk no">否</i>' : '<i class="mk na">—</i>',
      entry: hrTime(st && st.entryTime != null ? st.entryTime : c.entryTime),
      leave: hrTime(st && st.leaveTime != null ? st.leaveTime : ""),
      firstRun: firstRun || "—",
      effDays, effDaysText: int(effDays),
      finishOrders, finishText: int(finishOrders),
      t3: oc(v3), t3Text: ot(v3), t2: oc(v2), t2Text: ot(v2),
      t1: oc(v1), t1Text: ot(v1),
      bad, badText: bt(bad),
      lgt: num(f.lgt), lgtText: kt(num(f.lgt)),
      complain: num(f.complain), complainText: kt(num(f.complain)),
      negative: num(f.negative), negativeText: kt(num(f.negative)),
      early: num(f.early), earlyText: kt(num(f.early)),
      remain, reached, settleState, settleAmount,
      settleAmountText: settled ? money(settleAmount) : "—",
      settleMonth: String(c.effectiveMonth || ""),
      settleMonthText: hrMonthText(c.effectiveMonth),
      level: c.level == null ? "" : String(c.level),
      // v3.57.0：结算分析 / 预警用原始口径字段
      settled, pending, settledState, notQualified, isLeft, postLeave, postLeave7, leftUnsettled,
      entryYmd, leaveYmd, settleYmd, postSettleDays,
      riskKey, riskText, riskHtml, riskRank, riskTip,
      // v3.57.5：只有真正已结算（金额 > 0）才写「已结算」，金额 0 一律写「已达标」
      // v3.57.6：账单已确认（成功 / 结算完成）且金额 0 → 写「未达标」
      remainText: settled ? "已结算" : notQualified ? "未达标"
        : reached ? "已达标" : int(remain),
      remainCls: reached ? "is-ok" : notQualified ? "is-risk"
        : (onJob === "否" ? "is-risk"
          : (remain <= HR_NEAR_DAYS ? "is-near" : "")),
      remainTip: settled
        ? `已结算：达标天数 ${effDays} 天 ≥ 结算标准 ${target} 天`
          + `（金额 ${money(settleAmount)}，系统状态 ${settleState || "—"}`
          + `，档位 ${c.level == null ? "—" : c.level}）`
        : notQualified
          ? `已确认不达标：系统账单状态 ${settleState || "—"} 已确认，结算金额 ¥0，本月不结算`
            + `（达标天数 ${effDays} 天，档位 ${c.level == null ? "—" : c.level}）`
          : reached
            ? `已达标但未结算：达标天数 ${effDays} 天 ≥ 结算标准 ${target} 天`
              + `（系统状态 ${settleState || "—"}，档位 ${c.level == null ? "—" : c.level}）`
            : `结算标准 ${target} 天 − 已达标 ${effDays} 天 = 还需 ${remain} 天` +
              `（系统状态 ${settleState || "—"}，未结算；门槛可在「结算标准」里修改）`
    });
  }
  return out;
}
/** 默认排序：未达标的按「还差几天」升序（快达标的在最前），已达标沉底。 */
function hrSortVal(r, c) {
  if (c.k === "remainText") return r.reached ? 1e6 : r.remain;
  if (c.k === "riskHtml") return r.riskRank;
  if (c.k === "settleAmountText") return r.settleAmount;
  if (c.k === "onJobHtml") return r.onJob;
  if (c.k === "riderHtml") return r.riderName;
  return r[c.k];
}
function hrCompare(a, b, key, dir) {
  const c = HR_COLS.find((x) => x.k === key) || HR_COLS[0];
  const va = hrSortVal(a, c), vb = hrSortVal(b, c);
  const isNum = HR_NUM_CSV.has(c.csv) || c.k === "remainText";
  const cmp = isNum ? num(va) - num(vb) : COLLATOR.compare(String(va), String(vb));
  if (cmp) return cmp * dir;
  // 并列时：未达标优先 → 剩余天数少的优先 → 达标天数多的优先 → 姓名
  if (a.reached !== b.reached) return a.reached ? 1 : -1;
  if (a.remain !== b.remain) return a.remain - b.remain;
  if (a.effDays !== b.effDays) return b.effDays - a.effDays;
  return COLLATOR.compare(a.riderName, b.riderName);
}
/** 点概览卡片后的快速筛选（v3.55.0）。all 表示清除，再点同一张卡片也清除。 */
function hrCardMatch(r, f) {
  switch (f) {
    case "onJob": return r.onJob === "是";
    case "reached": return !!r.reached;
    case "pending": return !r.reached;
    case "near5": return !r.reached && !r.notQualified && r.remain <= HR_NEAR_DAYS;
    case "leftPending": return !r.reached && r.onJob === "否";
    case "hasOrders": return num(r.finishOrders) > 0;
    case "hasBad": return num(r.bad) > 0;
    default: return true;
  }
}
/** v3.57.0：结算预警卡片筛选。postLeave 是累计口径（含 ≤7 天离职）。 */
function hrRiskMatch(r, f) {
  if (!f) return true;
  if (f === "__any") return !!r.riskKey;
  if (f === "postLeave") return r.riskKey === "postLeave" || r.riskKey === "postLeave7";
  return r.riskKey === f;
}/** 单元格纯文本值：列筛选候选值、筛选比较、导出口径共用。 */
function hrCellText(r, c) {
  if (!r || !c) return "";
  if (c.k === "onJobHtml") return r.onJob || "—";
  if (c.k === "riderHtml") return r.riderName || "";
  if (c.k === "riskHtml") return r.riskText || "—";
  const v = r[c.k];
  return v == null ? "" : String(v);
}
function hrActiveFilterCount() {
  return Object.keys(state.hr.colFilters || {}).length;
}
/** 工具条筛选（人资商 / 结算状态 / 站点 / 搜索 / 卡片）＋ 列筛选。
 *  exceptKey：算某列筛选候选值时排除该列自身，做法同 Excel。 */
function hrVisibleRows(opts) {
  const q = String(state.query || "").trim().toLowerCase();
  const site = String(state.site || "");
  const h = state.hr;
  const skipCard = !!(opts && opts.skipCard);
  const skipRisk = !!(opts && opts.skipRisk);
  const exceptKey = (opts && opts.exceptKey) || "";
  const colFilters = Object.entries(h.colFilters || {})
    .filter(([k, set]) => set && set.size && k !== exceptKey);
  const rows = (h.rows || []).filter((r) => {
    if (h.company && r.company !== h.company) return false;
    if (h.status && r.settleState !== h.status) return false;
    if (h.pendingOnly && r.reached) return false;
    if (site && r.team !== site) return false;
    if (q && !`${r.riderName} ${r.riderId} ${r.team} ${r.company} ${r.settleState}`
      .toLowerCase().includes(q)) return false;
    if (!skipCard && h.cardFilter && !hrCardMatch(r, h.cardFilter)) return false;
    if (!skipRisk && h.riskFilter && !hrRiskMatch(r, h.riskFilter)) return false;
    for (const [k, set] of colFilters) {
      const c = HR_COLS.find((x) => x.k === k);
      if (!c) continue;
      if (!set.has(hrCellText(r, c))) return false;
    }
    return true;
  });
  if (h.sort.key && h.sort.dir) rows.sort((a, b) => hrCompare(a, b, h.sort.key, h.sort.dir));
  return rows;
}
/** 某列筛选取值及出现次数；数值列按数值排，空值恒排最后。 */
function hrColValues(key) {
  const c = HR_COLS.find((x) => x.k === key);
  if (!c) return [];
  const m = new Map();
  for (const r of hrVisibleRows({ exceptKey: key })) {
    const v = hrCellText(r, c);
    m.set(v, (m.get(v) || 0) + 1);
  }
  const emptyLast = (v) => EMPTY_CELL.has(String(v).trim()) ? 1 : 0;
  const numeric = HR_NUM_CSV.has(c.csv) || c.k === "remainText";
  const numOf = (v) => {
    const s = String(v).replace(/[^\d.-]/g, "");
    return s === "" ? null : Number(s);
  };
  return [...m].sort((a, b) => {
    if (emptyLast(a[0]) !== emptyLast(b[0])) return emptyLast(a[0]) - emptyLast(b[0]);
    if (!numeric) return COLLATOR.compare(a[0], b[0]);
    const na = numOf(a[0]), nb = numOf(b[0]);
    // 「已达标 / 已结算」这类非数值状态排在数字之后，避免混在 0 天附近
    if (na === null && nb === null) return COLLATOR.compare(a[0], b[0]);
    if (na === null) return 1;
    if (nb === null) return -1;
    return na - nb;
  });
}
function hrSetCardFilter(f) {
  const h = state.hr;
  h.cardFilter = (!f || f === "all" || h.cardFilter === f) ? "" : f;
  renderHr();
}
function renderHrCompanyOptions() {
  const sel = $("hr-company");
  if (!sel) return;
  // 以 state 为准、DOM 兜底：避免筛选状态与下拉未同步时被重建逻辑清掉
  const keep = state.hr.company || sel.value;
  const list = [...new Set((state.hr.rows || []).map((r) => r.company).filter(Boolean))]
    .sort((a, b) => COLLATOR.compare(a, b));
  sel.innerHTML = '<option value="">人资商：全部</option>'
    + list.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join("");
  sel.value = list.includes(keep) ? keep : "";
  state.hr.company = sel.value;
}
function renderHrSummary(base, visible) {
  const rows = base || [];
  const all = state.hr.rows || [];
  // v3.57.4：一行 = 一个结算批次，概览卡片按「骑手」去重计数，避免多批次骑手被算两次
  const uniq = (list) => {
    const m = new Map();
    for (const r of list) if (!m.has(r.riderId)) m.set(r.riderId, r);
    return [...m.values()];
  };
  const riders = uniq(rows);
  const on = riders.filter((r) => r.onJob === "是").length;
  const reached = riders.filter((r) => r.reached).length;
  const pending = riders.length - reached;
  const near = riders.filter((r) => !r.reached && !r.notQualified && r.remain <= HR_NEAR_DAYS).length;
  const leftPending = riders.filter((r) => !r.reached && r.onJob === "否").length;
  const sum = (k) => riders.reduce((a, r) => a + num(r[k]), 0);
  const values = {
    all: int(riders.length), onJob: int(on), reached: int(reached), pending: int(pending),
    near5: int(near), leftPending: int(leftPending),
    hasOrders: int(sum("finishOrders")), hasBad: int(sum("bad"))
  };
  const cur = state.hr.cardFilter || "all";
  $("hr-summary").innerHTML = HR_CARDS.map((c) =>
    `<button type="button" class="wf-card hr-card ${c.cls}${cur === c.k ? " active" : ""}"`
    + ` data-hr-card="${c.k}" title="点击按「${esc(c.h)}」筛选，再点一次取消">`
    + `<span class="k">${esc(c.h)}</span><span class="v">${esc(values[c.k])}</span></button>`).join("");
  const companies = new Set(all.map((r) => r.company).filter(Boolean)).size;
  const days = hrBaseDay();
  const bits = [
    `共 <b>${int(uniq(all).length)}</b> 名三方人资骑手 / <b>${int(all.length)}</b> 条结算批次（${int(companies)} 家人资商），当前筛选显示 <b>${int(uniq(visible || rows).length)}</b> 名 / <b>${int((visible || rows).length)}</b> 条`,
    `结算达标门槛 <b>${int(state.hr.target)}</b> 天`,
    `T-3 / T-2 / T-1 实际日期 ${days.t3} / ${days.t2} / ${days.t1}`
      + (days.shifted ? "（出勤明细结算滞后，已按最近有数据日回退）" : "")
  ];
  if (state.hr.cardFilter) {
    const card = HR_CARDS.find((c) => c.k === state.hr.cardFilter);
    bits.push(`卡片筛选 <b>${esc(card ? card.h : state.hr.cardFilter)}</b>（再点该卡片取消）`);
  }
  if (state.hr.riskFilter) {
    const card = HR_RISK_CARDS.find((c) => c.k === state.hr.riskFilter);
    bits.push(`预警筛选 <b>${esc(card ? card.h : state.hr.riskFilter)}</b>（再点该卡片取消）`);
  }
  const activeCols = Object.keys(state.hr.colFilters || {});
  if (activeCols.length) {
    const names = activeCols.map((k) => {
      const c = HR_COLS.find((x) => x.k === k);
      return c ? c.h : k;
    });
    bits.push(`列筛选 <b>${int(activeCols.length)}</b> 列（${esc(names.join("、"))}，可点表头 ▾ 调整）`);
  }
  if (!state.attReady) bits.push("本月出勤明细未取到，班次异常数 / 首跑时间 / T-1~T-3 显示「—」");
  if (!state.kpiReady) bits.push("考核运单明细未取到，6 类坏单显示「—」");
  $("hr-note").innerHTML = bits.join("　·　");
}
/** v3.57.0：结算预警卡片。数字基于「工具条筛选后、不含卡片 / 预警筛选」的集合，
 *  这样点某张预警卡片后其它卡片数字不会跳。 */
function hrSetRiskFilter(f) {
  const h = state.hr;
  h.riskFilter = (!f || h.riskFilter === f) ? "" : f;
  renderHr();
}
function renderHrRisk(base) {
  const box = $("hr-risk");
  if (!box) return;
  const rows = base || [];
  const cur = state.hr.riskFilter || "";
  // v3.57.4：按骑手去重计数，同一骑手多个结算批次只算 1 人
  const count = (k) => {
    const set = new Set();
    for (const r of rows) if (hrRiskMatch(r, k)) set.add(r.riderId);
    return set.size;
  };
  box.innerHTML = HR_RISK_CARDS.map((c) =>
    `<button type="button" class="wf-card hr-card ${c.cls}${cur === c.k ? " active" : ""}"`
    + ` data-hr-risk="${c.k}" title="点击按「${esc(c.h)}」筛选，再点一次取消">`
    + `<span class="k">${esc(c.h)}</span><span class="v">${esc(int(count(c.k)))}</span></button>`).join("");
}
/** v3.57.0：按人资商结算分析。
 *  已结算 = 归因状态「成功 / 结算完成」且结算金额 > 0；待结算 = 归因状态「待确认」。
 *  已结算单均成本 = 已结算金额 ÷（已结算骑手总单量 + 未结算且已离职骑手单量）
 *  待结算单均成本 =（待确认且有效留存 ≥7 天人数 × 待结算单价）÷ 待确认骑手总单量 */
const HR_AN_COLS = [
  { h: "人资商", k: "company", cls: "h-company" },
  { h: "推荐", k: "rec", cls: "h-num", tip: "线索结果明细里该人资商的推荐记录数（同一骑手多批次会重复计）" },
  { h: "入职", k: "join", cls: "h-num", tip: "去重骑手里有入职时间的人数" },
  { h: "离职", k: "left", cls: "h-num", tip: "成员管理里 workStatus=2（离职）的去重骑手数" },
  { h: "在职", k: "onJob", cls: "h-num", tip: "成员管理里 workStatus=1（在职）的去重骑手数" },
  { h: "离职率", k: "leaveRate", cls: "h-num", tip: "离职 ÷ 入职" },
  { h: "已结算人数", k: "settledCount", cls: "h-num", tip: "任一批次归因状态 = 成功 / 结算完成且金额 > 0 的去重骑手数" },
  { h: "结算金额", k: "settleAmount", cls: "h-money", tip: "所有已结算批次 finalSettlementAmount 合计（同一骑手多个结算月全部计入）" },
  { h: "总订单量", k: "orders", cls: "h-num", tip: "所有结算批次 finishOrderNum 合计（含已结算 + 未结算）" },
  { h: "单均招募成本", k: "avgCost", cls: "h-money", tip: "结算金额 ÷ 总订单量" },
  { h: "已结算单均成本", k: "settledCost", cls: "h-money", tip: "结算金额 ÷（已结算骑手总单量 + 未结算且已离职骑手单量）" },
  { h: "待确认人数", k: "pendingCount", cls: "h-num", tip: "归因状态 = 待确认" },
  { h: "待确认≥7天", k: "pending7", cls: "h-num", tip: `待确认且有效留存天数 ≥ ${HR_PENDING_MIN_DAYS} 的人数` },
  { h: "待确认订单", k: "pendingOrders", cls: "h-num", tip: "归因状态 = 待确认骑手的 finishOrderNum 合计" },
  { h: "待结算预估", k: "pendingEstimate", cls: "h-money", tip: "待确认且有效留存 ≥7 天人数 × 待结算单价" },
  { h: "待结算单均成本", k: "pendingCost", cls: "h-money", tip: "（待确认≥7天人数 × 待结算单价）÷ 待确认订单" },
  { h: "结算后离职", k: "postLeave", cls: "h-num h-risk-num", tip: "真正已结算（成功 / 结算完成且金额 > 0）且已离职的骑手数（含 ≤7 天离职）；待确认或金额 ¥0 的离职不计入" },
  { h: "其中≤7天", k: "postLeave7", cls: "h-num h-risk-num", tip: "已结算后 7 天内离职的骑手数" },
  { h: "离职未结算", k: "leftUnsettled", cls: "h-num h-risk-num", tip: "已离职但没真正结算（待确认，或状态成功但金额为 0）的骑手数；不计入结算后离职" },
  { h: "已达标未结算", k: "reachedOn", cls: "h-num", tip: "未出结算结果的在职骑手（已达标但账单还没确认），最需要盯" }
];
const HR_AN_MONEY = new Set(["settleAmount", "avgCost", "settledCost", "pendingEstimate", "pendingCost"]);
function hrCompanyStats() {
  const rows = state.hr.rows || [];
  const recBy = new Map();
  const seenRec = new Set();
  for (const c of state.clueList || []) {
    const hh = String((c && c.headHunterCompanyName) || "").trim();
    const rid = normId(c && c.knightId);
    if (!hh || !rid) continue;
    // v3.57.4：按「骑手 + 结算月」去重，与主表的批次数保持一致
    const key = hh + "|" + hrClueBatchKey(c);
    if (seenRec.has(key)) continue;
    seenRec.add(key);
    recBy.set(hh, (recBy.get(hh) || 0) + 1);
  }
  const blank = (name) => ({ company: name, rec: 0, join: 0, left: 0, onJob: 0,
    settledCount: 0, settleAmount: 0, orders: 0, settledOrders: 0, leftUnsettledOrders: 0,
    pendingCount: 0, pending7: 0, pendingOrders: 0, postLeave: 0, postLeave7: 0,
    leftUnsettled: 0, reachedOn: 0 });
  const by = new Map();
  for (const [name, n] of recBy) { const m = blank(name); m.rec = n; by.set(name, m); }
  // v3.57.4：主表一行 = 一个结算批次，人数类指标按「骑手」去重；金额 / 订单按批次累加
  const sets = new Map();
  const setsOf = (name) => {
    if (!sets.has(name)) sets.set(name, {
      join: new Set(), left: new Set(), onJob: new Set(), settled: new Set(),
      pending: new Set(), pending7: new Set(), postLeave: new Set(),
      postLeave7: new Set(), leftUnsettled: new Set(), reachedOn: new Set()
    });
    return sets.get(name);
  };
  for (const r of rows) {
    const name = r.company || "（未填人资商）";
    if (!by.has(name)) by.set(name, blank(name));
    const m = by.get(name);
    const s = setsOf(name);
    const rid = r.riderId;
    if (r.entryYmd) s.join.add(rid);
    if (r.isLeft) s.left.add(rid);
    if (r.onJob === "是") s.onJob.add(rid);
    m.orders += num(r.finishOrders);
    if (r.settled) {
      s.settled.add(rid);
      m.settleAmount += num(r.settleAmount);
      m.settledOrders += num(r.finishOrders);
    }
    if (!r.settled && r.isLeft) m.leftUnsettledOrders += num(r.finishOrders);
    if (r.pending) {
      s.pending.add(rid);
      m.pendingOrders += num(r.finishOrders);
      if (num(r.effDays) >= HR_PENDING_MIN_DAYS) s.pending7.add(rid);
    }
    // 严格按「已结算 且 已离职」统计；待确认离职单独计数，绝不并入结算后离职
    if (r.postLeave) s.postLeave.add(rid);
    if (r.postLeave7) s.postLeave7.add(rid);
    if (r.leftUnsettled) s.leftUnsettled.add(rid);
    if (r.riskKey === "reachedOn") s.reachedOn.add(rid);
  }
  for (const m of by.values()) {
    const s = setsOf(m.company);
    m.join = s.join.size;
    m.left = s.left.size;
    m.onJob = s.onJob.size;
    m.settledCount = s.settled.size;
    m.pendingCount = s.pending.size;
    m.pending7 = s.pending7.size;
    m.postLeave = s.postLeave.size;
    m.postLeave7 = s.postLeave7.size;
    m.leftUnsettled = s.leftUnsettled.size;
    m.reachedOn = s.reachedOn.size;
  }
  const price = hrPrice();
  for (const m of by.values()) {
    m.settledCost = m.settledCount > 0 && (m.settledOrders + m.leftUnsettledOrders) > 0
      ? m.settleAmount / (m.settledOrders + m.leftUnsettledOrders) : null;
    m.pendingEstimate = m.pending7 * price;
    m.pendingCost = m.pendingOrders > 0 ? m.pendingEstimate / m.pendingOrders : null;
    m.avgCost = m.settledCount > 0 && m.orders > 0 ? m.settleAmount / m.orders : null;
    m.leaveRate = m.join > 0 ? m.left / m.join : null;
  }
  return [...by.values()].sort((a, b) => b.rec - a.rec || COLLATOR.compare(a.company, b.company));
}
function hrAnalysisTotals(list) {
  const keys = ["rec", "join", "left", "onJob", "settledCount", "settleAmount", "orders",
    "settledOrders", "leftUnsettledOrders", "pendingCount", "pending7", "pendingOrders",
    "postLeave", "postLeave7", "leftUnsettled", "reachedOn"];
  const t = { company: `合计（${int((list || []).length)} 家人资商）` };
  for (const k of keys) t[k] = (list || []).reduce((a, m) => a + num(m[k]), 0);
  const price = hrPrice();
  t.settledCost = t.settledCount > 0 && (t.settledOrders + t.leftUnsettledOrders) > 0
    ? t.settleAmount / (t.settledOrders + t.leftUnsettledOrders) : null;
  t.pendingEstimate = t.pending7 * price;
  t.pendingCost = t.pendingOrders > 0 ? t.pendingEstimate / t.pendingOrders : null;
  t.avgCost = t.settledCount > 0 && t.orders > 0 ? t.settleAmount / t.orders : null;
  t.leaveRate = t.join > 0 ? t.left / t.join : null;
  return t;
}
function hrAnCell(m, c) {
  const v = m[c.k];
  if (c.k === "company") return esc(String(v || ""));
  if (c.k === "leaveRate") return v == null ? "—" : (v * 100).toFixed(1) + "%";
  if (HR_AN_MONEY.has(c.k)) return v == null || !Number.isFinite(v) ? "—" : money(v);
  return int(v);
}
function renderHrAnalysis() {
  const t = $("hr-analysis-table");
  if (!t) return;
  const list = hrCompanyStats();
  const total = hrAnalysisTotals(list);
  const head = "<thead><tr>" + HR_AN_COLS.map((c) =>
    `<th class="${c.cls}" title="${esc(c.tip || c.h)}">${esc(c.h)}</th>`).join("") + "</tr></thead>";
  const body = ["<tbody>"];
  if (!list.length) {
    body.push(`<tr class="hr-empty"><td colspan="${HR_AN_COLS.length}">暂无三方人资数据</td></tr>`);
  }
  for (const m of list) {
    body.push("<tr>" + HR_AN_COLS.map((c) =>
      `<td class="${c.cls}">${hrAnCell(m, c)}</td>`).join("") + "</tr>");
  }
  if (list.length) {
    body.push('<tr class="hr-total">' + HR_AN_COLS.map((c) =>
      `<td class="${c.cls}">${hrAnCell(total, c)}</td>`).join("") + "</tr>");
  }
  body.push("</tbody>");
  t.innerHTML = head + body.join("");
  const note = $("hr-analysis-note");
  if (note) {
    note.innerHTML = `已结算 = 归因状态「成功 / 结算完成」且结算金额 > 0，待结算 = 归因状态「待确认」；账单已确认但金额为 ¥0 的按不达标处理（不计入已结算 / 已达标）。`
      + `「结算后离职」只统计真正已结算且已离职的骑手；已离职但未真正结算的统一计入「离职未结算」，不混算。`
      + `已结算单均成本 = 结算金额 ÷（已结算骑手总单量 + 未结算且已离职骑手单量）；`
      + `待结算单均成本 =（待确认且有效留存 ≥${HR_PENDING_MIN_DAYS} 天人数 × 待结算单价 `
      + `<b>${money(hrPrice())}</b>）÷ 待确认骑手订单量。`
      + `本表按全量 ${int(new Set((state.hr.rows || []).map((r) => r.riderId)).size)} 名三方骑手 / `
      + `${int((state.hr.rows || []).length)} 条结算批次计算，不随上方表格的搜索 / 筛选变化；`
      + `人数类指标按骑手去重，结算金额按批次累加。`;
  }
}
function hrExportAnalysisCsv() {
  const list = hrCompanyStats();
  const total = hrAnalysisTotals(list);
  const head = HR_AN_COLS.map((c) => c.h);
  const line = (m) => HR_AN_COLS.map((c) => {
    const v = m[c.k];
    if (c.k === "leaveRate") return csvCell(v == null ? "" : (v * 100).toFixed(2) + "%");
    if (HR_AN_MONEY.has(c.k)) return csvCell(v == null ? "" : Number(v).toFixed(2));
    return csvCell(c.k === "company" ? v : int(v));
  }).join(",");
  const text = [head.map(csvCell).join(","), ...list.map(line), line(total)].join("\r\n");
  const blob = new Blob(["\ufeff" + text], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = `风神人资商结算分析_${state.month.replace("-", "")}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 300000);
  showNotice(`已导出 ${list.length} 家人资商的结算分析 CSV。`, "blue");
}
function renderHrTable(rows) {
  const t = $("hr-table");
  const h = state.hr;
  const days = hrBaseDay();
  const dayOf = { t3Text: days.t3, t2Text: days.t2, t1Text: days.t1 };
  const head = "<thead><tr>" + HR_COLS.map((c) => {
    const cls = (h.sort.key === c.k && h.sort.dir === 1) ? " sort-asc"
      : (h.sort.key === c.k && h.sort.dir === -1) ? " sort-desc" : "";
    const filtered = h.colFilters[c.k] ? " filtered" : "";
    const tip = `${c.h}${dayOf[c.k] ? `（实际日期 ${dayOf[c.k]}）` : ""}：点击表头排序（升序 → 降序 → 取消）；点右侧 ▾ 按此列筛选`;
    return `<th class="${cls.trim()}${filtered}" data-hsort="${esc(c.k)}"`
      + ` title="${esc(tip)}">${esc(c.h)}`
      + `<button type="button" class="wf-th-filter" data-hfilter="${esc(c.k)}"`
      + ` aria-label="按${esc(c.h)}筛选" title="按「${esc(c.h)}」筛选"></button></th>`;
  }).join("") + "</tr></thead>";
  const body = ["<tbody>"];
  if (!rows.length) {
    body.push(`<tr class="hr-empty"><td colspan="${HR_COLS.length}">`
      + `没有符合条件的三方人资骑手${state.hr.rows.length ? "（试试清空搜索或筛选）" : "（可点「立即刷新」重新取数）"}</td></tr>`);
  }
  for (const r of rows) {
    body.push("<tr>" + HR_COLS.map((c) => {
      if (c.k === "remainText") {
        return `<td class="${c.cls} ${r.remainCls}" title="${esc(r.remainTip)}">${esc(r.remainText)}</td>`;
      }
      const raw = c.html ? r[c.k] : r[c.k];
      const txt = c.html ? raw : esc(raw);
      const isEmpty = !c.html && (raw === "—" || raw === "" || raw === "…");
      const hot = !c.html && /^(badText|lgtText|complainText|negativeText|earlyText)$/.test(c.k)
        && num(raw) > 0;
      const cls = [c.cls, isEmpty ? "h-empty" : "", hot ? "h-hot" : ""].filter(Boolean).join(" ");
      const title = c.k === "company" ? ` title="${esc(r.company)}"`
        : c.k === "riskHtml" ? ` title="${esc(r.riskTip || "")}"`
        : c.k === "settleAmountText" ? ` title="${esc(r.settled
          ? `归因状态 ${r.settleState}，结算金额 ${r.settleAmountText}`
          : `归因状态 ${r.settleState || "—"}，未结算不显示金额`)}"`
        : c.k === "settleMonthText" ? ` title="该结算批次的月份（金额只算这一批）"`
        : "";
      return `<td class="${cls}"${title}>${txt}</td>`;
    }).join("") + "</tr>");
  }
  if (rows.length) {
    const sum = (k) => int(rows.reduce((a, r) => a + num(r[k]), 0));
    // 班次异常 / 坏单 / T-3~T-1 是「骑手 × 本月」口径，多个结算批次会重复，合计按骑手去重
    const uniq = new Map();
    for (const r of rows) if (!uniq.has(r.riderId)) uniq.set(r.riderId, r);
    const sumRider = (k) => int([...uniq.values()].reduce((a, r) => a + num(r[k]), 0));
    const total = {
      company: `合计（${int(rows.length)} 条 / ${int(uniq.size)} 人）`, team: "", riderHtml: "", onJobHtml: "",
      remainText: `未达标 ${int(new Set(rows.filter((r) => !r.reached).map((r) => r.riderId)).size)}`,
      riskHtml: "",
      settleAmountText: money(rows.reduce((a, r) => a + (r.settled ? num(r.settleAmount) : 0), 0)),
      settleMonthText: "",
      entry: "", leave: "",
      firstRun: "", effDaysText: sum("effDays"), finishText: sum("finishOrders"),
      t3Text: sumRider("t3"), t2Text: sumRider("t2"), t1Text: sumRider("t1"),
      badText: sumRider("bad"), lgtText: sumRider("lgt"), complainText: sumRider("complain"),
      negativeText: sumRider("negative"), earlyText: sumRider("early")
    };
    body.push('<tr class="hr-total">' + HR_COLS.map((c) =>
      `<td class="${c.cls}">${esc(total[c.k])}</td>`).join("") + "</tr>");
  }
  body.push("</tbody>");
  t.innerHTML = head + body.join("");
  applyHrFreeze();
}
function renderHr() {
  state.hr.rows = hrBuildRows();
  renderHrCompanyOptions();
  // 卡片数字基于「工具条筛选后、不含卡片 / 预警筛选」的集合，点卡片后其它卡片数字不跳动
  const base = hrVisibleRows({ skipCard: true, skipRisk: true });
  const rows = hrVisibleRows();
  renderHrSummary(base, rows);
  renderHrRisk(base);
  renderHrTable(rows);
  renderHrAnalysis();
  renderSiteOptions();     // 站点下拉按当前视图的数据源重建
  if (state.hr.active) renderViewState();
}
/** 切子模块：只切 DOM 显示与标题 / 控件，不重新取数。 */
function setHrView(on) {
  const active = !!on;
  state.hr.active = active;
  $("bill-block").hidden = active;
  $("hr-block").hidden = !active;
  document.querySelectorAll(".bill-only").forEach((el) => { el.hidden = active; });
  document.querySelectorAll(".hr-only").forEach((el) => { el.hidden = !active; });
  document.querySelectorAll(".wf-view-tab").forEach((b) => {
    const isOn = (b.dataset.view === "hr") === active;
    b.classList.toggle("active", isOn);
    b.setAttribute("aria-selected", isOn ? "true" : "false");
  });
  $("wf-search").placeholder = active
    ? "搜姓名 / 骑手id / 站点 / 人资商" : "搜姓名 / 骑手id / 站点 / 账单ID";
  // 换子模块时清掉上一视图的搜索 / 站点筛选，避免切过去看到一张空表
  state.query = ""; state.site = "";
  state.hr.cardFilter = "";
  state.hr.riskFilter = "";
  $("wf-search").value = ""; $("wf-site").value = "";
  closePop();
  renderMeta();
  applyData();
}
function hrToggleSort(key) {
  const s = state.hr.sort;
  if (s.key !== key) { s.key = key; s.dir = 1; }
  else if (s.dir === 1) s.dir = -1;
  else { s.key = ""; s.dir = 0; }
  renderHr();
}
function hrExportCsv() {
  const rows = hrVisibleRows();
  const head = HR_COLS.map((c) => c.h).concat(
    ["结算状态", "结算档位", "归属站点id"]);
  const line = (r) => HR_COLS.map((c) => csvCell(r[c.csv])).join(",")
    + "," + [r.settleState, r.level, r.teamId]
      .map(csvCell).join(",");
  const text = [head.map(csvCell).join(","), ...rows.map(line)].join("\r\n");
  const blob = new Blob(["\ufeff" + text], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = `风神三方人资监控_${state.month.replace("-", "")}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 300000);
  showNotice(`已导出 ${rows.length} 条三方人资结算批次为 CSV（Excel 可直接打开）。`, "blue");
}
// 结算标准弹层 ---------------------------------------------------------------
function placeHrTarget(anchor) {
  const p = $("hr-target");
  p.hidden = false;
  const r = anchor.getBoundingClientRect();
  const w = p.offsetWidth || 396, h = p.offsetHeight || 240;
  p.style.left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8)) + "px";
  p.style.top = (r.bottom + h > window.innerHeight - 8
    ? Math.max(8, r.top - h - 6) : r.bottom + 6) + "px";
}
function openHrTarget() {
  $("hrt-days").value = String(state.hr.target);
  $("hrt-note").textContent = `当前标准 ${state.hr.target} 天：${int(hrVisibleRows().filter((r) => !r.reached).length)} 人未达标。`;
  placeHrTarget($("btn-hr-target"));
}
function closeHrTarget() { $("hr-target").hidden = true; }
function applyHrTarget() {
  const n = Math.round(num($("hrt-days").value));
  if (!Number.isFinite(n) || n < HR_TARGET_MIN || n > HR_TARGET_MAX) {
    $("hrt-note").textContent = `请输入 ${HR_TARGET_MIN}~${HR_TARGET_MAX} 之间的整数。`;
    return;
  }
  state.hr.target = n;
  saveHrTarget(n);
  $("btn-hr-target").textContent = `结算标准 ${n}天`;
  closeHrTarget();
  renderHr();
  showNotice(`结算达标标准已改为 ${n} 天，剩余达标天数已重算（未重新取数）。`, "blue");
}
function resetHrTarget() {
  $("hrt-days").value = String(HR_TARGET_DEFAULT);
  $("hrt-note").textContent = "已填入默认值，点「保存并重算」生效。";
}
// 待结算单价弹层 -------------------------------------------------------------
function placeHrPrice(anchor) {
  const p = $("hr-price");
  p.hidden = false;
  const r = anchor.getBoundingClientRect();
  const w = p.offsetWidth || 420, h = p.offsetHeight || 240;
  p.style.left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8)) + "px";
  p.style.top = (r.bottom + h > window.innerHeight - 8
    ? Math.max(8, r.top - h - 6) : r.bottom + 6) + "px";
}
function openHrPrice() {
  $("hrp-price").value = String(hrPrice());
  const list = hrCompanyStats();
  const t = hrAnalysisTotals(list);
  $("hrp-note").textContent = `当前单价 ${money(hrPrice())}：待确认≥${HR_PENDING_MIN_DAYS} 天 `
    + `${int(t.pending7)} 人，预估 ${money(t.pendingEstimate)}，`
    + `待确认订单 ${int(t.pendingOrders)} 单，单均 ${t.pendingCost == null ? "—" : money(t.pendingCost)}。`;
  placeHrPrice($("btn-hr-price"));
}
function closeHrPrice() { $("hr-price").hidden = true; }
function applyHrPrice() {
  const n = Math.round(num($("hrp-price").value));
  if (!Number.isFinite(n) || n < HR_PRICE_MIN || n > HR_PRICE_MAX) {
    $("hrp-note").textContent = `请输入 ${HR_PRICE_MIN}~${HR_PRICE_MAX} 之间的整数。`;
    return;
  }
  state.hr.price = n;
  saveHrPrice(n);
  $("btn-hr-price").textContent = `待结算单价 ${int(n)}元`;
  closeHrPrice();
  renderHr();
  showNotice(`待结算单价已改为 ${money(n)}，结算分析已重算（未重新取数）。`, "blue");
}
function resetHrPrice() {
  $("hrp-price").value = String(HR_PRICE_DEFAULT);
  $("hrp-note").textContent = "已填入默认值，点「保存并重算」生效。";
}
/** v3.55.0：与面板标题栏同款「↗ 新标签打开」—— 独立标签页打开当前子模块。
 *  带上 view 参数，新标签加载后自动切到三方人资监控 / 骑手账单，不用再点一次页签。 */
function hrOpenNewTab() {
  const view = state.hr.active ? "hr" : "bill";
  let url = "workforce.html?view=" + view;
  try {
    if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.getURL)
      url = chrome.runtime.getURL(url);
  } catch (e) { /* 本地静态打开时用相对路径 */ }
  try {
    if (typeof chrome !== "undefined" && chrome.tabs && chrome.tabs.create) {
      chrome.tabs.create({ url });
      showNotice(`已在独立标签页打开「${state.hr.active ? "三方人资监控" : "骑手账单"}」。`, "blue");
      return;
    }
  } catch (e) { /* 退到 window.open */ }
  window.open(url, "_blank");
}
/** 浏览器级全屏（F11 效果）；面板本身默认已占满视口，这里用于独立标签页。 */
function hrToggleFullscreen() {
  const btn = $("btn-hr-full");
  try {
    if (document.fullscreenElement) {
      (document.exitFullscreen && document.exitFullscreen());
    } else {
      const el = document.documentElement;
      const p = el.requestFullscreen && el.requestFullscreen();
      if (p && p.catch) p.catch(() => showNotice("浏览器拒绝了全屏请求，可按 F11 手动全屏。"));
    }
  } catch (e) { showNotice("当前环境不支持网页全屏，可按 F11 手动全屏。"); }
  if (btn) setTimeout(hrSyncFullBtn, 250);
}
function hrSyncFullBtn() {
  const btn = $("btn-hr-full");
  if (btn) btn.textContent = document.fullscreenElement ? "⛶ 退出全屏" : "⛶ 全屏";
}
/** URL ?view=hr 时直接打开三方人资监控（「↗ 新标签打开」用）。 */
function hrViewFromUrl() {
  try {
    const v = new URLSearchParams(location.search).get("view");
    if (v === "hr") setHrView(true);
  } catch (e) { /* 忽略非法参数 */ }
}
function bindHrEvents() {
  $("wf-view-tabs").addEventListener("click", (e) => {
    const b = e.target.closest && e.target.closest("[data-view]");
    if (b) setHrView(b.dataset.view === "hr");
  });
  $("hr-company").addEventListener("change", (e) => { state.hr.company = e.target.value; renderHr(); });
  $("hr-status").addEventListener("change", (e) => { state.hr.status = e.target.value; renderHr(); });
  $("hr-pending").addEventListener("change", (e) => {
    state.hr.pendingOnly = !!e.target.checked; renderHr();
  });
  $("hr-table").addEventListener("click", (e) => {
    const f = e.target.closest && e.target.closest("button[data-hfilter]");
    if (f) { openHrFilterPop(f.dataset.hfilter, f); return; }
    const th = e.target.closest && e.target.closest("th[data-hsort]");
    if (th) hrToggleSort(th.dataset.hsort);
  });
  // v3.55.0：点概览卡片直接筛选，再点同一张取消
  $("hr-summary").addEventListener("click", (e) => {
    const b = e.target.closest && e.target.closest("[data-hr-card]");
    if (b) hrSetCardFilter(b.dataset.hrCard);
  });
  $("btn-hr-newtab").addEventListener("click", hrOpenNewTab);
  $("btn-hr-full").addEventListener("click", hrToggleFullscreen);
  document.addEventListener("fullscreenchange", hrSyncFullBtn);
  $("hr-risk").addEventListener("click", (e) => {
    const b = e.target.closest && e.target.closest("[data-hr-risk]");
    if (b) hrSetRiskFilter(b.dataset.hrRisk);
  });
  $("btn-hr-analysis-csv").addEventListener("click", hrExportAnalysisCsv);
  $("btn-hr-price").addEventListener("click", () => {
    if (!$("hr-price").hidden) { closeHrPrice(); return; }
    openHrPrice();
  });
  $("hrp-close").addEventListener("click", closeHrPrice);
  $("hrp-apply").addEventListener("click", applyHrPrice);
  $("hrp-reset").addEventListener("click", resetHrPrice);
  $("hrp-price").addEventListener("keydown", (e) => {
    if (e.key === "Enter") applyHrPrice();
  });
  document.addEventListener("click", (e) => {
    const p = $("hr-price");
    if (p.hidden || p.contains(e.target) || e.target.closest("#btn-hr-price")) return;
    closeHrPrice();
  });
  $("btn-hr-target").addEventListener("click", () => {
    if (!$("hr-target").hidden) { closeHrTarget(); return; }
    openHrTarget();
  });
  $("hrt-close").addEventListener("click", closeHrTarget);
  $("hrt-apply").addEventListener("click", applyHrTarget);
  $("hrt-reset").addEventListener("click", resetHrTarget);
  $("hrt-days").addEventListener("keydown", (e) => {
    if (e.key === "Enter") applyHrTarget();
  });
  document.addEventListener("click", (e) => {
    const p = $("hr-target");
    if (p.hidden || p.contains(e.target) || e.target.closest("#btn-hr-target")) return;
    closeHrTarget();
  });
}

// ---------------------------------------------------------------- 筛选 / 排序（v3.18.0）
// 单元格的「纯文本值」：页面渲染、列筛选候选值、排序比较共用同一口径。
// 两个 HTML 标记列用对应的文本字段，其余直接取展示串（金额带 ¥、时间已格式化）。
function cellText(r, c) {
  if (!r || !c) return "";
  if (c.k === "onJobHtml") return r.onJob || "—";
  if (c.k === "thirdHtml") return r.thirdYesRaw || "否";
  const v = r[c.k];
  return v == null ? "" : String(v);
}
// 「—」「…」与空串都表示「暂无数据」，排序时永远排最后（升降序都一样）。
const EMPTY_CELL = new Set(["", "—", "…", "-"]);
function sortVal(r, c) {
  const t = cellText(r, c).trim();
  if (EMPTY_CELL.has(t)) return null;
  if (NUM_CSV.has(c.csv)) {
    const n = num(r[c.csv]);
    return Number.isFinite(n) && r[c.csv] != null ? n : null;
  }
  return t;
}
function compareCell(a, b) {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return typeof a === "number" ? a - b : COLLATOR.compare(String(a), String(b));
}
function defaultCompare(a, b) {
  return a.team.localeCompare(b.team, "zh")
    || a.riderName.localeCompare(b.riderName, "zh")
    || a.billId.localeCompare(b.billId);
}
// exceptKey：算某列筛选候选值时排除该列自身，做法同 Excel（其它筛选照常生效）。
function filteredRows(exceptKey) {
  const q = state.query.trim().toLowerCase();
  const active = Object.entries(state.colFilters)
    .filter(([k, set]) => set && set.size && k !== exceptKey)
    .map(([k, set]) => {
      const c = PAGE_COLS.find((x) => x.k === k);
      return c ? { c, set } : null;
    }).filter(Boolean);
  return state.rows.filter((r) => {
    if (state.site && r.team !== state.site) return false;
    if (state.third === "yes" && !r.thirdYes) return false;
    if (state.third === "no" && r.thirdYes) return false;
    if (q && ![r.billId, r.team, r.teamId, r.riderId, r.riderName, r.scheme]
      .some((v) => String(v).toLowerCase().includes(q))) return false;
    for (const { c, set } of active) if (!set.has(cellText(r, c))) return false;
    return true;
  });
}
function visibleRows() {
  const rows = filteredRows(null);
  const c = state.sort.key ? PAGE_COLS.find((x) => x.k === state.sort.key) : null;
  if (c && state.sort.dir) {
    return rows.sort((a, b) => {
      const va = sortVal(a, c), vb = sortVal(b, c);
      // 「—」「…」等无数据行永远垫底，升序降序都一样；不能乘上 dir 把它们翻到最前
      if (va === null || vb === null) {
        if (va === null && vb === null) return defaultCompare(a, b);
        return va === null ? 1 : -1;
      }
      return (compareCell(va, vb) * state.sort.dir) || defaultCompare(a, b);
    });
  }
  return rows.sort(defaultCompare);
}
function toggleSort(key) {
  const s = state.sort;
  if (s.key !== key) { s.key = key; s.dir = 1; }
  else if (s.dir === 1) s.dir = -1;
  else { s.key = ""; s.dir = 0; }
  closePop();
  applyData();
}
function clearView() {
  // v3.56.0：按当前子模块清理，三方人资监控的排序 / 列筛选与骑手账单互不影响
  closePop();
  if (state.hr.active) {
    state.hr.sort = { key: "remainText", dir: 1 };
    state.hr.colFilters = Object.create(null);
    state.hr.cardFilter = "";
    state.hr.riskFilter = "";
    renderHr();
    return;
  }
  state.sort = { key: "", dir: 0 };
  state.colFilters = Object.create(null);
  applyData();
}
function activeFilterCount() { return Object.keys(state.colFilters).length; }

// ---------------------------------------------- v3.31.0 规模汇总 / v3.32.0 商圈片与口径修订
/* 一张「渠道汇总 1 行 + 商圈片明细 N 行」的表，整块在 #sheet 内，页面与「复制图片」
   用的是同一份 DOM，所以导出图和屏幕上的数值 / 排版完全一致。
   自动：站点（getTeamsAll）→ 商圈片（SITE_TO_AREA）、代理商名称（线索结果明细 / 本机商名）、
         在职规模、今日入职 / 首跑 / 离职、N天有效出勤规模、规模达成率、净缺口、汇总行合计。
   手填：渠道名称、规模目标 W46、招募目标、渠道招聘缺口（浅黄格，按周次本机记忆）。
   v3.32.0 三条口径（用户逐条核对）：
     1) 明细按商圈片聚合，站点名先映射到商圈片，未命中的按站点自成一组；
     2) 列名是「5天有效出勤规模」（N 随所选区间天数变），取数逻辑沿用 v3.31.0：
        区间内至少 1 天有效的骑手，按「商圈片 + 骑手」去重、汇总行再跨片区去重；
     3) 「在职规模」不再取人资 workStatus=1，改取 T-7 ~ T-1 考勤明细里「全天」行
        有效的骑手去重；两类人数都排除人资名单里已离职 / 非在职状态的骑手。
   v3.35.0 两条修订（用户逐条核对）：
     1) 表头「今日入司」改叫「今日入职」；
     2) 「今日首跑」改为：今日完单量>0 的骑手，对比 T-N ~ T-1（默认 14 天，可设置）
        从未有完单量>0 的「新增」骑手；历史对比按骑手全局去重（换站点不算新增），
        计数按今日所在商圈片归类、汇总行再跨片区去重，同样排除离职状态。
   数据源就是算「炸班次」的 exportStatisticsDetail（含每天的有效在线时长与完单量）。 */
function loadScaleManual() {
  try {
    const o = JSON.parse(localStorage.getItem(SCALE_LS) || "{}");
    return o && typeof o === "object" && !Array.isArray(o) ? o : {};
  } catch (e) { return {}; }
}
function saveScaleManual() {
  try { localStorage.setItem(SCALE_LS, JSON.stringify(state.scale.manual)); } catch (e) { /* ignore */ }
}
/** v3.57.12：表头「规模目标 Wxx」可编辑，按周次记在本机；空 = 用默认标题。 */
function loadScaleHeads() {
  try {
    const o = JSON.parse(localStorage.getItem(SCALE_HEAD_LS) || "{}");
    return o && typeof o === "object" && !Array.isArray(o) ? o : {};
  } catch (e) { return {}; }
}
function saveScaleHeads() {
  try { localStorage.setItem(SCALE_HEAD_LS, JSON.stringify(state.scale.heads || {})); } catch (e) { /* ignore */ }
}
function scaleTargetHead(week) {
  const w = week || scaleWeek();
  const custom = String((state.scale.heads || {})[w] || "").trim();
  return custom || `规模目标 ${w}`;
}
/** v3.34.0：天数只允许各自范围内的整数，越界 / 非数字 / 缺失都退回默认。 */
function clampScaleDays(v, lo, hi, dflt) {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= lo && n <= hi ? n : dflt;
}
function loadScaleDays() {
  let days = SCALE_DAYS, onJobDays = SCALE_ONJOB_DAYS, firstDays = SCALE_FIRST_DAYS, nearDays = SCALE_NEAR_DAYS;
  try {
    const o = JSON.parse(localStorage.getItem(SCALE_LS_DAYS) || "{}");
    if (o && typeof o === "object" && !Array.isArray(o)) {
      days = clampScaleDays(o.days, SCALE_DAYS_MIN, SCALE_DAYS_MAX, SCALE_DAYS);
      onJobDays = clampScaleDays(o.onJobDays, SCALE_ONJOB_DAYS_MIN, SCALE_ONJOB_DAYS_MAX, SCALE_ONJOB_DAYS);
      firstDays = clampScaleDays(o.firstDays, SCALE_FIRST_DAYS_MIN, SCALE_FIRST_DAYS_MAX, SCALE_FIRST_DAYS);
      nearDays = clampScaleDays(o.nearDays, SCALE_NEAR_MIN, SCALE_NEAR_MAX, SCALE_NEAR_DAYS);
    }
  } catch (e) { /* 读不到就用默认 */ }
  return { days, onJobDays, firstDays, nearDays };
}
function saveScaleDays() {
  try {
    localStorage.setItem(SCALE_LS_DAYS, JSON.stringify({
      days: state.scale.days, onJobDays: state.scale.onJobDays,
      firstDays: state.scale.firstDays, nearDays: state.scale.nearDays
    }));
  } catch (e) { /* ignore */ }
}
const ymdOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const parseYmd = (s) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ""));
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
};
const todayYmd = () => ymdOf(new Date());
function shiftDay(s, n) {
  const d = parseYmd(s);
  if (!d) return "";
  d.setDate(d.getDate() + n);
  return ymdOf(d);
}
/** v3.34.0：有效出勤规模的天数可在「规模设置」里调整（默认近 5 天，可选 1~10 天）。 */
function defaultScaleRange() {
  const t = todayYmd();
  const n = state.scale.days || SCALE_DAYS;
  return [shiftDay(t, -n), shiftDay(t, -1)];
}
/** v3.34.0：在职规模默认近 7 天（v3.58.1 起可选 1~15 天），不随有效出勤的起止日期手动微调。 */
function scaleOnJobRange() {
  const t = todayYmd();
  const n = state.scale.onJobDays || SCALE_ONJOB_DAYS;
  return [shiftDay(t, -n), shiftDay(t, -1)];
}
/** v3.35.0：今日首跑的对比窗口 T-N ~ T-1（默认近 14 天，可在「规模设置」里改 1~30 天）。 */
function scaleFirstRange() {
  const t = todayYmd();
  const n = state.scale.firstDays || SCALE_FIRST_DAYS;
  return [shiftDay(t, -n), shiftDay(t, -1)];
}
function scaleShortFirstRange() {
  const [s, e] = scaleFirstRange();
  const f = (x) => String(x || "").slice(5).replace(/-/g, "");
  return f(s) + "-" + f(e);
}
/** 表头「N天有效出勤规模」里的 N = 所选区间含首尾的天数。 */
function scaleRangeDays() {
  const a = parseYmd(state.scale.start), b = parseYmd(state.scale.end);
  if (!a || !b || b < a) return 0;
  return Math.round((b - a) / 86400000) + 1;
}
function scaleShortOnJobRange() {
  const [s, e] = scaleOnJobRange();
  const f = (x) => String(x || "").slice(5).replace(/-/g, "");
  return f(s) + "-" + f(e);
}
/** ISO 周次：表头「规模目标 W46」跟着统计区间的结束日走。 */
function isoWeek(s) {
  const d = parseYmd(s);
  if (!d) return 1;
  const t = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  t.setDate(t.getDate() + 3 - ((t.getDay() + 6) % 7));
  const first = new Date(t.getFullYear(), 0, 4);
  first.setDate(first.getDate() + 3 - ((first.getDay() + 6) % 7));
  return 1 + Math.round((t - first) / (7 * 86400000));
}
/** 出勤明细接口单次最多 7 天，任意区间按 7 天切段。 */
function dateSegments(start, end) {
  const a = parseYmd(start), b = parseYmd(end), out = [];
  if (!a || !b || b < a) return out;
  let cur = new Date(a);
  while (cur <= b) {
    const s = ymdOf(cur);
    const e = new Date(cur);
    e.setDate(e.getDate() + Math.min(ATT_SEG_DAYS - 1, Math.round((b - cur) / 86400000)));
    out.push([s, ymdOf(e)]);
    cur = new Date(e);
    cur.setDate(cur.getDate() + 1);
  }
  return out;
}
/** 「02小时30分钟」→ 150 分钟；也兼容纯数字。 */
function parseDuration(v) {
  const s = String(v == null ? "" : v).trim();
  if (!s) return 0;
  if (/^\d+(\.\d+)?$/.test(s)) return num(s);
  const h = /(\d+)\s*小时/.exec(s), m = /(\d+)\s*分钟/.exec(s);
  return (h ? Number(h[1]) * 60 : 0) + (m ? Number(m[1]) : 0);
}
function scaleWeek() {
  return "W" + isoWeek(state.scale.end || todayYmd());
}
function scaleBucket() {
  const w = scaleWeek();
  if (!state.scale.manual[w]) state.scale.manual[w] = { channel: "", rows: Object.create(null) };
  const b = state.scale.manual[w];
  if (!b.rows) b.rows = Object.create(null);
  return b;
}
function manualRow(key) {
  const b = scaleBucket();
  if (!b.rows[key]) {
    // v3.32.0：v3.31.0 手填按站点 id 存，改按商圈片聚合后把该片区旧站点的数值求和搬过来，
    // 不让用户上一版填的目标 / 招募目标 / 招聘缺口因为换了行维度而白填。
    const g = (state.scale.areas || []).find((x) => x.key === key);
    const ids = g ? g.teamIds : [];
    const sumOld = (f) => {
      let has = false, v = 0;
      for (const tid of ids) {
        const raw = b.rows[tid] && b.rows[tid][f];
        const s = String(raw == null ? "" : raw).trim();
        if (!s || !Number.isFinite(Number(s))) continue;
        has = true; v += Number(s);
      }
      return has ? String(v) : "";
    };
    b.rows[key] = { target: sumOld("target"), recruit: sumOld("recruit"), gap: sumOld("gap") };
  }
  return b.rows[key];
}
function manualNum(v) {
  const s = String(v == null ? "" : v).trim();
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}
/** v3.37.0：在职规模 / 有效出勤规模支持右键手动增减 n 人。
 *  field = "onJob" | "eff"，增量按「W 周 + 商圈片」记在本机（和规模目标同一份手填数据）。
 *  返回 0 表示没调过；正数加人、负数减人。 */
function scaleAdj(key, field) {
  const m = manualRow(key);
  const v = manualNum(field === "eff" ? m.adjEff : m.adjOnJob);
  return v == null ? 0 : Math.round(v);
}
function setScaleAdj(key, field, v) {
  const m = manualRow(key);
  const n = Math.round(Number(v) || 0);
  if (field === "eff") m.adjEff = n ? n : "";
  else m.adjOnJob = n ? n : "";
  saveScaleManual();
}
/** 所有商圈片的手动增减合计（汇总行 = 跨片区去重人数 + 这个合计）。 */
function scaleAdjSum(field) {
  let v = 0;
  for (const g of (state.scale.areas || [])) v += scaleAdj(g.key, field);
  return v;
}
function scaleShortRange() {
  const f = (s) => String(s || "").slice(5).replace(/-/g, "");
  return f(state.scale.start) + "-" + f(state.scale.end);
}
/** 站点名 → 商圈片；没命中的按站点名自成一组（不丢数，也不误并到别的片区）。 */
/** v3.58.17：本机缓存的「站点 → 商圈片」（由出勤达成 / 运单采集），静态表没命中时用。 */
let dynAreaCache = null;
function dynSiteArea() {
  if (dynAreaCache) return dynAreaCache;
  try {
    const o = JSON.parse(localStorage.getItem("wb_site_area_v1") || "{}");
    dynAreaCache = o && typeof o === "object" && !Array.isArray(o) ? o : {};
  } catch (e) { dynAreaCache = {}; }
  return dynAreaCache;
}
function scaleAreaOfSite(name) {
  const s = String(name == null ? "" : name).trim();
  if (!s) return "";
  if (SITE_TO_AREA[s]) return SITE_TO_AREA[s];
  const bare = s.replace(/^福州/, "").replace(/-UB$/i, "").replace(/站$/, "").replace(/\s+/g, "");
  for (const [k, v] of Object.entries(SITE_TO_AREA)) {
    const nk = String(k).replace(/^福州/, "").replace(/-UB$/i, "").replace(/站$/, "").replace(/\s+/g, "");
    if (nk === bare) return v;
  }
  const dyn = dynSiteArea();
  if (dyn[s]) return dyn[s];
  for (const [k, v] of Object.entries(dyn)) {
    const nk = String(k).replace(/^福州/, "").replace(/-UB$/i, "").replace(/站$/, "").replace(/\s+/g, "");
    if (nk === bare) return v;
  }
  return s;
}
/** 站点列表 → 商圈片分组（代理商名取该片区里出现最多的），顺序与考核看板一致。 */
function scaleAreaGroups(teams) {
  const map = new Map();
  for (const t of teams || []) {
    const area = scaleAreaOfSite(t.name) || String(t.name || t.id || "未识别");
    if (!map.has(area)) map.set(area, { key: area, name: area, teamIds: [], agencies: new Map() });
    const g = map.get(area);
    g.teamIds.push(t.id);
    const a = String(t.agency || "").trim();
    if (a) g.agencies.set(a, (g.agencies.get(a) || 0) + 1);
  }
  const list = [...map.values()].map((g) => {
    let best = "", n = 0;
    for (const [a, c] of g.agencies) if (c > n) { best = a; n = c; }
    return { key: g.key, name: g.name, agency: best || scaleGlobalAgency(), teamIds: g.teamIds };
  });
  list.sort((a, b) => {
    const ia = SCALE_AREA_ORDER.indexOf(a.name), ib = SCALE_AREA_ORDER.indexOf(b.name);
    if (ia >= 0 || ib >= 0) return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib);
    return String(a.name).localeCompare(String(b.name), "zh-CN");
  });
  return list;
}
/** 出勤明细行 → 商圈片 key：先用站点ID 找站点名，再用站点名兜底。 */
function scaleAreaKey(teamId, siteName, teams) {
  const id = normId(teamId);
  for (const t of teams || []) if (normId(t.id) === id) return scaleAreaOfSite(t.name);
  return scaleAreaOfSite(siteName) || (id || ANY_SITE);
}
function scaleSheetOpts(s) {
  const teams = s.teams || [];
  return {
    left: s.left || new Set(),
    diag: s.firstDiag,             // v3.35.0：首跑逐人判定明细（其它口径不使用）
    areaOf: (tid, siteName) => scaleAreaKey(tid, siteName, teams)
  };
}
/** 人资名单里明确已离职 / 非在职的骑手，两类规模都要排除。状态未知的不误排除。 */
function scaleLeftRiders(list) {
  const out = new Set();
  for (const s of staffMap(list || []).values()) {
    const rid = normId(s.knightId == null ? s.id : s.knightId);
    if (!rid) continue;
    const leave = String(s.leaveTime == null ? "" : s.leaveTime).trim();
    const raw = s.workStatus;
    const known = raw !== undefined && raw !== null && String(raw).trim() !== "";
    if (leave || (known && num(raw) !== 1)) out.add(rid);
  }
  return out;
}
/** 本机记住的商名（与实时出勤导出图标题同源）。 */
function scaleGlobalAgency() {
  try {
    const a = localStorage.getItem("wb_agency_name") || localStorage.getItem("wb_sch_agency");
    if (a && String(a).trim()) return String(a).trim();
  } catch (e) { /* ignore */ }
  const counts = new Map();
  for (const c of state.clueList || []) {
    const a = String(c.entryAgencyName || c.pushingAgencyName || "").trim();
    if (a) counts.set(a, (counts.get(a) || 0) + 1);
  }
  let best = "", n = 0;
  for (const [a, c] of counts) if (c > n) { best = a; n = c; }
  return best || "福建省双十网络科技有限公司";
}
/** 按站点从线索结果明细里取出现最多的代理商名，取不到用全局商名。 */
function scaleAgencyOf(teamId, nameToId, fallback) {
  const counts = new Map();
  for (const c of state.clueList || []) {
    const tid = normId(c.resultTeam || c.entryTeam || c.pushingTeam);
    const name = String(c.resultTeamName || c.entryTeamName || c.pushingTeamName || "").trim();
    if (!((tid && tid === teamId) || (name && nameToId[name] === teamId))) continue;
    const a = String(c.entryAgencyName || c.pushingAgencyName || c.organizationName || "").trim();
    if (a) counts.set(a, (counts.get(a) || 0) + 1);
  }
  let best = "", n = 0;
  for (const [a, c] of counts) if (c > n) { best = a; n = c; }
  return best || fallback;
}
function scaleTeamsFromBills() {
  const map = new Map();
  for (const b of state.bills || []) {
    const id = normId(b.teamId);
    if (!id || id === "0") continue;
    if (!map.has(id)) map.set(id, { id, name: String(b.teamName || ("站点 " + id)) });
  }
  return [...map.values()];
}
async function loadScaleTeams() {
  const j = await request(API_TEAMS, "POST", { metas: {}, params: { request: {} } });
  const d = (j && j.result && j.result.data) || [];
  const arr = Array.isArray(d) ? d : (d.teams || d.list || []);
  return (arr || []).filter((t) => t && t.id).map((t) => ({
    id: normId(t.id), name: String(t.team_name || t.name || t.id)
  }));
}
function scaleTeamsWithAgency(teams) {
  const nameToId = Object.create(null);
  for (const t of teams) nameToId[t.name] = t.id;
  const global = scaleGlobalAgency();
  return teams.map((t) => ({ id: t.id, name: t.name, agency: scaleAgencyOf(t.id, nameToId, global) }));
}
/** 人资名单：在职 / 今日入职 / 今日离职，按 departmentId 聚合（先按骑手去重）。 */
function scaleStaffStats(list, today) {
  const out = Object.create(null);
  const empty = () => ({ onJob: 0, entry: 0, leave: 0, entry7: 0, leave7: 0 });
  const m = staffMap(list);
  const days7 = new Set();
  const near = state.scale.nearDays || 7;
  for (let i = 1; i <= near; i++) days7.add(shiftDay(today, -i));
  for (const s of m.values()) {
    const tid = normId(s.departmentId);
    if (!tid) continue;
    if (!out[tid]) out[tid] = empty();
    if (num(s.workStatus) === 1) out[tid].onJob++;
    const ed = String(s.entryTime || "").slice(0, 10);
    const ld = String(s.leaveTime || "").slice(0, 10);
    if (ed === today) out[tid].entry++;
    if (ld === today) out[tid].leave++;
    if (days7.has(ed)) out[tid].entry7++;
    if (days7.has(ld)) out[tid].leave7++;
  }
  return out;
}
/** v3.35.0：今日首跑 = 今日「完单量>0」的出勤骑手里，T-N ~ T-1 从未有完单的「新增」骑手。
 *  · 历史对比按骑手 id 全局去重：只要对比窗口内任何一天、任何站点有完单，就不算新增；
 *  · 计数按「今日所在商圈片 + 骑手」归类，汇总行调用方再跨片区去重；
 *  · 与两类规模一样排除人资名单里已离职 / 非在职状态的骑手；
 *  · 只看「完单量」，不看有效在线时长 / 是否达成 / 时段，也不依赖人资入职日期。
 *  v3.36.0：今日骑手优先由 opts.todayRows 提供（T0 实时考勤快照解析结果）；
 *  不传时仍可从 sheets 里找「考勤日期=今天」的行（快照失败时回退当天导出明细）。
 *  返回 Map(商圈片 -> Set(骑手id))，与 effective / onJob 的返回结构一致。 */
function scaleFirstRunFromSheets(sheets, nameToId, today, start, end, opts) {
  const o = opts || {};
  const left = o.left || new Set();
  const diag = o.diag;                 // v3.35.0：可选的判定明细，供「今日首跑」表头点开自查
  const todayRows = o.todayRows;       // v3.36.0：T0 实时快照的今日骑手（含姓名 / 商圈片 / 全天完单）
  const hist = new Set(), histDay = new Map();
  const todayByArea = new Map(), todayInfo = new Map();
  for (const sh of sheets || []) {
    const rows = sh && sh.rows;
    if (!rows || rows.length < 2) continue;
    const col = Object.create(null);
    rows[0].forEach((h, i) => {
      const k = String(h == null ? "" : h).trim();
      if (k && col[k] === undefined) col[k] = i;
    });
    const idx = (...names) => { for (const n of names) if (col[n] !== undefined) return col[n]; return undefined; };
    const iR = idx("骑手ID", "骑手id"), iS = idx("站点ID", "站点id", "站点Id");
    const iN = idx("站点名称"), iD = idx("考勤日期", "日期");
    const iO = idx("完单量", "时段完单量"), iName = idx("骑手姓名", "姓名");
    if (iR === undefined || iD === undefined || iO === undefined) continue;
    for (const r of rows.slice(1)) {
      const rid = normId(r[iR]);
      if (!rid) continue;
      const day = String(r[iD] == null ? "" : r[iD]).slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
      const isToday = day === today;
      if (!isToday && !(start && day >= start && end && day <= end)) continue;
      if (isToday && todayRows) continue;              // v3.36.0：今日改由实时快照提供，避免重复/串数
      const name = iName === undefined ? "" : String(r[iName] == null ? "" : r[iName]).trim();
      const siteName = iN === undefined ? "" : String(r[iN] == null ? "" : r[iN]).trim();
      let tid = iS !== undefined ? normId(r[iS]) : "";
      if (!tid && siteName) tid = nameToId[siteName] || "";
      if (!tid) tid = ANY_SITE;
      const key = (o.areaOf ? o.areaOf(tid, siteName) : "") || tid || ANY_SITE;
      if (left.has(rid)) {                                // 排除离职状态（今日也记一条，便于自查）
        if (isToday && diag) todayInfo.set(rid, { rid, name, site: siteName, area: key, orders: 0, left: true });
        continue;
      }
      const orders = num(r[iO]);
      if (!isToday) {
        if (orders > 0) {
          hist.add(rid);
          if (!histDay.has(rid) || day > histDay.get(rid)) histDay.set(rid, day);
        }
        continue;
      }
      const prev = todayInfo.get(rid);
      if (!prev || orders > prev.orders) {
        todayInfo.set(rid, { rid, name, site: siteName, area: key, orders, left: false });
      }
      if (orders > 0) {                                  // 首跑只认完单量 > 0
        if (!todayByArea.has(key)) todayByArea.set(key, new Set());
        todayByArea.get(key).add(rid);
      }
    }
  }
  if (todayRows) {                                    // v3.36.0：T0 实时考勤快照的今日骑手
    for (const r of todayRows) {
      const key = r.area || ANY_SITE;
      if (r.left) {
        if (diag) todayInfo.set(r.rid, { rid: r.rid, name: r.name, site: r.site, area: key, orders: 0, left: true });
        continue;
      }
      const prev = todayInfo.get(r.rid);
      if (!prev || r.orders > prev.orders) {
        todayInfo.set(r.rid, { rid: r.rid, name: r.name, site: r.site, area: key, orders: r.orders, left: false });
      }
      if (r.orders > 0) {
        if (!todayByArea.has(key)) todayByArea.set(key, new Set());
        todayByArea.get(key).add(r.rid);
      }
    }
  }
  const out = new Map();
  for (const [key, set] of todayByArea) {
    const fresh = new Set();
    for (const rid of set) if (!hist.has(rid)) fresh.add(rid);
    if (fresh.size) out.set(key, fresh);
  }
  if (diag) {
    diag.length = 0;
    for (const r of todayInfo.values()) {
      diag.push({
        rid: r.rid, name: r.name, site: r.site, area: r.area, orders: r.orders, today,
        status: r.left ? "left" : (r.orders > 0 ? (hist.has(r.rid) ? "old" : "new") : "no-order"),
        lastDay: histDay.get(r.rid) || ""
      });
    }
    diag.sort((a, b) => String(a.name || a.rid).localeCompare(String(b.name || b.rid), "zh-CN"));
  }
  return out;
}
/** 从出勤明细 xlsx 里算「区间内至少 1 天有效出勤」的骑手，按商圈片 + 骑手去重。
 *  opts.areaOf(teamId, siteName) 给分组 key（不传则退回站点 id，供纯函数单测用）；
 *  opts.left 是人资名单里明确离职 / 非在职的骑手，两类规模都要排除；
 *  opts.onlyFullDay 只看「全天」行，用于在职规模。 */
function scaleEffectiveFromSheets(sheets, mode, nameToId, start, end, opts) {
  const o = opts || {};
  const left = o.left || new Set();
  const onlyFullDay = !!o.onlyFullDay;
  const out = new Map();
  for (const sh of sheets || []) {
    const rows = sh && sh.rows;
    if (!rows || rows.length < 2) continue;
    const col = Object.create(null);
    rows[0].forEach((h, i) => {
      const k = String(h == null ? "" : h).trim();
      if (k && col[k] === undefined) col[k] = i;
    });
    const idx = (...names) => { for (const n of names) if (col[n] !== undefined) return col[n]; return undefined; };
    const iR = idx("骑手ID", "骑手id"), iS = idx("站点ID", "站点id", "站点Id");
    const iN = idx("站点名称"), iD = idx("考勤日期", "日期");
    const iP = idx("时段"), iOk = idx("是否达成");
    const iO = idx("完单量", "时段完单量"), iV = idx("有效在线时长");
    if (iR === undefined || iD === undefined) continue;
    for (const r of rows.slice(1)) {
      const rid = normId(r[iR]);
      if (!rid || left.has(rid)) continue;         // v3.32.0：排除离职状态
      const day = String(r[iD] == null ? "" : r[iD]).slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
      if (start && day < start) continue;
      if (end && day > end) continue;
      const siteName = iN === undefined ? "" : String(r[iN] == null ? "" : r[iN]).trim();
      if (onlyFullDay) {                          // 在职规模只认「全天」行
        if (iP === undefined) continue;
        if (String(r[iP] == null ? "" : r[iP]).trim() !== "全天") continue;
      }
      let ok = false;
      if (mode === "achieved") {
        ok = iOk !== undefined && String(r[iOk] || "").trim() === "达成"
          && (onlyFullDay || iP === undefined || String(r[iP] || "").trim() !== "全天");
      } else {
        const dur = iV !== undefined ? parseDuration(r[iV]) : 0;
        const ord = iO !== undefined ? num(r[iO]) : 0;
        ok = mode === "both" ? (dur > 0 && ord > 0) : (dur > 0 || ord > 0);
      }
      if (!ok) continue;
      let tid = iS !== undefined ? normId(r[iS]) : "";
      if (!tid && siteName) tid = nameToId[siteName] || "";
      if (!tid) tid = ANY_SITE;
      const key = (o.areaOf ? o.areaOf(tid, siteName) : "") || tid || ANY_SITE;
      if (!out.has(key)) out.set(key, new Set());
      out.get(key).add(rid);
    }
  }
  return out;
}
/** 在职规模：T-7 ~ T-1 的「全天」行里有效出勤的骑手，按商圈片去重（同样排除离职）。 */
function scaleOnJobFromSheets(sheets, mode, nameToId, start, end, opts) {
  return scaleEffectiveFromSheets(sheets, mode, nameToId, start, end,
    Object.assign({}, opts, { onlyFullDay: true }));
}
/** 按选定区间拉出勤明细（同一接口，≤7 天自动分段）。 */
async function loadScaleSheets(start, end, teamIds) {
  const segs = dateSegments(start, end);
  if (!segs.length) throw new Error("汇总日期区间无效");
  const sheets = [];
  for (const [s, e] of segs) {
    const j = await request(API_ATT_DETAIL, "POST", {
      params: { request: { teamIds, startDate: s, endDate: e } }
    });
    const d = (j && j.result && j.result.data) || {};
    const url = d.url || d.downloadUrl;
    if (!url || !/^https?:/.test(String(url))) throw new Error(`汇总出勤 ${s}~${e} 未返回下载链接`);
    sheets.push(...(await XLSX_READER.read(await fetchBinary(String(url)))));
    if (segs.length > 1) await new Promise((r) => setTimeout(r, 180));
  }
  return sheets;
}
/** v3.36.0：T0 实时考勤快照（与「出勤达成」的 loadAttendanceSheets('live') 同一接口）。
 *  exportAttendance/1.0 实测忽略 startDate/endDate，永远返回「当前实时」全站 xlsx，
 *  所以只能用于今天；历史对比必须继续走 exportStatisticsDetail。 */
async function loadScaleLiveSheets(teamIds, today) {
  const j = await request(API_ATT_LIVE, "POST", {
    params: { request: { teamIds, startDate: today, endDate: today } }
  });
  const d = (j && j.result && j.result.data) || {};
  const url = d.url || d.downloadUrl;
  if (!url || !/^https?:/.test(String(url))) throw new Error("实时考勤快照未返回下载链接");
  return await XLSX_READER.read(await fetchBinary(String(url)));
}
/** 从实时考勤快照里取「今天出勤的骑手」：按骑手 id 去重，
 *  完单量取「全天完单量」与「时段完单量」的最大值（全天是当天累计，实时可用）。
 *  返回数组 [{rid,name,site,area,orders,left}]，orders=0 的也保留以便诊断显示原因。 */
function scaleTodayFromLiveSheets(liveSheets, nameToId, opts) {
  const o = opts || {};
  const left = o.left || new Set();
  const byRid = new Map();
  for (const sh of liveSheets || []) {
    const rows = sh && sh.rows;
    if (!rows || rows.length < 2) continue;
    const col = Object.create(null);
    rows[0].forEach((h, i) => {
      const k = String(h == null ? "" : h).trim();
      if (k && col[k] === undefined) col[k] = i;
    });
    const idx = (...names) => { for (const n of names) if (col[n] !== undefined) return col[n]; return undefined; };
    const iR = idx("骑手id", "骑手ID", "骑手Id");
    const iName = idx("姓名", "骑手姓名", "骑手名称");
    const iN = idx("站点名称", "团队名称", "站点");
    const iS = idx("站点ID", "站点id", "站点Id", "站点id");
    const iFull = idx("全天完单量", "完单量");
    const iPer = idx("时段完单量");
    if (iR === undefined) continue;
    for (const r of rows.slice(1)) {
      const rid = normId(r[iR]);
      if (!rid) continue;
      const site = iN === undefined ? "" : String(r[iN] == null ? "" : r[iN]).trim();
      const name = iName === undefined ? "" : String(r[iName] == null ? "" : r[iName]).trim();
      // 快照里的「站点id」常是 9.17534432E8 这类科学计数法，商圈片以站点名称为准
      const tid = (iS !== undefined ? normId(r[iS]) : "") || nameToId[site] || "";
      const orders = Math.max(iFull === undefined ? 0 : num(r[iFull]),
        iPer === undefined ? 0 : num(r[iPer]));
      const prev = byRid.get(rid);
      if (!prev || orders > prev.orders) {
        byRid.set(rid, {
          rid, name, site, orders, left: left.has(rid),
          area: (o.areaOf ? o.areaOf(tid, site) : "") || tid || ANY_SITE
        });
      }
    }
  }
  return [...byRid.values()];
}
/** 组装商圈片行与汇总行；两类人数在汇总行再跨片区按骑手全局去重，其余按片区相加。
 *  v3.37.0：净缺口 = 在职规模 − 规模目标；汇总行的净缺口只累加「缺口」（负数），
 *  某片区超编的人不能补别的片区的缺口，所以超编不参与汇总。 */
function computeScaleRows() {
  const s = state.scale;
  const ready = s.ready, onJobReady = s.onJobReady;
  const staffReady = !!s.staffReady;
  const areas = (s.areas && s.areas.length) ? s.areas : scaleAreaGroups(s.teams);
  s.areas = areas;
  const rows = areas.map((g) => {
    const m = manualRow(g.key);
    const effBase = ready ? (s.effective.get(g.key) || new Set()).size : null;
    const onJobBase = onJobReady ? (s.onJob.get(g.key) || new Set()).size : null;
    const effAdj = scaleAdj(g.key, "eff"), onJobAdj = scaleAdj(g.key, "onJob");
    const eff = effBase == null ? null : Math.max(0, effBase + effAdj);
    const onJob = onJobBase == null ? null : Math.max(0, onJobBase + onJobAdj);
    const firstRun = s.firstReady ? (s.firstRun.get(g.key) || new Set()).size : null;
    const dyn = { entry: 0, leave: 0, entry7: 0, leave7: 0 };
    for (const tid of g.teamIds) {
      const st = s.byTeam[tid] || {};
      dyn.entry += num(st.entry);
      dyn.leave += num(st.leave);
      dyn.entry7 += num(st.entry7);
      dyn.leave7 += num(st.leave7);
    }
    const first7 = s.first7 ? (s.first7.byArea.get(g.key) || 0) : null;
    const lost = s.lost || null;
    const lostToday = lost ? (lost.todayByArea.get(g.key) || 0) : null;
    const lost7 = lost ? (lost.weekByArea.get(g.key) || 0) : null;
    const target = manualNum(m.target), recruit = manualNum(m.recruit), gap = manualNum(m.gap);
    return {
      teamId: g.key, name: g.name, agency: g.agency,
      onJob, onJobBase, onJobAdj, effective: eff, effBase, effAdj,
      entry: staffReady ? dyn.entry : null,
      leave: staffReady ? dyn.leave : null,
      firstRun,
      entry7: staffReady ? dyn.entry7 : null,
      leave7: staffReady ? dyn.leave7 : null,
      first7,
      lostToday, lost7,
      target, recruit, gap,
      rate: onJob != null && target && target > 0 ? onJob / target : null,
      net: onJob != null && target !== null ? onJob - target : null
    };
  });
  const sum = (f, nullable) => {
    let has = false, v = 0;
    for (const r of rows) { const x = r[f]; if (x == null) continue; has = true; v += x; }
    return has ? v : (nullable ? null : 0);
  };
  const union = (map, ok) => {
    if (!ok) return null;
    const all = new Set();
    for (const set of map.values()) for (const rid of set) all.add(rid);
    return all.size;
  };
  const effAllBase = union(s.effective, ready);
  const onJobAllBase = union(s.onJob, onJobReady);
  const effAdjAll = scaleAdjSum("eff"), onJobAdjAll = scaleAdjSum("onJob");
  const effAll = effAllBase == null ? null : Math.max(0, effAllBase + effAdjAll);
  const onJobAll = onJobAllBase == null ? null : Math.max(0, onJobAllBase + onJobAdjAll);
  const firstAll = union(s.firstRun, s.firstReady);
  // v3.57.11：汇总行手填优先；没填才按商圈片合计（避免空汇总行无法直接改）
  const tb = s.manual[scaleWeek()] || {};
  const overTarget = manualNum(tb.target);
  const overRecruit = manualNum(tb.recruit);
  const overGap = manualNum(tb.gap);
  const target = overTarget != null ? overTarget : sum("target", true);
  // 汇总净缺口：只加负数（缺口），超编单独统计，不抵别的片区
  const nets = rows.map((r) => r.net).filter((v) => v != null);
  const netTotal = nets.length ? nets.reduce((a, v) => a + Math.min(v, 0), 0) : null;
  const surplus = nets.length ? nets.reduce((a, v) => a + Math.max(v, 0), 0) : null;
  const defAreas = rows.filter((r) => r.net != null && r.net < 0).length;
  const total = {
    teamId: "*", name: "", agency: scaleGlobalAgency(), isTotal: true,
    onJob: onJobAll, onJobBase: onJobAllBase, onJobAdj: onJobAdjAll,
    effective: effAll, effBase: effAllBase, effAdj: effAdjAll,
    entry: staffReady ? sum("entry") : null,
    leave: staffReady ? sum("leave") : null,
    firstRun: firstAll,
    entry7: staffReady ? sum("entry7") : null,
    leave7: staffReady ? sum("leave7") : null,
    first7: s.first7 ? s.first7.total : null,
    lostToday: s.lost ? s.lost.todayTotal : null,
    lost7: s.lost ? s.lost.weekTotal : null,
    target, recruit: overRecruit != null ? overRecruit : sum("recruit", true),
    gap: overGap != null ? overGap : sum("gap", true),
    rate: onJobAll != null && target && target > 0 ? onJobAll / target : null,
    net: netTotal, surplus, defAreas
  };
  return { rows, total };
}
function scaleCell(field, r) {
  const v = r[field];
  const attrs = ` data-row="${esc(r.teamId)}" data-cell="${field}"`;
  if (v == null) return { text: "—", cls: "num c-empty", attrs };
  if (field === "rate") {
    return {
      text: Math.round(v * 100) + "%", cls: "num", attrs,
      title: "规模达成率 = 在职规模 ÷ 规模目标"
    };
  }
  if (field === "net") {
    const cls = v < 0 ? " cell-neg" : (v > 0 ? " cell-pos" : "");
    const title = r.isTotal
      ? `汇总净缺口 = 各商圈片「在职规模 − 规模目标」里负数的合计 = ${int(v)}` +
        (r.surplus ? `；另有超编 +${int(r.surplus)} 人，不能抵其他商圈片的缺口` : "")
      : "净缺口 = 在职规模 − 规模目标";
    return { text: (v > 0 ? "+" : "") + int(v), cls: "num" + cls, attrs, title };
  }
  if (field === "onJob" || field === "effective") {
    const adj = field === "onJob" ? r.onJobAdj : r.effAdj;
    const base = field === "onJob" ? r.onJobBase : r.effBase;
    // v3.38.0：不再显示右上角蓝色增减上标，单元格直接显示调整后的最终人数
    const html = int(v);
    const tip = adj
      ? `自动 ${int(base)} ${adj > 0 ? "＋" : "−"} 手动 ${int(Math.abs(adj))} = ${int(v)}；右键可继续调整`
      : (r.isTotal ? "汇总 = 各商圈片合计（含手动增减）；请在明细行右键调整"
        : "右键可手动增加 / 减少 n 人");
    const cls = "num wf-adjable" + (r.isTotal ? " wf-adj-total" : "");
    // data-adj 用归一化值："effective" → "eff"，与 openScaleAdj 的判定一致（否则右键有效出勤规模会被误路由到在职规模）
    const adjKey = field === "effective" ? "eff" : field;
    return { text: int(v), html, cls, attrs: attrs + ` data-adj="${adjKey}"`, title: tip };
  }
  if (field === "lostToday" || field === "lost7" || field === "entry7" || field === "leave7" || field === "first7") {
    const has = num(v) > 0;
    const label = {
      lostToday: "今日流失", lost7: "近7天流失",
      entry7: "近7天入职", leave7: "近7天离职", first7: "近7天首跑"
    }[field];
    const tip = field === "lostToday" || field === "lost7"
      ? `${label}：最后跑单日 n，n+4 为流失日；点击查看骑手与流失前 7 天完单`
      : `${label}：T-7 ~ T-1（不含今天）逐日计算后求和；点击查看骑手明细`;
    return {
      text: int(v),
      cls: "num" + (has ? " wf-people" : "") + (field === "lostToday" || field === "lost7" ? " cell-lost" : ""),
      attrs: attrPlus(attrs, has, field),
      title: tip
    };
  }
  if (field === "entry" || field === "firstRun" || field === "leave") {
    const has = num(v) > 0;
    const cls = "num" + (has ? " wf-people" : "");
    const tip = has
      ? (field === "entry" ? "点击查看今日入职骑手明细"
        : field === "leave" ? "点击查看今日离职骑手明细" : "点击查看今日首跑骑手明细")
      : "";
    return { text: int(v), cls, attrs: attrPlus(attrs, has, field), title: tip };
  }
  return { text: int(v), cls: "num", attrs };
}
/** 有数值时给单元格挂「点开骑手明细」的标记，0 不挂（点了也没内容）。 */
function attrPlus(attrs, on, field) {
  return on ? attrs + ` data-people="${field}"` : attrs;
}
function scaleEditCell(r, field, numeric, isTotal) {
  const v = r[field];
  const txt = v == null ? "" : String(v);
  const tip = numeric ? "点击填写数字；留空表示未填" : "点击填写渠道名称";
  return `<td class="wf-edit${numeric ? " num" : ""}${txt ? "" : " empty"}"` +
    ` contenteditable="true" spellcheck="false" data-team="${esc(r.teamId)}"` +
    ` data-field="${field}" data-numeric="${numeric ? 1 : 0}"` +
    ` data-row="${esc(r.teamId)}" data-cell="${field}" title="${esc(tip)}">${esc(txt)}</td>`;
}
function scaleTextCell(field, text, cls) {
  return `<td class="${cls || ""}" title="${esc(text)}" data-cell="${field}">${esc(text || "—")}</td>`;
}
function scaleRowHtml(r, isTotal) {
  const s = state.scale;
  // v3.57.11：汇总行的规模目标 / 招募目标 / 招聘缺口也可直接手填（填了以汇总行为准）
  const numTotal = (field) => scaleEditCell(r, field, true, isTotal);
  const c = (field) => {
    const d = scaleCell(field, r);
    return `<td class="${d.cls}"${d.attrs}${d.title ? ` title="${esc(d.title)}"` : ""}>` +
      (d.html || esc(d.text)) + "</td>";
  };
  const bucket = state.scale.manual[scaleWeek()] || {};   // 只读，别为渲染创建空周次
  const first = isTotal
    ? scaleEditCell({ teamId: "*", channel: bucket.channel || "" }, "channel", false, true)
    : scaleTextCell("agency", r.agency, "name");
  const second = isTotal ? scaleTextCell("agency", r.agency, "name") : scaleTextCell("name", r.name, "name");
  return "<tr" + (isTotal ? ' class="wf-scale-total"' : "") + ">" + [
    first, second, numTotal("target"), c("onJob"), c("effective"), c("rate"), c("net"),
    c("entry"), c("firstRun"), c("leave"),
    c("lostToday"),
    c("entry7"), c("first7"), c("leave7"), c("lost7"),
    numTotal("recruit"), numTotal("gap")
  ].join("") + "</tr>";
}
/** v3.35.0：今日首跑逐人判定明细的计数（口径说明与浮层共用）。 */
function scaleDiagCount(status) {
  return (state.scale.firstDiag || []).filter((x) => x.status === status).length;
}
/** 近 7 天首跑：对 T-7~T-1 每一天都用「当天完单>0 且前 N 天无完单」的原定义各算一次，再求和。 */
let scaleFirst7Cache = { key: "", val: null };
function scaleFirstRun7(sheets, nameToId, today, histDays, opts) {
  const o = opts || {};
  const near = state.scale.nearDays || 7;
  const key = `${today}|${histDays}|${near}|${(sheets && sheets.length) || 0}|${o.todayRows ? o.todayRows.length : 0}`;
  if (scaleFirst7Cache.key === key && scaleFirst7Cache.val) return scaleFirst7Cache.val;
  const byArea = new Map();
  const people = [];
  let total = 0;
  for (let i = near; i >= 1; i--) {
    const day = shiftDay(today, -i);
    if (!day) continue;
    const todayRows = day === today ? o.todayRows : null;
    const diag = [];
    const map = scaleFirstRunFromSheets(
      sheets, nameToId, day, shiftDay(day, -histDays), shiftDay(day, -1),
      Object.assign({}, o, { todayRows, diag })
    );
    const seen = new Set();
    for (const set of map.values()) {
      for (const rid of set) {
        if (seen.has(rid)) continue;
        seen.add(rid);
        total++;
      }
    }
    for (const [area, set] of map) byArea.set(area, (byArea.get(area) || 0) + set.size);
    for (const d of diag) {
      if (d.status !== "new") continue;
      people.push({ rid: d.rid, name: d.name || "", area: d.area || ANY_SITE, day, orders: num(d.orders) });
    }
  }
  const val = { byArea, total, people };
  scaleFirst7Cache = { key, val };
  return val;
}

/** 把出勤明细（本月原始行 + 规模区间行）统一成 {rid, name, day, orders, teamId, siteName}。 */
function scaleLostRows() {
  const out = [];
  for (const r of state.attRows || []) {
    if (!r || r.per !== "全天" || !r.day) continue;
    if (num(r.orders) <= 0) continue;
    out.push({ rid: normId(r.rid), name: r.name || "", day: r.day, orders: num(r.orders), teamId: r.teamId, siteName: r.siteName || "" });
  }
  for (const sh of state.scale.sheets || []) {
    const rows = sh && sh.rows;
    if (!rows || rows.length < 2) continue;
    const col = Object.create(null);
    rows[0].forEach((h, i) => {
      const k = String(h == null ? "" : h).trim();
      if (k && col[k] === undefined) col[k] = i;
    });
    const iR = col["骑手ID"] != null ? col["骑手ID"] : col["骑手id"];
    const iD = col["考勤日期"] != null ? col["考勤日期"] : col["日期"];
    const iP = col["时段"];
    const iO = col["完单量"] != null ? col["完单量"] : col["时段完单量"];
    if (iR === undefined || iD === undefined || iO === undefined || iP === undefined) continue;
    const iS = col["站点ID"] != null ? col["站点ID"] : col["站点id"];
    const iN = col["站点名称"];
    const iNm = col["骑手姓名"] != null ? col["骑手姓名"] : col["骑手名称"];
    for (const r of rows.slice(1)) {
      if (String(r[iP] == null ? "" : r[iP]).trim() !== "全天") continue;
      if (num(r[iO]) <= 0) continue;
      const rid = normId(r[iR]);
      if (!rid) continue;
      const raw = String(r[iD] == null ? "" : r[iD]);
      const d8 = raw.replace(/\D/g, "").slice(0, 8);
      const day = /^\d{8}$/.test(d8) ? `${d8.slice(0, 4)}-${d8.slice(4, 6)}-${d8.slice(6, 8)}` : raw.slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
      out.push({
        rid,
        name: iNm === undefined ? "" : String(r[iNm] == null ? "" : r[iNm]).trim(),
        day, orders: num(r[iO]), teamId: normId(r[iS]),
        siteName: iN === undefined ? "" : String(r[iN] == null ? "" : r[iN]).trim()
      });
    }
  }
  return out;
}

/** 流失：先取骑手最后一次跑单日 n，n+4 即流失日；
 *  今日流失 = 流失日 = T0；近7天流失 = 流失日落在 T-7 ~ T-1（每天单独计数后求和）。
 *  只统计近 30 天有过完单的骑手（新人 / 从没跑过的不算）。 */
function scaleLostStats(rows, teams, today) {
  const byRider = new Map();
  for (const x of rows || []) {
    if (!x.rid || !x.day) continue;
    let r = byRider.get(x.rid);
    if (!r) byRider.set(x.rid, r = { name: x.name || "", lastDay: "", area: "", days: new Map() });
    r.days.set(x.day, Math.max(num(r.days.get(x.day)), num(x.orders)));
    if (!r.name && x.name) r.name = x.name;
    if (!r.lastDay || x.day > r.lastDay) {
      r.lastDay = x.day;
      r.area = scaleAreaKey(x.teamId, x.siteName, teams) || ANY_SITE;
    }
  }
  const d7 = shiftDay(today, -(state.scale.nearDays || 7));
  const todayByArea = new Map(), weekByArea = new Map();
  const people = [];
  let todayTotal = 0, weekTotal = 0;
  for (const [rid, info] of byRider) {
    const lostDay = shiftDay(info.lastDay, 4);
    if (!lostDay || lostDay > today) continue;
    const series = [];
    for (let i = 7; i >= 1; i--) {
      const day = shiftDay(lostDay, -i);
      series.push({ day, orders: num(info.days.get(day)) });
    }
    const isToday = lostDay === today;
    const isWeek = lostDay >= d7 && lostDay < today;
    if (!isToday && !isWeek) continue;
    people.push({ rid, name: info.name, area: info.area, lastDay: info.lastDay, lostDay, series, today: isToday });
    if (isToday) {
      todayTotal++;
      todayByArea.set(info.area, (todayByArea.get(info.area) || 0) + 1);
    }
    if (isWeek) {
      weekTotal++;
      weekByArea.set(info.area, (weekByArea.get(info.area) || 0) + 1);
    }
  }
  return { todayByArea, weekByArea, todayTotal, weekTotal, people, riders: byRider.size };
}

const SCALE_FIRST_STATUS = {
  new: ["计入首跑", "sfd-ok"],
  old: ["窗口内有完单", "sfd-old"],
  "no-order": ["今日完单=0", "sfd-no"],
  left: ["已离职 / 非在职", "sfd-left"]
};
function firstDetailRows(q) {
  const list = (state.scale.firstDiag || []).slice();
  const kw = String(q || "").trim().toLowerCase();
  if (!kw) return list;
  return list.filter((x) => String(x.name || "").toLowerCase().includes(kw)
    || String(x.rid).includes(kw) || String(x.area || "").includes(kw)
    || String(hunterOf(x.rid)).toLowerCase().includes(kw));
}
function renderFirstDetail() {
  const box = $("sfd-body"), sum = $("sfd-sum");
  if (!box) return;
  const diag = state.scale.firstDiag || [];
  if (sum) {
    sum.textContent = diag.length
      ? `今日实时考勤快照 ${diag.length} 人 ｜ 计入首跑 ${scaleDiagCount("new")} ｜ ` +
        `窗口内已有完单 ${scaleDiagCount("old")} ｜ 今日完单=0 ${scaleDiagCount("no-order")} ｜ ` +
        `离职排除 ${scaleDiagCount("left")} ｜ 对比窗口 T-${state.scale.firstDays}~T-1`
      : "没有取到今日实时考勤快照（exportAttendance/1.0）：点「立即刷新」重试；" +
        "对比窗口（T-N~T-1）内有过完单的骑手也不算首跑。";
  }
  const q = $("sfd-search") ? $("sfd-search").value : "";
  const rows = firstDetailRows(q);
  box.innerHTML = rows.length ? rows.map((x) => {
    const st = SCALE_FIRST_STATUS[x.status] || ["未知", ""];
    const why = x.status === "old" ? `最近一次完单 ${esc(x.lastDay || "—")}`
      : x.status === "new" ? "对比窗口内从未有完单"
      : x.status === "no-order" ? "今日有出勤但完单量为 0"
      : "人资名单里有离职时间或状态非在职";
    const hunter = hunterOf(x.rid);
    return `<tr class="${st[1]}"><td class="sfd-name">${esc(x.name || "未命名")}<em>${esc(x.rid)}</em></td>` +
      `<td>${esc(x.area || "未识别站点")}</td>` +
      `<td class="sp-company${!hunter ? " is-unknown" : hunter === "自招" ? " is-self" : ""}">${esc(hunter || "—")}</td>` +
      `<td>${int(x.orders)}</td>` +
      `<td>${st[0]}</td><td class="sfd-why">${why}</td></tr>`;
  }).join("") : `<tr><td colspan="6" class="c-empty">没有取到数据，或没有匹配的骑手</td></tr>`;
}
function openFirstDetail() {
  const p = $("scale-first-pop");
  if (!p) return;
  closeScaleSettings();
  const s = $("sfd-search");
  if (s) s.value = "";
  renderFirstDetail();
  p.hidden = false;
}
function closeFirstDetail() { const p = $("scale-first-pop"); if (p) p.hidden = true; }
function bindFirstDetail() {
  const tb = $("wf-scale-table"), p = $("scale-first-pop");
  if (!tb || !p) return;
  tb.addEventListener("click", (e) => {
    const th = e.target && e.target.closest ? e.target.closest("[data-first-detail]") : null;
    if (th) { e.stopPropagation(); openFirstDetail(); }
  });
  for (const id of ["sfd-close", "sfd-done"]) {
    const el = $(id);
    if (el) el.addEventListener("click", closeFirstDetail);
  }
  const search = $("sfd-search");
  if (search) search.addEventListener("input", renderFirstDetail);
  document.addEventListener("click", (e) => {
    if (p.hidden || p.contains(e.target)) return;
    if (e.target && e.target.closest && e.target.closest("[data-first-detail]")) return;
    closeFirstDetail();
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !p.hidden) closeFirstDetail(); });
}
// ------------------------------------- v3.37.0 三类人数的骑手明细 / 两类规模的手动增减
const SCALE_PEOPLE = {
  entry: { title: "今日入职", col: "入职时间", tip: "人资名单 entryTime 为今天" },
  leave: { title: "今日离职", col: "离职时间", tip: "人资名单 leaveTime 为今天；右侧给出离职前 7 天逐日完单" },
  firstRun: { title: "今日首跑", col: "今日完单", tip: "今日完单>0 且对比窗口内从无完单" },
  entry7: { title: "近7天入职", col: "入职时间", tip: "entryTime 落在 T-7 ~ T-1" },
  leave7: { title: "近7天离职", col: "离职时间", tip: "leaveTime 落在 T-7 ~ T-1；右侧给出离职前 7 天逐日完单" },
  first7: { title: "近7天首跑", col: "首跑日 / 完单", tip: "T-7 ~ T-1 每天按首跑定义判定后求和" },
  lostToday: { title: "今日流失", col: "流失日", tip: "最后跑单日 n，n+4 为流失日；取流失日=今天" },
  lost7: { title: "近7天流失", col: "流失日", tip: "流失日落在 T-7 ~ T-1（逐日计数后求和）" }
};
const SCALE_LOST_KINDS = { lostToday: 1, lost7: 1 };
let peopleState = { kind: "entry", key: "*" };
function scaleAreaNameOf(key) {
  if (!key || key === "*") return "全部商圈片";
  const g = (state.scale.areas || []).find((x) => x.key === key);
  return g ? g.name : key;
}
/** 站点 id → 商圈片（人资名单只有 departmentId，要用站点列表翻译成商圈片）。 */
function scaleAreaOfTeam(tid) {
  const id = normId(tid);
  const t = (state.scale.teams || []).find((x) => normId(x.id) === id);
  return t ? scaleAreaOfSite(t.name) : "";
}
/** v3.58.51：拉「骑手管理 → 离职申请」列表，按骑手 id 记录期望 / 协议离职时间与申请状态。
 *  数据源与「今日待办 · 离职待审核」同一个接口（knightSepAgrmtFsWeb.listPage）。 */
function resignDayOf(v) {
  if (v == null || v === "") return "";
  const s = String(v);
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return "";
  const d = new Date(n < 1e12 ? n * 1000 : n);
  if (isNaN(d.getTime())) return "";
  const p = (x) => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
async function loadResignations(gen) {
  try {
    const rows = [];
    let total = 0;
    for (let p = 1; p <= 10; p++) {
      const j = await request(API_RESIGN_LIST, "POST", { params: { request: {
        pageIndex: p, pageSize: 100, condition: {}
      } } });
      const d = (j && j.result && j.result.data) || {};
      const list = Array.isArray(d.data) ? d.data : [];
      total = num(d.total);
      rows.push(...list);
      if (!list.length || rows.length >= total) break;
      await sleep(250);
    }
    if (gen && gen !== state.gen) return;
    const map = new Map();
    // v3.58.52：预离职 = 期望离职时间晚于「昨天」且申请仍有效（已撤回 / 已同意撤销 / 已拒绝不算）
    const yest = shiftDay(todayYmd(), -1);
    const effective = (s) => !/已撤回|已同意撤销|已撤销|已拒绝|已驳回/.test(String(s || ""));
    const score = (x) => (x.future ? 2 : 0) + (x.pending ? 1 : 0);
    for (const r of rows) {
      const rid = normId(r.knightId);
      if (!rid) continue;
      const stateName = String(r.stateName || "");
      const rec = {
        expect: resignDayOf(r.expectSeparationAt),
        agreement: resignDayOf(r.separationAt),
        init: resignDayOf(r.initiatingAt),
        state: stateName || String(r.stateCode || ""),
        site: String(r.currentDeptName || ""),
        mobile: String(r.knightMobile || ""),
        pending: String(r.stateCode || "") === "created" || /待审核/.test(stateName)
      };
      rec.future = !!(rec.expect && rec.expect > yest && effective(rec.state));
      const prev = map.get(rid);
      if (!prev) { map.set(rid, rec); continue; }
      // 同一骑手多条申请：优先「未来且有效」，其次待审核，再按发起时间
      if (score(rec) > score(prev) || (score(rec) === score(prev) && rec.init > prev.init)) map.set(rid, rec);
    }
    state.resignMap = map;
    state.resignReady = true;
    state.resignErr = "";
    try { applyData(); } catch (e) { /* 主表还没建好时忽略 */ }
    const p = $("scale-people");
    if (p && !p.hidden) renderScalePeople();
  } catch (e) {
    state.resignErr = String((e && e.message) || e);
  }
}
/** 骑手 → 日完单（Map<day, orders>），供流失 / 离职的「前 7 天」共用。
 *  数据来自 scaleLostRows()（本月出勤明细 + 规模区间导出），按 attRows/sheets 长度做缓存。 */
let scaleDayOrdersCache = { key: "", map: null };
function scaleDayOrders() {
  const key = `${state.month}|${(state.attRows || []).length}|${(state.scale.sheets || []).length}|${state.attReady ? 1 : 0}|${state.loadedAt || ""}|${state.scale.nearDays || 0}`;
  if (scaleDayOrdersCache.key === key) return scaleDayOrdersCache.map;
  const map = new Map();
  try {
    for (const x of scaleLostRows()) {
      if (!x.rid || !x.day) continue;
      if (!map.has(x.rid)) map.set(x.rid, new Map());
      const m = map.get(x.rid);
      m.set(x.day, (m.get(x.day) || 0) + num(x.orders));
    }
  } catch (e) { /* 数据未就绪时返回空表 */ }
  scaleDayOrdersCache = { key, map };
  return map;
}

/** 今日入职 / 离职：人资名单里 entryTime / leaveTime 落在今天的骑手。 */
function scaleStaffPeople(kind, key) {
  const today = todayYmd();
  const ranged = kind === "entry7" || kind === "leave7";
  const near = state.scale.nearDays || 7;
  const from = ranged ? shiftDay(today, -near) : today;
  const to = ranged ? shiftDay(today, -1) : today;
  const isEntry = kind === "entry" || kind === "entry7";
  const out = [];
  for (const s of staffMap(state.staffList || []).values()) {
    const raw = String((isEntry ? s.entryTime : s.leaveTime) || "");
    const day = raw.slice(0, 10);
    if (day < from || day > to) continue;
    const area = scaleAreaOfTeam(s.departmentId) || "未识别站点";
    if (key && key !== "*" && area !== key) continue;
    const rid = normId(s.knightId == null ? s.id : s.knightId);
    const item = {
      rid,
      name: String(s.staffName || s.knightName || ""),
      area, time: raw.slice(5, 16).replace("T", " "), orders: null
    };
    // v3.57.98：离职骑手也给「近 7 天订单明细」，口径 = 离职日前 7 天（与流失的「流失前 7 天」一致）
    if (!isEntry && day) {
      const dm = scaleDayOrders().get(rid);
      const series = [];
      for (let i = 7; i >= 1; i--) {
        const d = shiftDay(day, -i);
        series.push({ day: d, orders: dm ? num(dm.get(d)) : 0 });
      }
      item.series = series;
      item.leaveDay = day;
      item.lastDay = dm ? ([...dm.keys()].filter((x) => x < day).sort().pop() || "") : "";
    }
    out.push(item);
  }
  return out;
}
/** 今日首跑：直接复用逐人判定明细里「计入首跑」的那批人。 */
function scaleFirstPeople(key) {
  return (state.scale.firstDiag || [])
    .filter((x) => x.status === "new" && (!key || key === "*" || x.area === key))
    .map((x) => ({ rid: x.rid, name: x.name, area: x.area, time: "", orders: x.orders }));
}
/** 各口径下的骑手明细列表。 */
function scalePeopleList(kind, key) {
  if (kind === "firstRun") return scaleFirstPeople(key);
  if (kind === "first7") {
    const p = state.scale.first7;
    return ((p && p.people) || []).filter((x) => !key || key === "*" || x.area === key)
      .map((x) => ({ rid: x.rid, name: x.name, area: x.area, time: `${x.day} · ${int(x.orders)} 单`, orders: x.orders }));
  }
  if (kind === "lostToday" || kind === "lost7") {
    const lost = state.scale.lost;
    return ((lost && lost.people) || [])
      .filter((x) => (kind === "lostToday" ? x.today : !x.today))
      .filter((x) => !key || key === "*" || x.area === key);
  }
  return scaleStaffPeople(kind, key);
}
function scaleSeriesHtml(series) {
  return (series || []).map((s) => {
    const d = String(s.day || "").slice(5);
    return `<span class="lost-cell${num(s.orders) ? "" : " is-zero"}">${esc(d)}<b>${int(s.orders)}</b></span>`;
  }).join("");
}
function scalePeopleRows() {
  const { kind, key } = peopleState;
  const list = scalePeopleList(kind, key);
  const q = String(($("sp-search") || {}).value || "").trim().toLowerCase();
  const hit = !q ? list : list.filter((x) =>
    String(x.name || "").toLowerCase().includes(q) || String(x.rid).includes(q)
    || String(x.area || "").toLowerCase().includes(q)
    || String(hunterOf(x.rid)).toLowerCase().includes(q));
  return hit.sort((a, b) =>
    String(a.area || "").localeCompare(String(b.area || ""), "zh-CN")
    || String(a.name || a.rid).localeCompare(String(b.name || b.rid), "zh-CN"));
}
function renderScalePeople() {
  const p = $("scale-people");
  if (!p) return;
  const { kind, key } = peopleState;
  const meta = SCALE_PEOPLE[kind] || SCALE_PEOPLE.entry;
  const all = scalePeopleList(kind, key);
  const rows = scalePeopleRows();
  const title = $("sp-title");
  const nearN = int(state.scale.nearDays || 7);
  const metaTitle = String(meta.title || "").replace("近7天", `近${nearN}天`);
  if (title) title.textContent = `${metaTitle} · ${scaleAreaNameOf(key)} · ${all.length} 人`;
  const sum = $("sp-sum");
  if (sum) {
    sum.textContent = `${metaTitle}共 ${all.length} 人 ｜ 口径：${String(meta.tip).replace("T-7", `T-${nearN}`)}` +
      (all.length ? `；按商圈片列出，点表格里某个片区的数字只看该片区，点汇总行看全部。` : "。");
  }
  const col = $("sp-col4");
  if (col) col.textContent = meta.col;
  const lostKind = !!SCALE_LOST_KINDS[kind];
  const leaveKind = kind === "leave" || kind === "leave7";
  const seriesKind = lostKind || leaveKind;
  const col5 = $("sp-col5");
  if (col5) {
    col5.hidden = !seriesKind;
    col5.textContent = lostKind ? "流失前 7 天完单" : "离职前 7 天完单";
  }
  const hint = $("sp-hint");
  if (hint) hint.textContent = ((kind === "firstRun" || kind === "first7")
    ? "历史按骑手全局对比（换站点不算首跑），已排除离职状态"
    : (leaveKind ? "来源：人资综合服务 → 成员管理；右侧为离职日前 7 天逐日完单" : "来源：人资综合服务 → 成员管理（全部状态）"))
    + (state.resignReady ? "；预离职时间取离职申请的期望离职时间，只显示晚于昨天的有效申请（悬停看申请状态 / 协议离职时间）" : "；离职申请读取中…");
  const box = $("sp-body");
  if (!box) return;
  box.innerHTML = rows.length ? rows.map((x) => {
    const c4 = lostKind
      ? `${esc(x.lostDay || "—")}<em>最后跑单 ${esc(x.lastDay || "—")}</em>`
      : (kind === "firstRun" || kind === "first7") ? esc(x.time || "—") : esc(x.time || "—");
    const c5 = seriesKind ? `<td class="lost-series">${scaleSeriesHtml(x.series)}</td>` : "";
    const hunter = hunterOf(x.rid);
    const hunterCell = `<td class="sp-company${!hunter ? " is-unknown" : hunter === "自招" ? " is-self" : ""}"` +
      ` title="${hunter ? esc(hunter === "自招" ? "线索结果明细里没有人资商，按自招" : "人资商：" + hunter) : "线索数据未取到"}">` +
      `${esc(hunter || "—")}</td>`;
    // v3.58.51：预离职时间 = 离职申请里的「期望离职时间」
    const rj = state.resignMap.get(String(x.rid));
    const rjTip = rj ? `申请状态：${rj.state || "—"}｜发起：${rj.init || "—"}｜协议离职：${rj.agreement || "—"}｜站点：${rj.site || "—"}｜手机：${rj.mobile || "—"}` : "";
    // v3.58.52：与主表同口径 —— 只显示晚于昨天的有效预离职；历史申请放进悬停提示
    const rjCell = !state.resignReady
      ? '<td class="sp-resign is-unknown">…</td>'
      : (rj && rj.future)
        ? `<td class="sp-resign res-hot" title="${esc(rjTip)}">${esc(rj.expect)}` +
          (rj.state && !rj.pending ? `<em>${esc(rj.state)}</em>` : "") + `</td>`
        : `<td class="sp-resign${rj ? " is-unknown" : ""}"${rjTip ? ` title="${esc(rjTip)}"` : ""}>—</td>`;
    return `<tr>` +
      `<td class="sfd-name">${esc(x.name || "未命名")}<em>${esc(x.rid)}</em></td>` +
      `<td>${esc(x.rid)}</td><td>${esc(x.area || "未识别站点")}</td>` +
      hunterCell + rjCell + `<td>${c4}</td>${c5}</tr>`;
  }).join("")
    : `<tr><td colspan="${seriesKind ? 7 : 6}" class="c-empty">没有匹配的骑手</td></tr>`;
}
function openScalePeople(kind, key) {
  const p = $("scale-people");
  if (!p) return;
  closeScaleSettings(); closeScaleAdj(); closeFirstDetail(); closePop();
  peopleState = { kind: SCALE_PEOPLE[kind] ? kind : "entry", key: key || "*" };
  const s = $("sp-search");
  if (s) s.value = "";
  renderScalePeople();
  p.hidden = false;
}
function closeScalePeople() { const p = $("scale-people"); if (p) p.hidden = true; }
function bindScalePeople() {
  const tb = $("wf-scale-table"), p = $("scale-people");
  if (!tb || !p) return;
  tb.addEventListener("click", (e) => {
    const td = e.target && e.target.closest ? e.target.closest("td[data-people]") : null;
    if (!td) return;
    e.stopPropagation();
    openScalePeople(td.dataset.people, td.dataset.row);
  });
  for (const id of ["sp-close", "sp-done"]) {
    const el = $(id);
    if (el) el.addEventListener("click", closeScalePeople);
  }
  const search = $("sp-search");
  if (search) search.addEventListener("input", renderScalePeople);
  document.addEventListener("click", (e) => {
    if (p.hidden || p.contains(e.target)) return;
    if (e.target && e.target.closest && e.target.closest("td[data-people]")) return;
    closeScalePeople();
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !p.hidden) closeScalePeople(); });
}
const adjState = { key: "", field: "onJob" };
function adjFieldLabel(field) { return field === "eff" ? "有效出勤规模" : "在职规模"; }
function renderAdjSum() {
  const box = $("adj-sum");
  const { key, field } = adjState;
  const base = field === "eff"
    ? (state.scale.effective.get(key) || new Set()).size
    : (state.scale.onJob.get(key) || new Set()).size;
  const adj = scaleAdj(key, field);
  const now = Math.max(0, base + adj);
  const t = $("adj-title");
  if (t) t.textContent = `${adjFieldLabel(field)} · ${scaleAreaNameOf(key)}`;
  if (!box) return;
  let html = `自动取数 <b>${int(base)}</b> 人` +
    (adj ? ` ${adj > 0 ? "＋" : "−"} 手动 <b>${int(Math.abs(adj))}</b> 人` : "（暂未手动调整）") +
    ` = 当前 <b>${int(now)}</b> 人`;
  // v3.38.0：在职规模增减会同步到同片区有效出勤规模，提示用户
  if (field === "onJob") html += `<div class="adj-synced">在职规模增减会同步到同片区「有效出勤规模」</div>`;
  box.innerHTML = html;
}
function openScaleAdj(td) {
  const p = $("scale-adj");
  if (!p) return;
  adjState.key = td.dataset.row;
  adjState.field = td.dataset.adj === "eff" ? "eff" : "onJob";
  closeScaleSettings(); closeScalePeople(); closeFirstDetail(); closePop();
  renderAdjSum();
  const n = $("adj-n");
  if (n) n.value = "1";
  p.hidden = false;
  const r = td.getBoundingClientRect();
  const w = p.offsetWidth || 306, h = p.offsetHeight || 200;
  const x = Math.min(Math.max(8, r.left), Math.max(8, window.innerWidth - w - 8));
  let y = r.bottom + 6;
  if (y + h > window.innerHeight - 8) y = Math.max(8, r.top - h - 6);
  p.style.left = Math.round(x) + "px";
  p.style.top = Math.round(y) + "px";
}
function closeScaleAdj() { const p = $("scale-adj"); if (p) p.hidden = true; }
function applyScaleAdj(sign) {
  const nEl = $("adj-n");
  const n = Math.max(1, Math.round(Math.abs(Number(nEl && nEl.value) || 0)) || 1);
  const cur = scaleAdj(adjState.key, adjState.field);
  setScaleAdj(adjState.key, adjState.field, cur + sign * n);
  // v3.38.0：在职规模增减时，同商圈片的有效出勤规模同步增减相同人数
  if (adjState.field === "onJob") {
    const effCur = scaleAdj(adjState.key, "eff");
    setScaleAdj(adjState.key, "eff", effCur + sign * n);
  }
  renderScale();
  renderAdjSum();
}
function resetScaleAdj() {
  setScaleAdj(adjState.key, adjState.field, 0);
  if (adjState.field === "onJob") setScaleAdj(adjState.key, "eff", 0);
  renderScale();
  renderAdjSum();
}
function bindScaleAdj() {
  const tb = $("wf-scale-table"), p = $("scale-adj");
  if (!tb || !p) return;
  tb.addEventListener("contextmenu", (e) => {
    const td = e.target && e.target.closest ? e.target.closest("td[data-adj]") : null;
    if (!td) return;
    e.preventDefault();
    if (td.dataset.row === "*") {
      showNotice("汇总行 = 各商圈片合计（含手动增减），请在商圈片明细行上右键调整。", "blue");
      return;
    }
    openScaleAdj(td);
  });
  for (const id of ["adj-close"]) {
    const el = $(id);
    if (el) el.addEventListener("click", closeScaleAdj);
  }
  const plus = $("adj-plus"), minus = $("adj-minus"), reset = $("adj-reset");
  if (plus) plus.addEventListener("click", () => applyScaleAdj(1));
  if (minus) minus.addEventListener("click", () => applyScaleAdj(-1));
  if (reset) reset.addEventListener("click", resetScaleAdj);
  const n = $("adj-n");
  if (n) n.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); applyScaleAdj(1); } });
  document.addEventListener("click", (e) => {
    if (p.hidden || p.contains(e.target)) return;
    if (e.target && e.target.closest && e.target.closest("td[data-adj]")) return;
    closeScaleAdj();
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !p.hidden) closeScaleAdj(); });
}
function renderScale() {
  const box = $("wf-scale-table");
  if (!box) return;
  const s = state.scale;
  if (!s.teams.length) s.teams = scaleTeamsWithAgency(scaleTeamsFromBills());
  const week = scaleWeek();
  s.week = week;
  const targetHead = scaleTargetHead(week);
  const heads = [
    ["渠道名称", "grp-d"], ["商圈片信息", "grp-d"], [targetHead, "grp-a"],
    ["在职规模", "grp-a"], [`${scaleRangeDays()}天有效出勤规模 ${scaleShortRange()}`, "grp-a"],
    ["规模达成率", "grp-a"], ["净缺口", "grp-c"],
    ["今日入职", "grp-b"], ["今日首跑", "grp-b"], ["今日离职", "grp-b"],
    ["今日流失", "grp-b"],
    [`近${int(s.nearDays || 7)}天入职`, "grp-b"], [`近${int(s.nearDays || 7)}天首跑`, "grp-b"],
    [`近${int(s.nearDays || 7)}天离职`, "grp-b"], [`近${int(s.nearDays || 7)}天流失`, "grp-b"],
    ["招募目标", "grp-b"], ["渠道招聘缺口", "grp-c"]
  ];
  const subs = ["代理商名称", "商圈片名称", ...heads.slice(2).map((h) => h[0])];
  const cols = [11, 13, 6, 6, 10, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 7, 8];
  const lostReady = !!(s.ready || s.onJobReady || s.firstReady);
  const lostRows = (lostReady && ((state.attRows && state.attRows.length) || (s.sheets && s.sheets.length)))
    ? scaleLostRows() : null;
  try { s.lost = lostRows && lostRows.length ? scaleLostStats(lostRows, s.teams, todayYmd()) : null; }
  catch (e) {
    try { console.warn("[lost] 流失计算失败", e); } catch (x) { /* ignore */ }
    s.lost = null;
  }
  const { rows, total } = computeScaleRows();
  const colgroup = "<colgroup>" + cols.map((w) => `<col style="width:${w}%">`).join("") + "</colgroup>";
  // v3.35.0：「今日首跑」主表头 / 副表头可点，打开逐人判定明细自查
  const clickAttr = ' data-first-detail="1" title="点击查看今日首跑逐人判定明细"';
  const head = "<thead><tr>" + heads.map(([t, g], i) => {
    const title = i === 8 ? clickAttr
      : i === 2 ? ' contenteditable="true" spellcheck="false" data-scale-head="target" title="点击修改标题（默认 规模目标 Wxx），按周次记忆"'
      : (i >= 10 && i <= 12 ? ' title="含今天：T-6 ~ T0（今日 + 前 6 天）"' : "");
    return `<th class="${g}"${title}>${esc(t)}</th>`;
  }).join("") + "</tr></thead>";
  const subhead = '<tbody><tr class="wf-scale-subhead">' + subs.map((t, i) =>
    `<th class="${heads[i][1]}"${i === 8 ? clickAttr : i === 2 ? ' data-scale-head-sub="target"' : ""}>${esc(t)}</th>`).join("") + "</tr></tbody>";
  // v3.33.0：按参考图「上半渠道汇总 1 行 / 下半代理商名称 · 商圈片名称明细 N 行」，
  // 渠道汇总行紧跟主表头，明细子表头移到汇总行下面（原来第 2 / 3 行对调）。
  const totalBody = "<tbody>" + scaleRowHtml(total, true) + "</tbody>";
  const detailBody = "<tbody>" + (rows.length ? rows.map((r) => scaleRowHtml(r, false)).join("")
    : `<tr><td colspan="17" class="c-empty">没有取到商圈片，点「立即刷新」重试</td></tr>`) + "</tbody>";
  box.innerHTML = colgroup + head + totalBody + subhead + detailBody;

  const title = $("wf-scale-title");
  if (title) {
    title.innerHTML = `规模汇总 · ${esc(week)} · 统计区间 ${esc(s.start)} ~ ${esc(s.end)}` +
      ` · 按商圈片聚合（${int(rows.length)} 个商圈片 / ${int((s.teams || []).length)} 站点）` +
      `<span class="wf-scale-sub">口径：${esc(SCALE_MODE_LABEL[s.mode] || SCALE_MODE_LABEL.any)}` +
      ` · 在职规模 T-${s.onJobDays}~T-1（${esc(scaleShortOnJobRange())}）全天有效出勤` +
      ` · 今日首跑对比 T-${s.firstDays}~T-1（${esc(scaleShortFirstRange())}）新增` +
      ` · 今日骑手 ${s.liveToday ? "T0 实时考勤快照" : "当天明细"}` +
      ` · 两类规模均已排除离职` +
      (s.attAt ? ` · 出勤数据 ${esc(s.attAt)}` : "") + "</span>";
  }
  const note = $("wf-scale-note");
  if (note) {
    note.innerHTML = `<b>口径</b>：<b>${esc(heads[4][0])}</b> = 所选区间内至少 1 天有效的骑手，` +
      `按「商圈片＋骑手」去重、汇总行再跨片区去重，<b>排除人资名单里已离职 / 非在职状态</b>；` +
      `<b>在职规模</b> = T-${s.onJobDays}~T-1（${esc(scaleShortOnJobRange())}）考勤明细里「全天」行有效的骑手去重，同样排除离职；` +
      `明细行按商圈片聚合（站点名映射到商圈片，未识别的按站点自成一组）。` +
      `今日入职 / 离职 = 人资名单 <code>entryTime / leaveTime</code> 为今天；` +
      `<b>今日流失 / 近7天流失</b> = 先取骑手最后一次跑单日 n，<b>n+4 天即流失日</b>；` +
      `今日 = 流失日期是今天，近N天 = 流失日期落在 T-N~T-1（每天单独判定再求和）；只算近 30 天（T-30~T0）内有过完单的骑手，数据与规模汇总共用同一批出勤明细；` +
      `<b>近N天入职 / 离职</b> = 前 N 个完整日（T-N ~ T-1，<u>不含今天</u>，N 可在规模设置里改，默认 7）内 entryTime / leaveTime 落在当天的骑手数之和；` +
      `<b>近N天首跑</b> = T-N ~ T-1（<u>不含今天</u>）每一天都按「当天完单量&gt;0，且该日往前 T-${s.firstDays}~T-1 内没有完单」单独判定，再把 7 天求和（同一骑手在不同天各算一次）；` +
      `<b>今日首跑</b> = 今日「完单量&gt;0」的出勤骑手里，T-${s.firstDays}~T-1（${esc(scaleShortFirstRange())}）` +
      `从未有过完单的「新增」骑手，历史按骑手全局对比（换站点 / 商圈片不算新增）、按今日所在商圈片计数` +
      `、汇总行再跨片区去重，同样排除离职；` +
      `<b>规模达成率 = 在职规模 ÷ 规模目标</b>，<b>净缺口 = 在职规模 − 规模目标</b>；` +
      `汇总行的净缺口<b>只累加缺口（负数）</b>，某片区超编的人不抵别的片区缺口` +
      (total.surplus ? `（当前超编场景合计 +${int(total.surplus)} 人，未参与汇总）` : "") + `。` +
      `<b>在职规模 / ${esc(heads[4][0])}</b> 单元格<u>右键</u>可手动增加 / 减少 n 人（按 ${esc(week)}、按商圈片记在本机，汇总行自动合计）；` +
      `点 <b>今日入职 / 今日首跑 / 今日离职</b> 的数字可看骑手明细。` +
      `浅黄格（渠道名称 / 规模目标 / 招募目标 / 渠道招聘缺口）点击即可填写，按 ${esc(week)} 记在本机；` +
      `表头「${esc(targetHead)}」也可点击直接改标题（按 ${esc(week)} 记忆，留空恢复默认）；` +
      `汇总行也能直接填，填了以汇总行为准，没填则自动按片区合计。` +
      `数据源：站点列表 / 人资名单 / 线索结果明细 / 历史出勤明细 ` +
      `<code>exportStatisticsDetail</code>（T-N~T-1）＋ 今日实时考勤快照 ` +
      `<code>exportAttendance/1.0</code>（T0，与「出勤达成」同源，含当天累计完单量，快照失败才回退当天明细）。` +
      `<br><b>今日首跑自查</b>：点表头「今日首跑」看逐人判定；` +
      (s.firstDiag && s.firstDiag.length
        ? `今日实时快照 ${int(s.firstDiag.length)} 人 → 计入 ${int(scaleDiagCount("new"))} 人 / ` +
          `对比窗口内已有完单 ${int(scaleDiagCount("old"))} 人 / 今日完单=0 ${int(scaleDiagCount("no-order"))} 人 / ` +
          `离职排除 ${int(scaleDiagCount("left"))} 人。`
        : `今日实时考勤快照暂未取到，点「立即刷新」重试；首跑会显示「—」或 0。`) +
      (s.loading ? ` <span class="wf-scale-loading">正在读取汇总数据…</span>` : "") +
      (s.err ? ` <span class="wf-scale-loading">汇总取数提示：${esc(s.err)}（其余数据不受影响）</span>` : "");
  }
}
/** 手填后只改派生格，不整表重绘，编辑焦点不会被抢走。 */
function updateScaleDerived() {
  const sc = state.scale;
  const lostRows = ((state.attRows && state.attRows.length) || (sc.sheets && sc.sheets.length))
    ? scaleLostRows() : null;
  try { sc.lost = lostRows && lostRows.length ? scaleLostStats(lostRows, sc.teams, todayYmd()) : null; }
  catch (e) {
    try { console.warn("[lost] 流失计算失败", e); } catch (x) { /* ignore */ }
    sc.lost = null;
  }
  const { rows, total } = computeScaleRows();
  const byId = Object.create(null);
  for (const r of rows) byId[r.teamId] = r;
  const tds = document.querySelectorAll("#wf-scale-table td.wf-scale-total-cell, #wf-scale-table td[data-cell]");
  const bucket = state.scale.manual[scaleWeek()] || {};
  for (const td of tds) {
    if (td.classList.contains("wf-edit")) {
      // v3.57.11：汇总行没手填时，规模目标 / 招募目标 / 招聘缺口跟随片区合计实时更新
      if (td.dataset.team === "*" && td.dataset.cell && td.dataset.cell !== "channel"
          && document.activeElement !== td && manualNum(bucket[td.dataset.cell]) == null) {
        const v = total[td.dataset.cell];
        td.textContent = v == null ? "" : int(v);
        td.classList.toggle("empty", v == null);
      }
      continue;
    }
    const r = td.dataset.row === "*" ? total : byId[td.dataset.row];
    if (!r || !td.dataset.cell) continue;
    const d = scaleCell(td.dataset.cell, r);
    if (d.html) td.innerHTML = d.html; else td.textContent = d.text;
    td.className = d.cls;
    if (d.title) td.title = d.title; else td.removeAttribute("title");
  }
}
/** 汇总数据：站点→商圈片 / 人资统计 / 历史窗口 + 当天两段考勤明细；失败只提示，不挡主表。 */
async function loadScaleData(gen) {
  const s = state.scale;
  if (!s.start || !s.end) { const [a, b] = defaultScaleRange(); s.start = a; s.end = b; }
  if (s.loading) return;
  s.loading = true; s.err = "";
  s.ready = false; s.onJobReady = false; s.firstReady = false;
  s.staffReady = false; s.first7 = null; s.lost = null;
  s.sheets = null; s.firstDiag.length = 0;
  renderScale();
  try {
    if (window.__WB_TEST__ && !window.__WF_SCALE_NET_TEST__) return; // 测试态由 __SET_WORKFORCE__ 注入
    let teams = [];
    try { teams = await loadScaleTeams(); }
    catch (e) { s.err = "站点列表：" + String((e && e.message) || e); }
    const base = teams.length ? teams : scaleTeamsFromBills();
    const nameToId = Object.create(null);
    for (const t of base) nameToId[t.name] = t.id;
    s.teams = scaleTeamsWithAgency(base);
    s.areas = scaleAreaGroups(s.teams);
    s.left = scaleLeftRiders(state.staffList);
    s.byTeam = scaleStaffStats(state.staffList, todayYmd());
    s.staffReady = !!(state.staffList && state.staffList.length);
    const opts = scaleSheetOpts(s);
    const [os, oe] = scaleOnJobRange();
    const [fs, fe] = scaleFirstRange();
    const today = todayYmd();
    const ids = base.map((t) => t.id);
    // 三类口径的历史区间都止于 T-1：取最早的起点一次导出共用，段间已有错峰。
    // v3.36.0：今日骑手改走「出勤达成」T0 同款实时考勤快照 exportAttendance（当天完单实时可得）；
    // 快照不可用时才回退当天的 exportStatisticsDetail 明细（可能尚未结算）。
    const last = shiftDay(today, -1);
    // 流失判定要看近 30 天，历史区间至少拉到 T-30（同一批导出，不额外重复取数）
    const lostStart = shiftDay(today, -30);
    const histStart = [s.start, os, fs, lostStart].filter(Boolean).sort()[0] || lostStart;
    const histEnd = [s.end, oe, fe, last].filter(Boolean).sort().pop() || last;
    let hist = null, liveRows = null, todaySheets = null;
    try {
      // 与整月明细的导出请求错峰，避免同一个导出接口被并发限流
      await new Promise((r) => setTimeout(r, 120));
      hist = await loadScaleSheets(histStart, histEnd, ids);
      s.onJob = scaleOnJobFromSheets(hist, s.mode, nameToId, os, oe, opts);
      s.onJobReady = true;
      s.effective = scaleEffectiveFromSheets(hist, s.mode, nameToId, s.start, s.end, opts);
      s.ready = true;
      s.attAt = new Date().toTimeString().slice(0, 8);
    } catch (e) {
      s.err = (s.err ? s.err + "；" : "") + "规模出勤：" + String((e && e.message) || e);
    }
    try {
      await new Promise((r) => setTimeout(r, 180));
      liveRows = scaleTodayFromLiveSheets(await loadScaleLiveSheets(ids, today), nameToId, opts);
      s.liveToday = true;
    } catch (e) {
      s.liveToday = false;
      s.err = (s.err ? s.err + "；" : "") + "实时考勤快照：" + String((e && e.message) || e);
      try {
        await new Promise((r) => setTimeout(r, 180));
        todaySheets = await loadScaleSheets(today, today, ids);
        s.err += "（已回退当天导出明细，可能尚未结算）";
      } catch (e2) {
        s.err = (s.err ? s.err + "；" : "") + "今日首跑回退：" + String((e2 && e2.message) || e2);
      }
    }
    if (hist && (liveRows || todaySheets)) {
      s.sheets = hist.concat(todaySheets || []);
      s.todayRows = liveRows;
      const firstOpts = liveRows ? Object.assign({}, opts, { todayRows: liveRows }) : opts;
      s.firstRun = scaleFirstRunFromSheets(s.sheets, nameToId, today, fs, fe, firstOpts);
      s.first7 = scaleFirstRun7(s.sheets, nameToId, today, s.firstDays,
        Object.assign({}, firstOpts, { todayRows: s.todayRows }));
      s.firstReady = true;
    }
  } finally {
    s.loading = false;
    if (gen && gen !== state.gen) return;
    renderScale();
  }
}
/** v3.36.0：明细补完后用已缓存的汇总出勤明细 + 今日实时快照重算「今日首跑」，不发请求。 */
function refreshScaleFirstRun() {
  const s = state.scale;
  if (!s.sheets) return;
  const nameToId = Object.create(null);
  for (const t of (s.teams || [])) nameToId[t.name] = t.id;
  const [fs, fe] = scaleFirstRange();
  const opts = Object.assign({}, scaleSheetOpts(s), s.todayRows ? { todayRows: s.todayRows } : {});
  s.firstRun = scaleFirstRunFromSheets(s.sheets, nameToId, todayYmd(), fs, fe, opts);
  s.first7 = scaleFirstRun7(s.sheets, nameToId, todayYmd(), s.firstDays,
    Object.assign({}, opts, { todayRows: s.todayRows }));
  s.firstReady = true;
  renderScale();
}
// ------------------------------------- v3.34.0 规模统计口径设置 / v3.35.0 首跑对比天数
/* 「规模设置」按钮打开一个小浮层：有效出勤规模近 N 天（1~10，默认 5）、
   在职规模近 M 天（1~15，默认 7）、今日首跑对比近 K 天（1~30，默认 14）。
   浮层挂在 body 上、不进 #sheet，所以「复制图片」导出图里只有表头 / 口径说明的
   变化，不会出现按钮。三个天数统一记在本机 wb_wf_scale_days_v1。 */
function scaleSettingsEl() { return $("scale-settings"); }
function scaleDayOptions(id, lo, hi, cur, dflt) {
  const el = $(id);
  if (!el) return;
  const out = [];
  for (let n = lo; n <= hi; n++) out.push(`<option value="${n}">近 ${n} 天</option>`);
  el.innerHTML = out.join("");
  // v3.58.2：缺值/越界时退回该项的默认天数（如在职规模 7 天），不能退回下限（否则会悄悄变成 1 天）
  el.value = String(clampScaleDays(cur, lo, hi, dflt == null ? lo : dflt));
}
function placeScaleSettings(anchor) {
  const p = scaleSettingsEl();
  if (!p) return;
  p.hidden = false;
  const r = anchor.getBoundingClientRect();
  const w = p.offsetWidth || 336, h = p.offsetHeight || 280;
  let x = Math.min(r.left, window.innerWidth - w - 8);
  let y = r.bottom + 6;
  if (y + h > window.innerHeight - 8) y = Math.max(8, r.top - h - 6);
  p.style.left = Math.max(8, Math.round(x)) + "px";
  p.style.top = Math.round(y) + "px";
}
function openScaleSettings(anchor) {
  const p = scaleSettingsEl();
  if (!p) return;
  closePop();
  scaleDayOptions("ss-days", SCALE_DAYS_MIN, SCALE_DAYS_MAX, state.scale.days, SCALE_DAYS);
  scaleDayOptions("ss-onjob-days", SCALE_ONJOB_DAYS_MIN, SCALE_ONJOB_DAYS_MAX, state.scale.onJobDays, SCALE_ONJOB_DAYS);
  scaleDayOptions("ss-first-days", SCALE_FIRST_DAYS_MIN, SCALE_FIRST_DAYS_MAX, state.scale.firstDays, SCALE_FIRST_DAYS);
  scaleDayOptions("ss-near-days", SCALE_NEAR_MIN, SCALE_NEAR_MAX, state.scale.nearDays || SCALE_NEAR_DAYS, SCALE_NEAR_DAYS);
  const note = $("ss-note");
  if (note) {
    const [os, oe] = scaleOnJobRange();
    const [fs, fe] = scaleFirstRange();
    note.textContent = `当前有效出勤区间：${state.scale.start} ~ ${state.scale.end}（${scaleRangeDays()} 天）；`
      + `在职规模：${os} ~ ${oe}（近 ${state.scale.onJobDays} 天）；`
      + `今日首跑对比：${fs} ~ ${fe}（近 ${state.scale.firstDays} 天）；`
      + `近N天指标：${shiftDay(todayYmd(), -(state.scale.nearDays || 7))} ~ ${shiftDay(todayYmd(), -1)}（近 ${state.scale.nearDays || 7} 天）。`;
  }
  placeScaleSettings(anchor);
}
function closeScaleSettings() {
  const p = scaleSettingsEl();
  if (p) p.hidden = true;
}
function applyScaleSettings() {
  const d = $("ss-days"), j = $("ss-onjob-days"), f = $("ss-first-days"), nd = $("ss-near-days");
  state.scale.days = clampScaleDays(d && d.value, SCALE_DAYS_MIN, SCALE_DAYS_MAX, SCALE_DAYS);
  state.scale.onJobDays = clampScaleDays(j && j.value,
    SCALE_ONJOB_DAYS_MIN, SCALE_ONJOB_DAYS_MAX, SCALE_ONJOB_DAYS);
  state.scale.firstDays = clampScaleDays(f && f.value,
    SCALE_FIRST_DAYS_MIN, SCALE_FIRST_DAYS_MAX, SCALE_FIRST_DAYS);
  state.scale.nearDays = clampScaleDays(nd && nd.value, SCALE_NEAR_MIN, SCALE_NEAR_MAX, SCALE_NEAR_DAYS);
  // 统计区间只由「有效出勤天数」决定（T-N ~ T-1），不再单独维护日期框
  const [ds, de] = defaultScaleRange();
  state.scale.start = ds;
  state.scale.end = de;
  saveScaleDays();
  closeScaleSettings();
  state.scale.ready = false;
  state.scale.onJobReady = false;
  state.scale.firstReady = false;
  state.scale.staffReady = false;
  state.scale.first7 = null;
  state.scale.lost = null;
  renderScale();
  loadScaleData(state.gen);
}
function bindScaleSettings() {
  const btn = $("btn-scale-settings"), p = scaleSettingsEl();
  if (!btn || !p) return;
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    if (!p.hidden) { closeScaleSettings(); return; }
    openScaleSettings(btn);
  });
  for (const id of ["ss-close", "ss-cancel"]) {
    const el = $(id);
    if (el) el.addEventListener("click", closeScaleSettings);
  }
  const apply = $("ss-apply");
  if (apply) apply.addEventListener("click", applyScaleSettings);
  document.addEventListener("click", (e) => {
    if (p.hidden || p.contains(e.target) || e.target === btn) return;
    closeScaleSettings();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !p.hidden) closeScaleSettings();
  });
}
function bindScaleEvents() {
  const mode = $("scale-mode");
  const [ds, de] = defaultScaleRange();
  state.scale.start = ds;
  state.scale.end = de;
  mode.value = state.scale.mode;
  mode.addEventListener("change", () => {
    state.scale.mode = mode.value;
    state.scale.ready = false;
    state.scale.onJobReady = false;
    state.scale.firstReady = false;
    state.scale.staffReady = false;
    state.scale.first7 = null;
    state.scale.lost = null;
    renderScale();
    loadScaleData(state.gen);
  });
  const table = $("wf-scale-table");
  table.addEventListener("focusin", (e) => {
    const th = e.target.closest && e.target.closest('th[data-scale-head="target"]');
    if (th) { th.dataset.orig = th.textContent; return; }
    const td = e.target.closest && e.target.closest("td.wf-edit");
    if (td) td.dataset.orig = td.textContent;
  });
  table.addEventListener("input", (e) => {
    if (e.target.closest && e.target.closest('th[data-scale-head="target"]')) return;
    const td = e.target.closest && e.target.closest("td.wf-edit");
    if (!td) return;
    td.classList.toggle("empty", !td.textContent.trim());
  });
  table.addEventListener("focusout", (e) => {
    const th = e.target.closest && e.target.closest('th[data-scale-head="target"]');
    if (th) {
      // v3.57.12：标题可改成任意文字，按周次记忆；留空 / 改回默认则恢复自动标题
      const week = scaleWeek();
      const def = `规模目标 ${week}`;
      const txt = th.textContent.replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
      const custom = txt && txt !== def ? txt : "";
      if (custom) state.scale.heads[week] = custom;
      else delete state.scale.heads[week];
      saveScaleHeads();
      th.textContent = custom || def;
      const sub = table.querySelector('th[data-scale-head-sub="target"]');
      if (sub) sub.textContent = custom || def;
      return;
    }
    const td = e.target.closest && e.target.closest("td.wf-edit");
    if (!td) return;
    const v = td.textContent.replace(/\u00a0/g, " ").trim();
    const field = td.dataset.field;
    if (field === "channel") scaleBucket().channel = v;
    else if (td.dataset.team === "*") {
      // v3.57.11：汇总行手填写在周次 bucket 上，填了覆盖片区合计
      scaleBucket()[field] = td.dataset.numeric === "1"
        ? (v !== "" && Number.isFinite(Number(v)) ? v : "") : v;
    } else {
      const m = manualRow(td.dataset.team);
      m[field] = td.dataset.numeric === "1"
        ? (v !== "" && Number.isFinite(Number(v)) ? v : "") : v;
    }
    td.textContent = v;
    td.classList.toggle("empty", !v);
    saveScaleManual();
    updateScaleDerived();
  });
  table.addEventListener("keydown", (e) => {
    const th = e.target.closest && e.target.closest('th[data-scale-head="target"]');
    if (th) {
      if (e.key === "Enter") { e.preventDefault(); th.blur(); }
      else if (e.key === "Escape") { e.preventDefault(); th.textContent = th.dataset.orig || ""; th.blur(); }
      return;
    }
    const td = e.target.closest && e.target.closest("td.wf-edit");
    if (!td) return;
    if (e.key === "Enter") { e.preventDefault(); td.blur(); }
    else if (e.key === "Escape") { e.preventDefault(); td.textContent = td.dataset.orig || ""; td.blur(); }
  });
}

// ---------------------------------------------------------------- 渲染
function renderSummary(rows) {
  const riders = new Set(rows.map((r) => r.riderId).filter(Boolean));
  const on = rows.filter((r) => r.onJob === "是").length;
  const off = rows.filter((r) => r.onJob === "否").length;
  const third = rows.filter((r) => r.thirdYes).length;
  const total = rows.reduce((a, r) => a + r.total, 0);
  const prepay = rows.reduce((a, r) => a + r.prepay, 0);
  const bind = rows.reduce((a, r) => a + r.bind, 0);
  const cards = [
    ["账单数", int(rows.length), ""],
    ["去重骑手", int(riders.size), ""],
    ["在职 / 离职", `${int(on)} / ${int(off)}`, ""],
    ["三方人资", int(third), "third"],
    ["账单总金额", money(total), "money"],
    ["预支合计", money(prepay), "money"],
    ["绑定扣款合计", money(bind), "money"]
  ];
  $("wf-summary").innerHTML = cards.map(([k, v, cls]) =>
    `<div class="wf-card ${cls}"><span class="k">${esc(k)}</span><span class="v">${esc(v)}</span></div>`).join("");
  const miss = state.rows.filter((r) => !r.staffFound).length;
  const errs = Object.entries(state.errors).filter(([, v]) => v);
  const bits = [`共 <b>${int(state.rows.length)}</b> 条账单，当前筛选显示 <b>${int(rows.length)}</b> 条`];
  if (miss) bits.push(`<b>${int(miss)}</b> 条账单没在人资名单里匹配到（在职 / 入职 / 离职显示「—」）`);
  if (state.crossSiteRiders) bits.push(`<b>${int(state.crossSiteRiders)}</b> 名骑手跨站点，出勤与坏单按「骑手id＋站点id」各站分开计`);
  if (errs.length) bits.push(`<b>${errs.length}</b> 个数据源未取到：${esc(errs.map(([k]) => SRC_LABEL[k] || k).join("、"))}`);
  // v3.58.3：表格上方统计行右侧加一个「导出 CSV」入口（和工具栏同一个功能）
  $("wf-note").innerHTML = `<span class="wf-note-text">${bits.join("　·　")}</span>` +
    `<button type="button" id="btn-export-csv-inline" class="ghost wf-note-export" ` +
    `title="导出当前筛选后的账单为 CSV（含账单ID；页面与复制图片不含该列）">导出 CSV</button>`;
}

function renderTable(rows) {
  const t = $("wf-table");
  // 表头文字保持纯文本：排序箭头与筛选按钮都是 CSS 伪元素 / 空按钮，
  // textContent 仍是原来的列名，复制图片与 CSV 表头不受交互控件影响。
  const head = "<thead><tr>" + PAGE_COLS.map((c, i) => {
    const cls = (state.sort.key === c.k && state.sort.dir === 1) ? " sort-asc"
      : (state.sort.key === c.k && state.sort.dir === -1) ? " sort-desc" : "";
    const filtered = state.colFilters[c.k] ? " filtered" : "";
    const tip = `${c.h}：点击表头按此列排序（升序 → 降序 → 取消）；点右侧 ▾ 按此列筛选`;
    return `<th class="${cls.trim()}${filtered}" data-sort="${esc(c.k)}" data-i="${i}" title="${esc(tip)}">`
      + `${esc(c.h)}<button type="button" class="wf-th-filter" data-filter="${esc(c.k)}"`
      + ` aria-label="按${esc(c.h)}筛选" title="按「${esc(c.h)}」筛选"></button></th>`;
  }).join("") + "</tr></thead>";
  const body = ["<tbody>"];
  if (!rows.length) {
    body.push(`<tr class="wf-empty"><td colspan="${PAGE_COLS.length}">没有符合条件的账单${state.rows.length ? "（试试清空搜索或筛选）" : "（可切换月份或点「立即刷新」）"}</td></tr>`);
  }
  for (const r of rows) {
    body.push("<tr>" + PAGE_COLS.map((c) => {
      const key = c.k;
      const raw = cellText(r, c);
      const isHtml = key === "onJobHtml" || key === "thirdHtml";
      const txt = isHtml ? (r[key] == null ? "" : r[key]) : esc(raw);
      const title = key === "bindText" ? ` title="${esc(r.bindTip)}"`
        : key === "thirdHtml" && r.thirdName ? ` title="${esc(r.thirdName)}"`
        : key === "badText" ? ' title="按骑手id＋站点id 统计：出勤明细中除全天外「是否达成 = 未达成」的班次数"'
        : key === "runDaysText" ? ' title="本月跑单天数：出勤明细「全天」行完单量 > 0 的天数（按骑手id＋站点id 统计）"'
        : key === "resignText" && r.resignTip ? ` title="${esc(r.resignTip)}"` 
        : key === "firstRunText" && r.firstRun ? ` title="入职 ${esc(r.entry)} 起首个全天有单日"` : "";
      const na = !isHtml && (raw === "—" || raw === "" || raw === "…") ? " c-empty" : "";
      const hot = !isHtml && /^(badText|lgtText|complainText|negativeText|earlyText|claimText|highText)$/.test(key)
        && Number(raw) > 0 ? " hot" : "";
      // v3.58.51：待审核的预离职日期用琥珀色标出来
      const rhot = key === "resignText" && r.resign ? " res-hot" : "";
      return `<td class="${(c.cls || "") + na + hot + rhot}"${title}>${txt}</td>`;
    }).join("") + "</tr>");
  }
  body.push("</tbody>");
  t.innerHTML = head + body.join("");
  applyFreeze();
  renderViewState();
}

// ---------------------------------------------------------------- v3.56.0 人资表冻结列
// 固定冻结左侧三列（人资商 / 站点 / 骑手），横向滑到 T-3~T-1 或坏单列时仍能看到是谁。
// 列宽由内容决定，每次重绘都重算 left。
const HR_FROZEN = ["company", "team", "riderHtml"];
function applyHrFreeze() {
  const t = $("hr-table");
  if (!t) return;
  const ths = [...t.querySelectorAll("thead th")];
  if (!ths.length) return;
  // 窄屏时 .tbl-scroll 带 12px 内边距，sticky 的 left 以 padding 边缘为原点，
  // 这里减掉内边距，避免冻结列左侧漏出一条滚动内容。
  const box = t.parentElement;
  const padLeft = box ? (parseFloat(getComputedStyle(box).paddingLeft) || 0) : 0;
  const idx = HR_FROZEN.map((k) => HR_COLS.findIndex((c) => c.k === k))
    .filter((i) => i >= 0).sort((a, b) => a - b);
  const last = idx.length ? idx[idx.length - 1] : -1;
  let left = 0;
  const offsets = new Map();
  for (const i of idx) {
    offsets.set(i, left);
    left += ths[i] ? ths[i].getBoundingClientRect().width : 0;
  }
  for (const tr of t.querySelectorAll("tr")) {
    const cells = [...tr.children];
    // 空表提示行 / 不完整行不做粘性定位，避免整格被拉去当冻结列
    if (cells.length < HR_COLS.length) continue;
    cells.forEach((td, i) => {
      const hit = offsets.has(i);
      td.classList.toggle("fz", hit);
      td.classList.toggle("fz-edge", hit && i === last);
      if (hit) td.style.left = Math.round(offsets.get(i) - padLeft) + "px";
      else td.style.left = "";
    });
  }
}

// ---------------------------------------------------------------- v3.18.0 冻结列
// left 必须按「前面所有冻结列的真实宽度」累加，不能写死；列宽由内容决定，
// 筛选 / 排序 / 切月后都会变，所以每次重绘与窗口 resize 都重算一次。
function applyFreeze() {
  const t = $("wf-table");
  if (!t) return;
  const ths = [...t.querySelectorAll("thead th")];
  if (!ths.length) return;
  const idx = state.frozen.map((k) => PAGE_COLS.findIndex((c) => c.k === k))
    .filter((i) => i >= 0).sort((a, b) => a - b);
  const last = idx.length ? idx[idx.length - 1] : -1;
  let left = 0;
  const offsets = new Map();
  for (const i of idx) {
    offsets.set(i, left);
    left += ths[i] ? ths[i].getBoundingClientRect().width : 0;
  }
  for (const tr of t.querySelectorAll("tr")) {
    const cells = [...tr.children];
    cells.forEach((td, i) => {
      const hit = offsets.has(i);
      td.classList.toggle("fz", hit);
      td.classList.toggle("fz-edge", hit && i === last);
      if (hit) td.style.left = Math.round(offsets.get(i)) + "px";
      else td.style.left = "";
      // v3.19.1：旧版在这里把滚动列整列 visibility:hidden，导致「列消失 + 留白」。
      // 统一清掉历史内联值，之后只靠 sticky 覆盖，不再隐藏任何列。
      if (td.style.visibility) td.style.visibility = "";
    });
  }
}

// v3.19.1：移除「滚动时整列隐藏」逻辑。
// CSS sticky 下被 visibility:hidden 的列仍占布局宽度，冻结列右侧会出现一大片空白，
// 表头与数据行看起来像丢了几列、数字错位（用户实测反馈）。现在 22 列始终全部可见，
// 滚到左边的列由不透明的冻结列自然盖住，逐列对齐、不会出现空洞。
function setFrozen(keys) {
  const valid = [...new Set((keys || []).filter((k) => PAGE_COLS.some((c) => c.k === k)))]
    .sort((a, b) => PAGE_COLS.findIndex((c) => c.k === a) - PAGE_COLS.findIndex((c) => c.k === b))
    .slice(0, MAX_FROZEN);
  state.frozen = valid;
  try { localStorage.setItem(LS_FROZEN, JSON.stringify(valid)); } catch (e) { /* ignore */ }
  applyFreeze();
  renderViewState();
}
function renderViewState() {
  // v3.54.0：三方人资监控视图显示它自己的排序 / 筛选状态，不显示主表的「冻结 N 列」
  if (state.hr.active) {
    const c = HR_COLS.find((x) => x.k === state.hr.sort.key);
    const bits = [c ? `排序：${c.h} ${state.hr.sort.dir > 0 ? "↑" : "↓"}`
      : "排序：剩余达标天数 ↑"];
    if (hrActiveFilterCount()) {
      const names = Object.keys(state.hr.colFilters).map((k) => {
        const col = HR_COLS.find((x) => x.k === k);
        return col ? col.h : k;
      });
      bits.push(`列筛选 ${hrActiveFilterCount()} 列（${names.join("、")}）`);
    }
    if (state.hr.company) bits.push(`人资商：${state.hr.company}`);
    if (state.hr.status) bits.push(`结算：${state.hr.status}`);
    if (state.hr.pendingOnly) bits.push("只看未达标");
    if (state.hr.cardFilter) {
      const card = HR_CARDS.find((x) => x.k === state.hr.cardFilter);
      bits.push(`卡片：${card ? card.h : state.hr.cardFilter}`);
    }
    if (state.hr.riskFilter) {
      const card = HR_RISK_CARDS.find((x) => x.k === state.hr.riskFilter);
      bits.push(`预警：${card ? card.h : state.hr.riskFilter}`);
    }
    $("wf-state").textContent = bits.join("　·　");
    $("btn-freeze").textContent = `冻结列 (${state.frozen.length})`;
    const sorted = state.hr.sort.key !== "remainText" || state.hr.sort.dir !== 1;
    $("btn-clear-view").disabled = !sorted && !hrActiveFilterCount()
      && !state.hr.cardFilter && !state.hr.riskFilter;
    return;
  }
  const bits = [];
  if (state.sort.key && state.sort.dir) {
    const c = PAGE_COLS.find((x) => x.k === state.sort.key);
    if (c) bits.push(`排序：${c.h} ${state.sort.dir > 0 ? "↑" : "↓"}`);
  }
  if (activeFilterCount()) bits.push(`列筛选 ${activeFilterCount()} 列`);
  bits.push(`冻结 ${state.frozen.length} 列`);
  $("wf-state").textContent = bits.join("　·　");
  $("btn-freeze").textContent = `冻结列 (${state.frozen.length})`;
  $("btn-clear-view").disabled = !state.sort.key && !activeFilterCount();
}

// ---------------------------------------------------------------- v3.18.0 表头浮层
function popEl() { return $("wf-pop"); }
function closePop() {
  const p = popEl();
  if (p) { p.hidden = true; p.innerHTML = ""; }
  state.pop = { type: "", key: "", anchor: null };
}
function placePop(anchor) {
  const p = popEl();
  p.hidden = false;
  const r = anchor.getBoundingClientRect();
  const w = p.offsetWidth || 268, h = p.offsetHeight || 320;
  let x = Math.min(r.left, window.innerWidth - w - 8);
  let y = r.bottom + 6;
  if (y + h > window.innerHeight - 8) y = Math.max(8, r.top - h - 6);
  p.style.left = Math.max(8, Math.round(x)) + "px";
  p.style.top = Math.round(y) + "px";
}
function colValues(key) {
  const c = PAGE_COLS.find((x) => x.k === key);
  if (!c) return [];
  const m = new Map();
  for (const r of filteredRows(key)) {
    const v = cellText(r, c);
    m.set(v, (m.get(v) || 0) + 1);
  }
  const emptyLast = (v) => EMPTY_CELL.has(String(v).trim()) ? 1 : 0;
  return [...m].sort((a, b) => {
    if (emptyLast(a[0]) !== emptyLast(b[0])) return emptyLast(a[0]) - emptyLast(b[0]);
    return NUM_CSV.has(c.csv)
      ? num(String(a[0]).replace(/[^\d.-]/g, "")) - num(String(b[0]).replace(/[^\d.-]/g, ""))
      : COLLATOR.compare(a[0], b[0]);
  });
}
function openFilterPop(key, anchor) {
  const c = PAGE_COLS.find((x) => x.k === key);
  if (!c) return;
  const values = colValues(key);
  const chosen = state.colFilters[key];
  const p = popEl();
  p.className = "wf-pop";
  p.innerHTML =
    `<div class="wf-pop-head"><span>按「${esc(c.h)}」筛选</span><button type="button" data-act="close" title="关闭">×</button></div>`
    + `<div class="wf-pop-tools"><input type="search" class="wf-pop-search" placeholder="搜索取值…" aria-label="搜索取值">`
    + `<button type="button" data-act="all">全选</button><button type="button" data-act="none">清空</button></div>`
    + `<div class="wf-pop-list">` + (values.length ? values.map(([v, n]) =>
      `<label class="wf-pop-item" data-v="${esc(v)}"><input type="checkbox" data-v="${esc(v)}"`
      + `${!chosen || chosen.has(v) ? " checked" : ""}><span class="v" title="${esc(v)}">${esc(v || "（空）")}</span>`
      + `<span class="n">${n}</span></label>`).join("")
      : `<div class="wf-pop-empty">当前数据没有可用的取值</div>`) + `</div>`
    + `<div class="wf-pop-foot"><button type="button" data-act="clear">清除该列</button>`
    + `<button type="button" class="primary" data-act="apply">应用</button></div>`;
  state.pop = { type: "filter", key, anchor };
  placePop(anchor);
}
/** v3.56.0：三方人资监控表头筛选浮层，复用同一个 #wf-pop 外壳。 */
function openHrFilterPop(key, anchor) {
  const c = HR_COLS.find((x) => x.k === key);
  if (!c) return;
  const values = hrColValues(key);
  const chosen = state.hr.colFilters[key];
  const p = popEl();
  p.className = "wf-pop";
  p.innerHTML =
    `<div class="wf-pop-head"><span>按「${esc(c.h)}」筛选</span><button type="button" data-act="close" title="关闭">×</button></div>`
    + `<div class="wf-pop-tools"><input type="search" class="wf-pop-search" placeholder="搜索取值…" aria-label="搜索取值">`
    + `<button type="button" data-act="all">全选</button><button type="button" data-act="none">清空</button></div>`
    + `<div class="wf-pop-list">` + (values.length ? values.map(([v, n]) =>
      `<label class="wf-pop-item" data-v="${esc(v)}"><input type="checkbox" data-v="${esc(v)}"`
      + `${!chosen || chosen.has(v) ? " checked" : ""}><span class="v" title="${esc(v)}">${esc(v || "（空）")}</span>`
      + `<span class="n">${n}</span></label>`).join("")
      : `<div class="wf-pop-empty">当前数据没有可用的取值</div>`) + `</div>`
    + `<div class="wf-pop-foot"><button type="button" data-act="clear">清除该列</button>`
    + `<button type="button" class="primary" data-act="apply">应用</button></div>`;
  state.pop = { type: "hr-filter", key, anchor };
  placePop(anchor);
}
function applyHrFilterPop() {
  const p = popEl();
  const boxes = [...p.querySelectorAll('input[type="checkbox"][data-v]')];
  const all = boxes.length;
  const picked = boxes.filter((b) => b.checked).map((b) => b.dataset.v);
  if (!picked.length) {
    showNotice("至少要保留一个取值；如需取消筛选，请点「清除该列」。", "blue");
    return;
  }
  if (picked.length === all) delete state.hr.colFilters[state.pop.key];
  else state.hr.colFilters[state.pop.key] = new Set(picked);
  closePop();
  renderHr();
}
function openFreezePop(anchor) {
  const p = popEl();
  p.className = "wf-pop freeze";
  p.innerHTML =
    `<div class="wf-pop-head"><span>冻结左侧列（可指定一列或几列）</span>`
    + `<button type="button" data-act="close" title="关闭">×</button></div>`
    + `<div class="wf-pop-tools"><button type="button" data-act="none">不冻结</button>`
    + `<button type="button" data-act="default">默认（站点id＋站点）</button></div>`
    + `<div class="wf-pop-list">` + PAGE_COLS.map((c, i) =>
      `<label class="wf-pop-item"><input type="checkbox" data-freeze="${esc(c.k)}"`
      + `${state.frozen.includes(c.k) ? " checked" : ""}>`
      + `<span class="v">${i + 1}. ${esc(c.h)}</span></label>`).join("") + `</div>`
    + `<div class="wf-pop-foot"><span class="hint">表头始终冻结；建议从左起连续勾选，最多 ${MAX_FROZEN} 列</span>`
    + `<button type="button" class="primary" data-act="close">完成</button></div>`;
  state.pop = { type: "freeze", key: "", anchor };
  placePop(anchor);
}
function applyFilterPop() {
  const p = popEl();
  const boxes = [...p.querySelectorAll('input[type="checkbox"][data-v]')];
  const all = boxes.length;
  const picked = boxes.filter((b) => b.checked).map((b) => b.dataset.v);
  if (!picked.length) {
    showNotice("至少要保留一个取值；如需取消筛选，请点「清除该列」。", "blue");
    return;
  }
  if (picked.length === all) delete state.colFilters[state.pop.key];
  else state.colFilters[state.pop.key] = new Set(picked);
  closePop();
  applyData();
}
function onPopClick(e) {
  const btn = e.target.closest("[data-act]");
  if (!btn) return;
  const act = btn.dataset.act;
  if (act === "close") { closePop(); return; }
  const p = popEl();
  if (state.pop.type === "filter" || state.pop.type === "hr-filter") {
    const isHr = state.pop.type === "hr-filter";
    const boxes = [...p.querySelectorAll('input[type="checkbox"][data-v]')];
    if (act === "all" || act === "none") boxes.forEach((b) => { b.checked = act === "all"; });
    if (act === "apply") { if (isHr) applyHrFilterPop(); else applyFilterPop(); }
    if (act === "clear") {
      if (isHr) delete state.hr.colFilters[state.pop.key];
      else delete state.colFilters[state.pop.key];
      closePop();
      if (isHr) renderHr(); else applyData();
    }
  } else if (state.pop.type === "freeze") {
    if (act === "none" || act === "default") {
      const want = act === "default" ? DEFAULT_FROZEN : [];
      p.querySelectorAll("input[data-freeze]").forEach((b) => { b.checked = want.includes(b.dataset.freeze); });
      setFrozen(want);
    }
  }
}

function renderSiteOptions() {
  const sel = $("wf-site");
  const keep = sel.value;
  // v3.54.0：三方人资监控视图的站点来自线索归属站点，可能不在本月账单里
  const source = state.hr.active ? (state.hr.rows || []) : (state.rows || []);
  const sites = [...new Set(source.map((r) => r.team).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, "zh"));
  sel.innerHTML = '<option value="">全部站点</option>' +
    sites.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join("");
  if (sites.includes(keep)) sel.value = keep; else { sel.value = ""; state.site = ""; }
}

function renderMeta() {
  const d = new Date();
  const hhmm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const hr = state.hr.active;
  $("doc-title").textContent = hr
    ? "运力模块 · 三方人资监控 · 结算达标 / 在职 / 本月异常"
    : "运力模块 · 骑手账单 × 人资 × 出勤 × 异常订单";
  $("doc-sub").innerHTML = hr
    ? `结算批次 全部月份&nbsp;&nbsp;&nbsp;&nbsp;账单月份 ${esc(state.month)}`
      + `&nbsp;&nbsp;&nbsp;&nbsp;生成时间 ${esc(d.toLocaleDateString("zh-CN"))} ${hhmm}`
    : `账单月份 ${esc(state.month)}&nbsp;&nbsp;&nbsp;&nbsp;生成时间 ${esc(d.toLocaleDateString("zh-CN"))} ${hhmm}`;
  $("sub").textContent = hr
    ? `三方骑手 ${state.hr.rows.length} 人 · 人资商 ${new Set(state.hr.rows.map((r) => r.company).filter(Boolean)).size} 家 · 结算标准 ${state.hr.target} 天`
    : `账单 ${state.bills.length} 条 · 人资 ${state.staff.size} 人 · 线索 ${state.clues.size} 人`;
  $("doc-note").textContent = hr
    ? "数据源：招募缺口管理 → 线索结果明细（带人资商，按「骑手 + 结算月」取批次）＋ 人资综合服务 → 成员管理（全部状态）＋ 出勤统计 → 明细数据（本月）＋ KPI管理 → 考核运单明细（6 类异常订单）；全部复用运力模块已取到的数据，切换子模块不产生额外请求。一行一个结算批次，同一骑手多个结算月显示多行；「本月班次异常数 / 坏单」跟随账单月份，结算字段与账单月份无关。"
    : "数据源：骑手账单管家 → 账单查询 ＋ 人资综合服务 → 成员管理（全部状态）＋ 招募缺口管理 → 线索结果明细 ＋ 出勤统计 → 明细数据（本月）＋ KPI管理 → 考核运单明细（仅 6 类异常订单）；账单主表按骑手 id 合并，一行一条账单；出勤与问题订单按「骑手 id ＋ 站点 id」归集";
  const parts = [
    `数据源：账单查询 ${state.month}（${state.bills.length} 条）`,
    `成员管理·全部（${state.staff.size} 人）`,
    `线索结果明细（${state.clues.size} 人带三方人资公司）`,
    `本月出勤明细（${monthSegments(state.month).length} 段 × 最多 7 天）`,
    "考核运单明细（4 个问题订单筛选 + 违规处罚运单号批量补全；索赔 / 违规原因另取申诉明细，不拉全量运单）",
    state.loadedAt ? `取数完成 ${state.loadedAt}` : ""
  ].filter(Boolean);
  $("foot-meta").textContent = parts.join("　·　") + "　·　跟随当前浏览器登录态，换账号自动换商";
  $("doc-foot-small").textContent =
    "账单ID 仅在「导出 CSV」时带出；「是否三方人资」按线索结果明细是否命中带猎头（人资）公司的记录判定；" +
    "人资名单取全部状态（含离职）；绑定扣款 = 住宿费用 + 车辆租金；" +
    "本月班次异常数 = 出勤明细里除「全天」外「是否达成 = 未达成」的班次数；" +
    "本月跑单天数 = 出勤明细「全天」行完单量 > 0 的天数（同一人多天只算一次）；" +
    "预离职时间 = 骑手管理 → 离职申请里的「期望离职时间」，只显示晚于昨天且未撤回 / 未撤销的申请（悬停看申请状态 / 协议离职时间）；" +
    "首跑时间只给本月入职骑手，取入职日起首个「全天」完单 > 0 的日期；" +
    "物流责 / 投诉 / 差评 / 提前点 / 索赔 / 高笔单未完成单 = 考核运单明细里 6 类异常订单计数（索赔按「是否索赔单」列原值，含同时提前点的单；高笔单须同时命中物流责取消单，两个标签都保留）；" +
    "另用本月违规处罚列表（跳过「超时」类、接口按 2 天分段）的运单号去重后" +
    "分组批量回查考核运单明细；坏单标签与数量一律以考核运单明细 6 列为准，" +
    "申诉成功的单不整单剔除、违规分类本身不算标签、回查命中但 6 列全「否」的单不计入（与质量运营同口径）；" +
    "共享缓存只写 T+1 结算的历史出勤行，当天 T0 未结算数据不进缓存（与质量运营炸班次口径一致）；" +
    "出勤异常 / 首跑 / 坏单均按「骑手id＋站点id」归集，同一骑手跨站点各站分开计、不重复；金额单位人民币元。";
}

function applyData() {
  const base = buildRows(state.bills, state.staff, state.clues);
  // 先算「哪些骑手只有一个站点」，attachDetail 里的通配键兜底要用
  const sites = new Map();
  for (const r of base) {
    const rid = normId(r.riderId);
    if (!sites.has(rid)) sites.set(rid, new Set());
    sites.get(rid).add(normId(r.teamId));
  }
  state.singleSiteRiders = new Set([...sites].filter(([, s]) => s.size === 1).map(([rid]) => rid));
  state.crossSiteRiders = [...sites].filter(([, s]) => s.size > 1).length;
  state.rows = attachDetail(base);
  const rows = visibleRows();
  renderSummary(rows);
  renderTable(rows);
  renderScale();
  renderHr();      // v3.54.0：构造三方人资监控行 + 重建站点下拉（按当前视图）
  renderMeta();    // 放在最后，标题 / 概览数字用的是最新 hr 行
}

// ---------------------------------------------------------------- 进度 / 提示
function setProgress(pct, text) {
  $("bar").style.width = Math.max(0, Math.min(100, pct)) + "%";
  $("progress-text").textContent = text;
  $("progress-wrap").hidden = pct >= 100;
}
function showNotice(msg, kind) {
  const n = $("notice");
  n.className = "notice" + (kind ? " " + kind : "");
  n.textContent = msg;
  n.hidden = false;
}
function clearNotice() { $("notice").hidden = true; }

// ---------------------------------------------------------------- 主流程
async function loadAll() {
  if (state.loading) return;
  // 测试模式：只按注入的样本重画，不触发任何网络请求（切月也一样）
  if (window.__WB_TEST__) { applyData(); setProgress(100, ""); return; }
  const gen = ++state.gen;
  state.loading = true;
  clearNotice();
  setProgress(8, `正在取 ${state.month} 的三份数据…`);
  $("btn-refresh").disabled = true;
  const label = SRC_LABEL;
  let done = 0;
  const tick = (name) => {
    done++;
    setProgress(8 + done * 28, `已取到${label[name]}，继续…`);
    return gen === state.gen;
  };
  const one = async (name, fn) => {
    try {
      const v = await fn();
      state.errors[name] = "";
      return { name, ok: true, v };
    } catch (e) {
      return { name, ok: false, err: String((e && e.message) || e) };
    }
  };
  const [b, s, c] = await Promise.all([
    one("bill", () => loadBills(state.month)),
    one("staff", () => loadStaff()),
    one("clue", () => loadClues())
  ]);
  if (gen !== state.gen) { state.loading = false; return; }
  for (const r of [b, s, c]) {
    if (r.ok) { tick(r.name); state.errors[r.name] = ""; }
    else state.errors[r.name] = r.err;
  }
  if (b.ok) state.bills = b.v; else if (!state.bills.length) state.bills = [];
  if (s.ok) { state.staff = staffMap(s.v); state.staffList = s.v; }
  if (c.ok) { state.clues = clueMap(c.v); state.clueList = c.v; }
  state.loadedAt = new Date().toTimeString().slice(0, 5);
  applyData();
  const teamIds = [...new Set(state.bills.map((b) => num(b.teamId)).filter((n) => n > 0))];
  const fails = Object.entries(state.errors).filter(([, v]) => v);
  setProgress(100, "");
  if (fails.length) {
    showNotice("部分数据源未取到：" + fails.map(([k, v]) => `${label[k] || k}（${v}）`).join("；") +
      "。已用其余数据出表，可点「立即刷新」重试。");
  } else if (!state.bills.length) {
    showNotice(`${state.month} 没有查到账单，可切换月份再试。`, "blue");
  }
  state.loading = false;
  $("btn-refresh").disabled = false;
  loadDetailData(gen, teamIds);      // 后台补 6 列，不阻塞主表
  loadResignations(gen);             // v3.58.51：离职申请（预离职时间），同样后台补
  loadScaleData(gen);                // v3.31.0：规模汇总（站点 / 人资 / 区间考勤），同样不阻塞
}

// 主表先出图，再异步补「本月出勤明细 + 考核运单明细」两组数据。
// 任一组失败只让对应列显示「—」；切月用 gen 丢弃过期结果。
async function loadDetailData(gen, teamIds) {
  if (state.detailLoading) return;
  state.detailLoading = true;
  state.pendingAtt = true; state.pendingKpi = true;
  state.attReady = false; state.kpiReady = false;
  state.errors.att = ""; state.errors.kpi = "";
  state.rawOrders = [];                 // v3.46.0：按月重置共享坏单明细
  state.attRows = [];                   // v3.55.0：切月先清空 T-1~T-3 的原始出勤行
  applyData();                       // 先把「…」摆出来，别让格子像忘了做
  const [a, k] = await Promise.allSettled([
    loadAttendance(state.month, teamIds),
    loadKpiFlags(state.month)
  ]);
  if (gen !== state.gen) { state.detailLoading = false; return; }
  if (a.status === "fulfilled") {
    state.attBad = a.value.bad; state.attRun = a.value.run;
    state.attRows = Array.isArray(a.value.rows) ? a.value.rows : [];
    state.attReady = true;
  } else {
    state.attBad = new Map(); state.attRun = new Map(); state.attRows = [];
    state.errors.att = String((a.reason && a.reason.message) || a.reason);
  }
  if (k.status === "fulfilled") {
    state.kpi = k.value; state.kpiReady = true;
  } else {
    state.kpi = new Map();
    state.errors.kpi = String((k.reason && k.reason.message) || k.reason);
  }
  state.pendingAtt = false; state.pendingKpi = false;
  state.detailLoading = false;
  applyData();
  refreshScaleFirstRun();            // v3.31.0：本月首跑明细补完后刷新汇总「今日首跑」
  // v3.46.0：整月原始明细写入同源缓存，质量运营「炸班次 / 坏单」直接复用，零重复请求
  try {
    const complete = a.status === "fulfilled" && k.status === "fulfilled";
    const teams = (state.scale.teams && state.scale.teams.length) ? state.scale.teams : scaleTeamsFromBills();
    const raw = {
      v: 8, month: state.month, ts: Date.now(), complete,
      teams: (teams || []).map((t) => ({ id: String(t.id), name: String(t.name || "") })),
      recs: packShareRecs((a.status === "fulfilled" && Array.isArray(a.value.rows))
        ? settledRows(a.value.rows, state.month) : []),
      orders: state.rawOrders || []
    };
    // 半份数据不写缓存，避免质量运营复用后「坏单矩阵出不来」
    if (complete && (raw.recs.length || raw.orders.length)) {
      const payload = JSON.stringify(raw);
      try {
        localStorage.setItem(SHARE_LS + state.month, payload);
      } catch (e) {
        // v3.58.43：配额不足（旧版本 2MB 级缓存没清）先清旧 key 再写一次
        try {
          if (purgeStaleShared()) localStorage.setItem(SHARE_LS + state.month, payload);
        } catch (e2) { /* 仍失败不影响主表 */ }
      }
    }
  } catch (e) { /* 配额不足不影响主表 */ }
}

/** v3.56.0：统一刷新月份步进控件 —— 边界按钮置灰、补足 title、当前月高亮。
 *  月份选择器 / 左右箭头 / 本月按钮共用这一处状态，避免手动写三遍不同步。 */
function syncMonthUI() {
  const min = shiftMonth(curMonth(), -MONTHS_BACK), max = curMonth();
  const picker = $("month-picker");
  const prev = $("btn-prev-month"), next = $("btn-next-month"), now = $("btn-this-month");
  picker.value = state.month;
  picker.min = min;
  picker.max = max;
  prev.disabled = state.month <= min;
  next.disabled = state.month >= max;
  prev.title = prev.disabled ? `已到最早可查月份 ${min}` : `上一个月（${shiftMonth(state.month, -1)}）`;
  next.title = next.disabled ? `已到当前月份 ${max}` : `下一个月（${shiftMonth(state.month, 1)}）`;
  const isNow = state.month === curMonth();
  if (now) {
    now.classList.toggle("is-current", isNow);
    now.title = isNow ? "当前已是本月（点击不重新取数）" : `切回本月（${curMonth()}）`;
  }
}
function setMonth(m) {
  if (!validMonth(m)) return;
  const min = shiftMonth(curMonth(), -MONTHS_BACK), max = curMonth();
  if (m < min || m > max) return;
  state.month = m;
  localStorage.setItem("wb_wf_month", m);
  syncMonthUI();
  loadAll();
}

// ---------------------------------------------------------------- 导出
function csvCell(v) {
  const s = String(v == null ? "" : v);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function exportCsv() {
  // v3.54.0：导当前子模块，切到三方人资监控就导监控表
  if (state.hr.active) { hrExportCsv(); return; }
  const rows = visibleRows();
  // 账单ID 只在 CSV 里出现；金额 / 单量用原始数值，不带 ¥ 和千分位
  const head = COLS.map((c) => c.h);
  const line = (r) => COLS.map((c) => csvCell(r[c.csv])).join(",");
  const text = [head.map(csvCell).join(","), ...rows.map(line)].join("\r\n");
  const blob = new Blob(["\ufeff" + text], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = `风神运力模块_${state.month.replace("-", "")}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 300000);
  showNotice(`已导出 ${rows.length} 条账单为 CSV（Excel 可直接打开）。`, "blue");
}

// ---------------------------------------------------------------- 事件
$("btn-prev-month").addEventListener("click", () => setMonth(shiftMonth(state.month, -1)));
$("btn-next-month").addEventListener("click", () => setMonth(shiftMonth(state.month, 1)));
$("btn-this-month").addEventListener("click", () => {
  if (state.month === curMonth()) return;   // 已在当前月，避免重复取数
  setMonth(curMonth());
});
$("month-picker").addEventListener("change", (e) => setMonth(e.target.value));
// 点月份框直接拉起系统月份选择器，少点一次（浏览器不支持时静默回退原生交互）
$("month-picker").addEventListener("click", (e) => {
  try { if (e.target.showPicker) e.target.showPicker(); } catch (err) { /* ignore */ }
});
$("btn-refresh").addEventListener("click", () => loadAll());
$("wf-search").addEventListener("input", (e) => { state.query = e.target.value; applyData(); });
$("wf-site").addEventListener("change", (e) => { state.site = e.target.value; applyData(); });
$("wf-third").addEventListener("change", (e) => { state.third = e.target.value; applyData(); });
$("btn-export-csv").addEventListener("click", exportCsv);
// v3.58.3：统计行右侧的同款导出按钮（每次统计行重绘，用事件委托）
$("wf-note").addEventListener("click", (e) => {
  if (e.target && e.target.closest && e.target.closest("#btn-export-csv-inline")) exportCsv();
});

// ---- v3.18.0：表头排序 / 列筛选 / 冻结列交互 ----
$("wf-table").addEventListener("click", (e) => {
  const f = e.target.closest && e.target.closest("[data-filter]");
  if (f) { openFilterPop(f.dataset.filter, f); return; }
  const th = e.target.closest && e.target.closest("th[data-sort]");
  if (th) toggleSort(th.dataset.sort);
});
$("btn-freeze").addEventListener("click", (e) => {
  if (!popEl().hidden && state.pop.type === "freeze") { closePop(); return; }
  openFreezePop(e.currentTarget);
});
$("btn-clear-view").addEventListener("click", clearView);
$("wf-pop").addEventListener("click", onPopClick);
$("wf-pop").addEventListener("input", (e) => {
  if (!e.target.classList || !e.target.classList.contains("wf-pop-search")) return;
  const q = e.target.value.trim().toLowerCase();
  popEl().querySelectorAll(".wf-pop-item[data-v]").forEach((it) => {
    it.hidden = !!q && !String(it.dataset.v).toLowerCase().includes(q);
  });
});
$("wf-pop").addEventListener("change", (e) => {
  if (!e.target.matches || !e.target.matches("input[data-freeze]")) return;
  const keys = [...popEl().querySelectorAll("input[data-freeze]:checked")]
    .map((b) => b.dataset.freeze);
  setFrozen(keys);
});
document.addEventListener("click", (e) => {
  const p = popEl();
  if (p.hidden || p.contains(e.target)) return;
  const anchor = state.pop.anchor;
  if (anchor && anchor.contains && anchor.contains(e.target)) return;
  if (e.target.closest && e.target.closest("#btn-freeze")) return;
  closePop();
});
window.addEventListener("resize", () => { applyFreeze(); applyHrFreeze(); });
$("btn-copy-image").addEventListener("click", async (e) => {
  const btn = $("btn-copy-image");
  if (btn.disabled) return;
  if (!window.WB_CAPTURE) { showNotice("图片模块未加载：请重新加载扩展或安装新版 zip。"); return; }
  const label = btn.textContent;
  btn.disabled = true; btn.textContent = "正在生成图片…";
  try {
    const ym = state.month.replace("-", "");
    const hr = state.hr.active;
    const r = await WB_CAPTURE.capture({
      download: e.shiftKey, date: ym, rootId: "sheet",
      filename: hr ? `风神三方人资监控_${ym}.png` : `风神运力模块_${ym}.png`
    });
    const size = `${r.width}×${r.height}`;
    const name = hr ? "三方人资监控" : "运力模块";
    showNotice(r.mode === "clipboard"
      ? `已复制${name}图片（${size} PNG），可直接 Ctrl/⌘+V 粘贴到钉钉 / 微信。`
      : `${name}图片已另存为 PNG 文件（${size}）。`, "blue");
  } catch (err) {
    showNotice(`生成图片失败：${String((err && err.message) || err)}。可先点「纯净看板」，再用系统截图工具替代。`);
  } finally { btn.disabled = false; btn.textContent = label; }
});
$("btn-clean").addEventListener("click", () => {
  closePop();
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
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape") { clearNotice(); closePop(); closeHrTarget(); }
});

// ---------------------------------------------------------------- 测试钩子
// 注入样本数据后直接出表，不触发任何网络请求；CDP 回归用。
// 明细键支持两种写法：复合键 "骑手id\u0001站点id"，或纯骑手id（归到通配站点，
// 只在账单里该骑手只有一个站点时生效，兼容旧样本）。
function hookPairMap(obj, conv) {
  const out = new Map();
  for (const [k, v] of Object.entries(obj || {})) {
    const parts = String(k).split("\u0001");
    const key = parts.length >= 2 ? pairKey(parts[0], parts[1]) : pairKey(k, ANY_SITE);
    out.set(key, conv(v));
  }
  return out;
}
window.__SET_WORKFORCE__ = (obj) => {
  state.errors = obj.errors || {};
  if (Array.isArray(obj.bills)) state.bills = obj.bills;
  if (Array.isArray(obj.staff)) state.staff = staffMap(obj.staff);
  else if (obj.staff instanceof Map) state.staff = obj.staff;
  if (Array.isArray(obj.clues)) state.clues = clueMap(obj.clues);
  else if (obj.clues instanceof Map) state.clues = obj.clues;
  if (obj.month && validMonth(obj.month)) { state.month = obj.month; syncMonthUI(); }
  // 真机测试注入出勤 / 考核运单明细，不发网络请求
  if (obj.att) {
    state.attBad = hookPairMap(obj.att.bad, (v) => num(v));
    state.attRun = hookPairMap(obj.att.run, (v) => new Set(v || []));
    state.attReady = true;
  }
  if (obj.kpi) {
    state.kpi = hookPairMap(obj.kpi, (v) =>
      Object.assign({ lgt: 0, complain: 0, negative: 0, early: 0, claim: 0, high: 0 }, v));
    state.kpiReady = true;
  }
  if (Array.isArray(obj.staff)) state.staffList = obj.staff;
  if (Array.isArray(obj.clues)) state.clueList = obj.clues;
  // v3.55.0：离线回归可直接注入本月出勤明细原始行（T-1~T-3 单量）
  if (Array.isArray(obj.attRows)) state.attRows = obj.attRows;
  // v3.32.0：规模汇总样本（站点→商圈片 / 区间 / 出勤明细 sheets），全部离线，不发请求
  if (obj.scale) {
    const sc = state.scale, o = obj.scale;
    sc.firstDiag = [];
    if (o.start) sc.start = o.start;
    if (o.end) sc.end = o.end;
    if (o.mode) { sc.mode = o.mode; $("scale-mode").value = o.mode; }
    if (o.days !== undefined) sc.days = clampScaleDays(o.days, SCALE_DAYS_MIN, SCALE_DAYS_MAX, SCALE_DAYS);
    if (o.onJobDays !== undefined) sc.onJobDays = clampScaleDays(o.onJobDays,
      SCALE_ONJOB_DAYS_MIN, SCALE_ONJOB_DAYS_MAX, SCALE_ONJOB_DAYS);
    if (o.firstDays !== undefined) sc.firstDays = clampScaleDays(o.firstDays,
      SCALE_FIRST_DAYS_MIN, SCALE_FIRST_DAYS_MAX, SCALE_FIRST_DAYS);
    if (Array.isArray(o.teams)) sc.teams = scaleTeamsWithAgency(o.teams);
    sc.areas = scaleAreaGroups(sc.teams);
    sc.left = o.left ? new Set(o.left) : scaleLeftRiders(state.staffList);
    if (state.staffList.length) sc.byTeam = scaleStaffStats(state.staffList, todayYmd());
    if (o.byTeam) for (const [tid, v] of Object.entries(o.byTeam)) sc.byTeam[tid] = v;
    const opts = scaleSheetOpts(sc);
    const [os, oe] = Array.isArray(o.onJobRange) ? o.onJobRange : scaleOnJobRange();
    const [fs, fe] = Array.isArray(o.firstRange) ? o.firstRange : scaleFirstRange();
    const nameToId = Object.create(null);
    for (const t of sc.teams) nameToId[t.name] = t.id;
    // v3.36.0：真机回归可直接注入 T0 实时考勤快照样本（与线上 exportAttendance 的列一致）
    sc.todayRows = Array.isArray(o.liveSheets)
      ? scaleTodayFromLiveSheets(o.liveSheets, nameToId, opts)
      : (Array.isArray(o.todayRows) ? o.todayRows : null);
    sc.liveToday = !!sc.todayRows;
    if (Array.isArray(o.sheets)) {
      sc.effective = scaleEffectiveFromSheets(o.sheets, sc.mode, nameToId, sc.start, sc.end, opts);
      sc.onJob = scaleOnJobFromSheets(o.sheets, sc.mode, nameToId, os, oe, opts);
      sc.onJobReady = true;
      const firstOpts = sc.todayRows ? Object.assign({}, opts, { todayRows: sc.todayRows }) : opts;
      sc.firstRun = scaleFirstRunFromSheets(o.sheets, nameToId, o.today || todayYmd(), fs, fe, firstOpts);
      sc.first7 = scaleFirstRun7(o.sheets, nameToId, o.today || todayYmd(), sc.firstDays,
        Object.assign({}, firstOpts, { todayRows: sc.todayRows }));
      sc.firstReady = true;
      sc.sheets = o.sheets;
    }
    if (o.effective) {
      sc.effective = new Map(Object.entries(o.effective).map(([k, v]) => [k, new Set(v || [])]));
    }
    if (o.onJob) {
      sc.onJob = new Map(Object.entries(o.onJob).map(([k, v]) => [k, new Set(v || [])]));
    }
    if (o.firstRun) {
      sc.firstRun = new Map(Object.entries(o.firstRun).map(([k, v]) => [k, new Set(v || [])]));
    }
    if (o.onJobReady !== undefined) sc.onJobReady = !!o.onJobReady;
    if (o.firstReady !== undefined) sc.firstReady = !!o.firstReady;
    sc.ready = o.ready !== false;
    sc.err = String(o.err || "");
    sc.attAt = String(o.attAt || "");
    sc.loading = false;
  }
  if (obj.attReady === false) { state.attReady = false; state.attBad = new Map(); state.attRun = new Map(); }
  if (obj.kpiReady === false) { state.kpiReady = false; state.kpi = new Map(); }
  // v3.54.0：离线回归可直接指定结算达标标准
  if (obj.hrTarget !== undefined) {
    state.hr.target = Math.max(HR_TARGET_MIN, Math.min(HR_TARGET_MAX, Math.round(num(obj.hrTarget))));
    $("btn-hr-target").textContent = `结算标准 ${state.hr.target}天`;
  }
  // v3.57.0：离线回归可指定待结算单价
  if (obj.hrPrice !== undefined) {
    state.hr.price = Math.max(HR_PRICE_MIN, Math.min(HR_PRICE_MAX, Math.round(num(obj.hrPrice))));
    if ($("btn-hr-price")) $("btn-hr-price").textContent = `待结算单价 ${int(state.hr.price)}元`;
  }
  // 真机回归可显式指定视图状态，避免上一次跑留下的 localStorage 偏好干扰
  if (Array.isArray(obj.frozen)) setFrozen(obj.frozen);
  if (obj.sort) state.sort = { key: obj.sort.key || "", dir: num(obj.sort.dir) };
  if (obj.clearView) clearView();
  state.pendingAtt = false; state.pendingKpi = false;
  state.loadedAt = new Date().toTimeString().slice(0, 5);
  applyData();
  setProgress(100, "");
  return state.rows.length;
};
window.__WF__ = { state, COLS, PAGE_COLS, buildRows, attachDetail, visibleRows, splitSep,
  staffMap, clueMap, money, attStatsFromSheets, monthSegments, monthBounds, exportCsv,
  applyData, loadKpiFlags, loadAttendance, KPI_FILTERS, violationMeta, applyViolationMeta,
  syncMonthUI, setMonth,
  hasKpiTag, keepKpiTagged, settledRows,
  // v3.41.0 差评 / 投诉补全（违规处罚 → 批量回查考核运单明细）
  parseKpiRows, loadViolationTrackingIds, API_VIOLATION, VIOL_SEG_DAYS, VIOL_BATCH,
  normId, pairKey, pairGet, hookPairMap,
  // v3.18.0 视图能力（真机回归用）
  cellText, sortVal, compareCell, filteredRows, toggleSort, clearView, activeFilterCount,
  colValues, openFilterPop, openFreezePop, applyFilterPop, closePop, setFrozen, applyFreeze,
  applyHrFreeze, HR_FROZEN,
  loadFrozen, DEFAULT_FROZEN, MAX_FROZEN, NUM_CSV,
  // v3.31.0 规模汇总 / v3.32.0 商圈片与口径修订 / v3.35.0 今日首跑新增口径
  ymdOf, parseYmd, shiftDay, todayYmd, defaultScaleRange, scaleOnJobRange, scaleFirstRange,
  scaleRangeDays, scaleShortOnJobRange, scaleShortFirstRange, isoWeek, dateSegments, parseDuration,
  scaleWeek, scaleBucket, manualRow, manualNum, scaleShortRange, scaleGlobalAgency, scaleAgencyOf,
  loadScaleManual, saveScaleManual,
  scaleAreaOfSite, scaleAreaGroups, scaleAreaKey, scaleSheetOpts, scaleLeftRiders,
  scaleTeamsFromBills, loadScaleTeams, scaleTeamsWithAgency, scaleStaffStats,
  scaleFirstRunFromSheets, scaleEffectiveFromSheets, scaleOnJobFromSheets,
  loadScaleSheets, loadScaleLiveSheets, scaleTodayFromLiveSheets, API_ATT_LIVE,
  computeScaleRows, scaleCell, renderScale,
  updateScaleDerived, loadScaleData, refreshScaleFirstRun, bindScaleEvents,
  clampScaleDays, loadScaleDays, saveScaleDays,
  openScaleSettings, closeScaleSettings, applyScaleSettings, bindScaleSettings,
  scaleDiagCount, firstDetailRows, renderFirstDetail, openFirstDetail, closeFirstDetail, bindFirstDetail,
  SCALE_FIRST_STATUS,
  // v3.37.0：右键手动增减 + 三类人数骑手明细
  scaleAdj, setScaleAdj, scaleAdjSum, adjFieldLabel, renderAdjSum, openScaleAdj, closeScaleAdj,
  applyScaleAdj, resetScaleAdj, bindScaleAdj,
  scaleAreaNameOf, scaleAreaOfTeam, scaleStaffPeople, scaleFirstPeople, scalePeopleRows,
  renderScalePeople, openScalePeople, closeScalePeople, bindScalePeople, SCALE_PEOPLE,
  SCALE_LS, SCALE_LS_DAYS, SCALE_DAYS, SCALE_ONJOB_DAYS, SCALE_FIRST_DAYS,
  SCALE_DAYS_MIN, SCALE_DAYS_MAX, SCALE_ONJOB_DAYS_MIN, SCALE_ONJOB_DAYS_MAX,
  SCALE_FIRST_DAYS_MIN, SCALE_FIRST_DAYS_MAX,
  SCALE_MODE_LABEL, SITE_TO_AREA, SCALE_AREA_ORDER, API_TEAMS,
  // v3.54.0 三方人资监控子模块
  HR_LS, HR_TARGET_DEFAULT, HR_TARGET_MIN, HR_TARGET_MAX, HR_NEAR_DAYS, HR_CARDS,
  HR_COLS, HR_NUM_CSV,
  loadHrTarget, saveHrTarget, hrSettlement, hrClueRank, hrClueRows, hrTime, hrPick,
  hrBaseDay, hrDayOrderMap, hrDayOrder,
  hrReached, hrBuildRows, hrSortVal, hrCompare, hrVisibleRows,
  hrCellText, hrColValues, hrActiveFilterCount, openHrFilterPop, applyHrFilterPop,
  hrCardMatch, hrSetCardFilter,
  // v3.57.0 结算预警 / 人资商结算分析 / 待结算单价
  HR_SETTLED_STATES, HR_PENDING_STATE, HR_PENDING_MIN_DAYS, HR_RISK_ORDER, HR_RISK_META,
  HR_RISK_CARDS, HR_AN_COLS, HR_PRICE_LS, HR_PRICE_DEFAULT,
  hrYmd, hrSettleYmd, hrDayDiff, hrRiskMatch, hrSetRiskFilter, renderHrRisk,
  loadHrPrice, saveHrPrice, hrPrice, hrCompanyStats, hrAnalysisTotals, hrAnCell,
  renderHrAnalysis, hrExportAnalysisCsv, openHrPrice, closeHrPrice, applyHrPrice, resetHrPrice,
  renderHr, renderHrSummary, renderHrTable, renderHrCompanyOptions,
  setHrView, hrToggleSort, hrExportCsv,
  openHrTarget, closeHrTarget, applyHrTarget, resetHrTarget, bindHrEvents,
  hrOpenNewTab, hrToggleFullscreen, hrSyncFullBtn, hrViewFromUrl };

// ---------------------------------------------------------------- 初始化
(async function init() {
  bindScaleSettings();               // v3.34.0 / v3.35.0：规模设置按钮（三个可调天数）
  bindFirstDetail();                  // v3.35.0：点「今日首跑」表头看逐人判定明细
  bindScalePeople();                  // v3.37.0：点今日入职 / 首跑 / 离职的数字看骑手明细
  bindScaleAdj();                     // v3.37.0：在职规模 / 有效出勤规模 右键手动增减
  bindScaleEvents();                 // v3.31.0：先设好汇总默认区间（天数可配），再渲染
  bindHrEvents();                     // v3.54.0：子模块页签 / 筛选 / 结算标准
  state.hr.target = loadHrTarget();
  state.hr.price = loadHrPrice();
  $("btn-hr-target").textContent = `结算标准 ${state.hr.target}天`;
  $("btn-hr-price").textContent = `待结算单价 ${int(state.hr.price)}元`;
  hrViewFromUrl();                    // v3.55.0：?view=hr 直接打开三方人资监控
  syncMonthUI();                       // v3.56.0：月份步进控件统一状态
  try {
    const m = chrome.runtime.getManifest && chrome.runtime.getManifest();
    if (m && m.version) $("tb-ver").textContent = "v" + m.version;
  } catch (e) { /* ignore */ }
  purgeStaleShared();                  // v3.58.43：先清旧版本整月缓存，给新缓存腾配额
  try { await extMsg({ type: "ENSURE_RULES" }); } catch (e) { /* ignore */ }
  if (window.__WB_TEST__) { applyData(); setProgress(100, ""); return; }
  loadAll();
})();

// 自动刷新：间隔取全局设置（默认 5 分钟，可在工具栏改）
// 页面不可见 / 弹层打开 / 输入中 / 正在加载时跳过
if (window.WBAutoRefresh) WBAutoRefresh.register(() => {
  try {
    if (document.hidden || state.loading || state.detailLoading) return;
    if (document.querySelector(".wf-pop:not([hidden])")) return;
    const ae = document.activeElement;
    if (ae && (ae.tagName === "INPUT" || ae.tagName === "SELECT" || ae.tagName === "TEXTAREA" || ae.isContentEditable)) return;
    loadAll();
  } catch (e) { /* ignore */ }
});
