// =====================================================================================
// P2 / 轨一 —— 30 m 火烧迹地"像元级"数据导出  v6   (gee_p2_pixel_export_v6.js)
// =====================================================================================
// 【为什么从 v5 的"多边形注册表"改成"像元表"】
//   v5 沿用原脚本架构：reduceToVectors 出斑块 + 每个斑块 9 次 reduceRegion。
//   实测（2003-04，一个 895 km² 方块）：989 个斑块 -> 单月近 9000 次服务端缩减。
//   全中国单年 1e4-1e5 个斑块，这个架构不可能跑完。
//   而组会 PPT 的分工本来就是"GEE 提供数据；本地 Python 跑 8-邻域 BFS 聚类 +
//   cKDTree 边缘距离"——聚类本来就在本地做。所以 GEE 只该交像元。
//
// 【v6 的职责边界】
//   GEE 只做两件事，导出两张 CSV：
//     ① fire_pixels：候选过火像元，每个 30 m 像元一行
//     ② mcd_pixels ：该年 MCD64A1 过火像元，每个 500 m 像元一行（供本地算事件时间证据）
//   多边形化、patch_id、面积门槛、dist_to_edge、Cox/GAM 全部留给本地 Python。
//
// 【与组会红线对齐】
//   * 只导出轻量 CSV。要素几何置空（setGeometry(null)）后 GEE 不会追加 .geo 列
//     => "剥离 .geo 属性" 天然满足。
//   * 硬主键：每行都带 pixel_key = P<year>_M<mm>_<lon*1e6>_<lat*1e6>，
//     下游用它与 (lon, lat, fire_year, fire_month) 咬合，严禁行序隐式对齐。
//   * 150 m 内缩只作为 in_core150 标记导出，绝不改动原始边界。
//   * 断言式自检：每月打印候选像元数；预览模式先看 schema 再开任务。
//
// 【下游（本地 Python，陶然）】
//   1) fire_pixels -> 8 邻域 BFS 聚类 -> patch_id
//   2) mcd_pixels  -> 每个斑块（含 300 m 缓冲）内 MCD 火像元的
//                     燃烧日 p10/p50/p90 -> 锚定月规则 + DOY 跨度规则
//   3) 面积门槛筛选 -> cKDTree 算 dist_to_edge（场内为正、场外为负）
//   4) 与 rNDVI 轨迹、气候、地形、火烧强度对接
// =====================================================================================


// -------------------------------------------------------------------------------------
// 1. 参数
// -------------------------------------------------------------------------------------

var YEAR = 2003;

// 'test'  = 用下面的小方块做 QC（推荐先跑这个）
// 'china' = 全中国（正式跑；务必先确认每月候选像元数量级）
var REGION_MODE = 'test';

// QC 小方块：由自动定位得到（2003 年火像元最多的 1° 块 = 黑龙江东部，3-4 月为主）
var testRegion = ee.Geometry.Rectangle([130.58, 47.62, 131.08, 48.12]);

// 'preview' = 只打印 schema 与计数，不建任务（先跑这个）
// 'export'  = 建立 Drive 导出任务
var MODE = 'preview';

// 月度候选的定义（与 v5 完全一致，保证可比）
var DNBR_THRESHOLD = 0.15;          // 边界证据阈值，不是火烧强度
var MCD_CONTEXT_BUFFER_M = 1500;    // MCD 只定义搜索域，Landsat 可在其外扩展
var MCD_CONFIRM_BUFFER_M = 300;     // 本地算 MCD 证据时的缓冲（写在契约里，GEE 不参与）
var POST_GAP_DAYS = 30;
var POST_WINDOW_DAYS = 120;
var MIN_BASELINE_OBS = 2;
var MIN_POST_OBS = 2;
var LANDSAT_SCALE_M = 30;
var ERODE_DISTANCE_M = 150;         // 内缩，仅作 QC 标记

// ---- 边界质量与米制坐标（v6 新增）----
// 去孤立噪点：3x3 窗口内候选像元少于 N 个的像元剔除（N=3 即"自己 + 至少 2 个邻居"）。
//   (a) 边界可信：去掉椒盐点，不让噪点把斑块周长和 dist_to_edge 带偏；
//   (b) 对照环几何：这一步不能省 —— 单个孤立噪点会在它周围生成一个
//       300-1500 m 的空心对照环，面积约 7500 个像元；不去噪的话对照环会被噪点撑爆。
//   (c) 事件独立：不产生"假微斑块"这种伪独立事件。
//
// !! 这里**不做** MMU（最小制图单元 = 1 ha）。
//    原因一：GEE 的 connectedPixelCount 在官方文档里没写清语义（超过 maxSize 的
//            连通域是"计数封顶"还是"整体掩膜掉"），而 connectedComponents 明确是
//            掩膜掉 —— 赌错会把 9 ha 以上的大斑块整片删掉。
//    原因二：实测 maxSize=1024 直接 Computation timed out（它是迭代式邻域传播，
//            成本随 maxSize 放大，官方默认值才 100）。
//    权威 MMU 交给本地 BFS：它有精确的连通域大小，还能把"剔除了多少碎斑块"
//    写进审计表，比 GEE 静默过滤更可复核。
var MIN_CANDIDATE_NEIGHBORS = 3;

// 空间分组变量（供本地做空间阻断验证与随机效应分组）
var BLOCK_SIZE_M = 50000;

// 空月份跳过（该月研究区内无 MCD 过火像元）
var SKIP_EMPTY_MONTHS = true;

// 统计与预览
var PRINT_PIXEL_COUNTS = true;      // 打印每月候选像元数（全中国时请确认量级再开）
var PREVIEW_N = 5;                  // 预览打印几条
// preview 模式下 sample() 的抽样比例：只抽 2%，避免为打印 5 行而全量采样
// （全量采样在交互环境很慢；导出模式不受影响，仍是全采样）
// !! 注意：预览打印的"火像元表条数"是这个 2% 子样本，不是全量；全量约等于它的 50 倍。
var PREVIEW_SAMPLE_FACTOR = 0.02;

// preview 模式只算这一个月（0 = 全部有效月份）。
// 为什么需要它：预览一次要发几十个请求，三个月一起跑很容易撞上
// "Failed to contact Earth Engine servers"（传输层失败，不是算力失败）。
// 只跑一个月，请求数降到 1/3，交互环境稳得多。导出模式不受它影响。
var PREVIEW_ONLY_MONTH = 4;

// preview 是否也计算对照环。默认 false：
//   环要在 30 m 上做 1500 m 半径的膨胀（101 x 101 核），是预览里最重的一步，
//   而且它不影响 Q1 数值。导出模式照常计算。
var PREVIEW_SKIP_RING = true;

// ---- QC：dNBR 阈值扫描 + Q1 边界一致性指标（对照 MCD64A1 独立参考）----
// 为什么要在 GEE 里算：DNBR_THRESHOLD 按 Q1 判据必须"按提取质量选"，
// 而质量指标只能靠候选与独立参考比对算出来；它同时给出导出体积曲线。
var QC_QUALITY_SWEEP = true;
var SWEEP_THRESHOLDS = [0.15, 0.20, 0.30];          // 阈值行的体积对照
var FUNNEL_SUPPORT_RADII_M = [250, 500, 1000, 1500]; // 同月 MCD 支撑的距离带
var FUNNEL_OBS_MIN = 4;            // 漏斗里"更严观测数"那一档
var MCD_OMISSION_RADIUS_M = 250;   // MCD 过火像元这个半径内有候选像元算"被检出"

// ---- QC 对照：post 窗口时机 ----
// 假设：东北 4 月以草本/农田火为主，若 post 从 6 月才开始、跨 4 个月取中位数，
// 草已返青、信号被抹平，于是 4 月的火烧迹地检不出来（实测 4 月 MCD 火像元只有
// 32% 被检出，且放宽容差到 500 m 也一个都不多）。
// 这里用"更早更短"的窗口做对照：若检出率明显回升，则问题在窗口时机而非阈值。
var QC_ALT_WINDOW_TEST = true;
var QC_ALT_POST_GAP_DAYS = 10;
var QC_ALT_POST_WINDOW_DAYS = 45;
// !! omission 的分母必须是**本月** MCD 像元数。
//    上一版用年度 497 做分母，把 2/5/11 月这些根本没参与计算的月份也算成漏检，
//    于是得到 0.74 这种被严重夸大的数，不能用。
// !! 也不要再用"离 MCD 多少米内算命中"当 commission：
//    本设计明确允许 Landsat 在 MCD 像元外扩展 1500 m（MCD_CONTEXT_BUFFER_M），
//    所以"离 MCD 远"本身不是错误，只能作为距离带描述。


// 导出开关
var EXPORT_FIRE_PIXELS = true;
var EXPORT_MCD_PIXELS = true;
// 导出粒度固定为"每月一个任务"（更稳：某个月失败不影响其它月，也便于分批下载）。
// 若要合成单个任务，需要把 Export 移到月份循环之外、对整年集合导出一次 —— 需要时再说。

// -------------------------------------------------------------------------------------
// 对照像元环（"斑块与对照"里的"对照"）—— 口径已定：
//   距火烧边界最近 300 m、最远 1500 m，环宽 1200 m
//   敏感性分析预留：300-1000 m / 300-1500 m / 300-2000 m
//
// !! 方法学红线（必须写进论文方法）
//    正文采用哪一档，只能按"火烧迹地提取质量"选，**不许**按"哪一档让边缘效应
//    最显著"选。同一判据也适用于 DNBR_THRESHOLD 与 MCD_CONTEXT_BUFFER_M。
//    质量判据 Q1-Q3 见文末数据契约 E 节；参数一经确定即冻结，不要边看结果边调。
//
// 体积估算（务必先看 preview 的月度计数表）：
//    对照环面积量级约 = 火场周长 x 1200 m，对 10 ha 左右的斑块通常是火像元数的
//    5-15 倍，所以默认均匀随机抽 10%。
// -------------------------------------------------------------------------------------
var EXPORT_CONTROL_RING = true;
var RING_INNER_M = 300;             // 距火烧边界最近距离
var RING_OUTER_M = 1500;            // 距火烧边界最远距离（环宽 = 1200 m）
var RING_FACTOR = 0.1;              // 均匀随机抽 10%（控制导出体积）
var RANDOM_SEED = 0;                // 固定种子，保证可复现（红线：抽样必须可复现）

var EXPORT_FOLDER = 'GEE_exports_P2_v6';

var PREFIX = 'P2_30m_' + YEAR + (REGION_MODE === 'china' ? '_CN' : '_TEST');


// -------------------------------------------------------------------------------------
// 2. 参数检查
// -------------------------------------------------------------------------------------

if (DNBR_THRESHOLD <= 0) throw new Error('DNBR_THRESHOLD 必须 > 0');
if (POST_GAP_DAYS < 0 || POST_WINDOW_DAYS <= 0) throw new Error('POST 窗口参数非法');
if (MODE !== 'preview' && MODE !== 'export') throw new Error("MODE 只能是 'preview' 或 'export'");
if (REGION_MODE !== 'test' && REGION_MODE !== 'china') throw new Error("REGION_MODE 只能是 'test' 或 'china'");


// -------------------------------------------------------------------------------------
// 3. 研究区与分析投影
// -------------------------------------------------------------------------------------

var studyArea = (REGION_MODE === 'china')
  ? ee.FeatureCollection('FAO/GAUL/2015/level0')
      .filter(ee.Filter.eq('ADM0_NAME', 'China'))
      .geometry()
  : testRegion;

// 分析投影：实测 'EPSG:6933' 字符串会被 GEE 拒绝
// （Projection: The CRS of a map projection could not be parsed），
// 用 WKT 定义等价的 EASE-Grid 2.0 Global 等积投影即可（reproject / reduceRegion 都吃）。
var EASE_GRID2_WKT =
  'PROJCS["WGS_1984_NSIDC_EASE_Grid_2.0_Global",' +
  'GEOGCS["GCS_WGS_1984",' +
  'DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],' +
  'PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],' +
  'PROJECTION["Cylindrical_Equal_Area"],' +
  'PARAMETER["False_Easting",0.0],' +
  'PARAMETER["False_Northing",0.0],' +
  'PARAMETER["Central_Meridian",0.0],' +
  'PARAMETER["Standard_Parallel_1",30.0],' +
  'UNIT["Meter",1.0],' +
  'AUTHORITY["EPSG","6933"]]';

var ANALYSIS_CRS = ee.Projection(EASE_GRID2_WKT);
var ANALYSIS_CRS_NAME = 'EASE-Grid 2.0 Global (WKT, equal-area, meters)';


// -------------------------------------------------------------------------------------
// 4. 输入集合与通用工具
// -------------------------------------------------------------------------------------

var mcd64 = ee.ImageCollection('MODIS/061/MCD64A1');

var SR_SCALE = 0.0000275;
var SR_OFFSET = -0.2;

function makeDate(year, month, day) {
  var mm = month < 10 ? '0' + month : '' + month;
  var dd = day < 10 ? '0' + day : '' + day;
  return ee.Date(year + '-' + mm + '-' + dd);
}

// 参数化版本：正式跑用 POST_GAP_DAYS / POST_WINDOW_DAYS，QC 对照用变体参数
function getPhenologyMatchedWindowsCustom(year, month, gapDays, windowDays) {
  var fireMonthStart = makeDate(year, month, 1);
  var fireMonthEnd = fireMonthStart.advance(1, 'month');
  var postStart = fireMonthEnd.advance(gapDays, 'day');
  var postEnd = postStart.advance(windowDays, 'day');
  return {
    fireMonthStart: fireMonthStart,
    fireMonthEnd: fireMonthEnd,
    baselineStart: postStart.advance(-1, 'year'),
    baselineEnd: postEnd.advance(-1, 'year'),
    postStart: postStart,
    postEnd: postEnd
  };
}

function getPhenologyMatchedWindows(year, month) {
  return getPhenologyMatchedWindowsCustom(year, month, POST_GAP_DAYS, POST_WINDOW_DAYS);
}

// ---- Landsat QA（C02 L2：bit0 fill, bit1 dilated cloud, bit3 cloud,
//      bit4 shadow, bit5 snow, bit7 water；L8 额外 bit2 cirrus）----
function maskL57(image) {
  var qa = image.select('QA_PIXEL');
  var rad = image.select('QA_RADSAT');
  var good = qa.bitwiseAnd(1).eq(0)
    .and(qa.bitwiseAnd(2).eq(0))
    .and(qa.bitwiseAnd(8).eq(0))
    .and(qa.bitwiseAnd(16).eq(0))
    .and(qa.bitwiseAnd(32).eq(0))
    .and(qa.bitwiseAnd(128).eq(0))
    .and(rad.eq(0));
  return image.updateMask(good);
}

function maskL8(image) {
  var qa = image.select('QA_PIXEL');
  var rad = image.select('QA_RADSAT');
  var good = qa.bitwiseAnd(1).eq(0)
    .and(qa.bitwiseAnd(2).eq(0))
    .and(qa.bitwiseAnd(4).eq(0))
    .and(qa.bitwiseAnd(8).eq(0))
    .and(qa.bitwiseAnd(16).eq(0))
    .and(qa.bitwiseAnd(32).eq(0))
    .and(qa.bitwiseAnd(128).eq(0))
    .and(rad.eq(0));
  return image.updateMask(good);
}

// ---- NBR（全部输出单波段 'NBR'，这样合并 L5/L7/L8 后集合是同构的）----
function computeNBR_L57(image) {
  var nir = image.select('SR_B4').multiply(SR_SCALE).add(SR_OFFSET);
  var swir2 = image.select('SR_B7').multiply(SR_SCALE).add(SR_OFFSET);
  return nir.subtract(swir2).divide(nir.add(swir2)).rename('NBR')
    .copyProperties(image, ['system:time_start']);
}

function computeNBR_L8(image) {
  var nir = image.select('SR_B5').multiply(SR_SCALE).add(SR_OFFSET);
  var swir2 = image.select('SR_B7').multiply(SR_SCALE).add(SR_OFFSET);
  return nir.subtract(swir2).divide(nir.add(swir2)).rename('NBR')
    .copyProperties(image, ['system:time_start']);
}

function getNBRComposite(startDate, endDate, region) {
  var l5 = ee.ImageCollection('LANDSAT/LT05/C02/T1_L2')
    .filterDate(startDate, endDate).filterBounds(region)
    .map(maskL57).map(computeNBR_L57);
  var l7 = ee.ImageCollection('LANDSAT/LE07/C02/T1_L2')
    .filterDate(startDate, endDate).filterBounds(region)
    .map(maskL57).map(computeNBR_L57);
  var l8 = ee.ImageCollection('LANDSAT/LC08/C02/T1_L2')
    .filterDate(startDate, endDate).filterBounds(region)
    .map(maskL8).map(computeNBR_L8);

  var merged = l5.merge(l7).merge(l8);

  return {
    nbr: merged.median().rename('NBR').clip(region),
    obs: merged.count().rename('obs_count').clip(region),
    sceneSize: merged.size(),
    l5Size: l5.size(),
    l7Size: l7.size(),
    l8Size: l8.size()
  };
}

function bitIsOne(qa, bit) {
  return qa.bitwiseAnd(1 << bit).neq(0);
}

// ---- 月度 MCD64A1（bit0 陆地、bit1 有效、bit2 映射期偏短）----
function getMCDMonthInfo(year, month) {
  var start = makeDate(year, month, 1);
  var monthly = mcd64.filterDate(start, start.advance(1, 'month'));
  var image = ee.Image(monthly.first());

  var burnDate = image.select('BurnDate');
  var qa = image.select('QA');

  var valid = bitIsOne(qa, 0)                 // 陆地
    .and(bitIsOne(qa, 1))                     // 有效数据
    .and(burnDate.gt(0));                     // 有燃烧日

  return {
    imageCount: monthly.size(),
    seed: valid.rename('mcd_seed').toByte(),
    burnDoy: burnDate.updateMask(valid).rename('mcd_burn_doy').toInt16(),
    uncertainty: image.select('Uncertainty').updateMask(valid).rename('mcd_uncertainty'),
    shortened: bitIsOne(qa, 2).updateMask(valid).rename('mcd_shortened').toByte()
  };
}


// -------------------------------------------------------------------------------------
// 5. 年度 MCD 支撑（用于"事件时间证据"表，供本地算锚定月/DOY 跨度）
// -------------------------------------------------------------------------------------

var monthlyMCDInfo = [];
for (var m0 = 1; m0 <= 12; m0++) {
  monthlyMCDInfo.push(getMCDMonthInfo(YEAR, m0));
}

var annualMCDSeed = null;
var annualBurnDoy = null;
var annualUncertainty = null;
var annualShortened = null;

for (var k = 0; k < 12; k++) {
  var info = monthlyMCDInfo[k];
  if (annualMCDSeed === null) {
    annualMCDSeed = info.seed.unmask(0).rename('mcd_seed');
    annualBurnDoy = info.burnDoy.unmask(0).rename('mcd_burn_doy');
    annualUncertainty = info.uncertainty.unmask(0).rename('mcd_uncertainty');
    annualShortened = info.shortened.unmask(0).rename('mcd_shortened');
  } else {
    annualMCDSeed = annualMCDSeed.or(info.seed.unmask(0)).rename('mcd_seed');
    annualBurnDoy = annualBurnDoy.max(info.burnDoy.unmask(0)).rename('mcd_burn_doy');
    annualUncertainty = annualUncertainty.max(info.uncertainty.unmask(0)).rename('mcd_uncertainty');
    annualShortened = annualShortened.max(info.shortened.unmask(0)).rename('mcd_shortened');
  }
}

annualBurnDoy = annualBurnDoy.updateMask(annualMCDSeed);
annualUncertainty = annualUncertainty.updateMask(annualMCDSeed);
annualShortened = annualShortened.updateMask(annualMCDSeed);


// -------------------------------------------------------------------------------------
// 6. MCD 过火像元表（每个 500 m 像元一行）
//    下游用它 + 斑块几何算：锚定月规则、BurnDate p10/p50/p90、DOY 跨度规则
// -------------------------------------------------------------------------------------

var mcdStack = ee.Image.cat([
  annualMCDSeed.rename('mcd_seed'),
  annualBurnDoy.rename('burn_doy'),
  annualUncertainty.rename('uncertainty'),
  annualShortened.rename('shortened')
]);

var mcdPts = mcdStack.updateMask(annualMCDSeed).sample({
  region: studyArea,
  scale: 500,                     // 不指定投影 -> 用 MCD 自身投影，避免重采样伪像
  geometries: true,
  dropNulls: true,
  tileScale: 4
});

var mcdTable = mcdPts.map(function (f) {
  var c = f.geometry().coordinates();
  var lon = ee.Number(c.get(0));
  var lat = ee.Number(c.get(1));
  var doy = ee.Number(f.get('burn_doy'));
  var d = ee.Date.fromYMD(YEAR, 1, 1).advance(doy.subtract(1), 'day');

  // 硬主键（%.0f 对 double 安全；原脚本的 %d 有 Java Formatter 异常风险）
  var pixelKey = ee.String('M').cat('' + YEAR).cat('_')
    .cat(lon.multiply(1e6).round().format('%.0f')).cat('_')
    .cat(lat.multiply(1e6).round().format('%.0f'));

  return f.set({
    pixel_key: pixelKey,
    lon: lon,
    lat: lat,
    burn_year: YEAR,
    // 与 v5 原脚本同一套换算：YEAR-01-01 + (doy-1) 天所在的月份
    burn_month: d.get('month'),
    burn_date: d.format('YYYY-MM-dd')
  }).setGeometry(null);
});


// 同月 MCD 支撑的距离带：在 500 m MCD 网格上做米制膨胀，成本极低
function supportBand(seedImg, radiusM) {
  return seedImg.unmask(0)
    .clip(studyArea.buffer(radiusM))
    .focalMax(radiusM, 'circle', 'meters', 1)
    .gt(0);
}


// 空间分组编号：按米制坐标切 BLOCK_SIZE_M 网格
function blockIdOf(x, y) {
  return ee.String('B')
    .cat(ee.Number(x).divide(BLOCK_SIZE_M).floor().format('%.0f'))
    .cat('_')
    .cat(ee.Number(y).divide(BLOCK_SIZE_M).floor().format('%.0f'));
}


// -------------------------------------------------------------------------------------
// 7. 逐月：候选过火像元 -> 像元表
// -------------------------------------------------------------------------------------

var monthlyPixelCounts = [];
var qcImages = [];

for (var month = 1; month <= 12; month++) {

  var mcdInfo = monthlyMCDInfo[month - 1];
  var mcdSeed = mcdInfo.seed;

  // ---- 7.1 空月份跳过（省掉 2 次 Landsat 合成）----
  var monthSeedCount = ee.Number(
    mcdSeed.selfMask().reduceRegion({
      reducer: ee.Reducer.count(),
      geometry: studyArea,
      scale: 500,
      maxPixels: 1e9,
      tileScale: 4
    }).get('mcd_seed', 0)
  ).getInfo();

  if (SKIP_EMPTY_MONTHS && monthSeedCount === 0) {
    print('月份 ' + month + '：研究区内无 MCD 过火像元，跳过。');
    continue;
  }

  // 预览模式只跑指定月份（控制请求数，避免传输层失败）
  if (MODE === 'preview' && PREVIEW_ONLY_MONTH > 0 && month !== PREVIEW_ONLY_MONTH) {
    print('月份 ' + month + '：preview 只跑 ' + PREVIEW_ONLY_MONTH + ' 月，跳过。');
    continue;
  }

  // ---- 7.2 搜索域：MCD 支撑（本月 ± 1 月）膨胀 1500 m ----
  // 注意：必须先 clip 再 focalMax。GEE 不会把 clip 下推到 focal 之前，
  // 而 MCD64A1 是全球 500 m 影像，否则每个月都在整幅全球影像上做形态学膨胀。
  var eventSupportSeed = mcdSeed.unmask(0);
  if (month > 1) {
    eventSupportSeed = eventSupportSeed.or(monthlyMCDInfo[month - 2].seed.unmask(0));
  }
  if (month < 12) {
    eventSupportSeed = eventSupportSeed.or(monthlyMCDInfo[month].seed.unmask(0));
  }
  eventSupportSeed = eventSupportSeed.rename('mcd_event_support_seed');

  var searchZone = eventSupportSeed
    .clip(studyArea.buffer(MCD_CONTEXT_BUFFER_M))
    .focalMax(MCD_CONTEXT_BUFFER_M, 'circle', 'meters', 1)
    .gt(0)
    .clip(studyArea);

  // ---- 7.3 物候匹配的 Landsat 窗口（与 v5 一致）----
  var win = getPhenologyMatchedWindows(YEAR, month);
  var baseline = getNBRComposite(win.baselineStart, win.baselineEnd, studyArea);
  var post = getNBRComposite(win.postStart, win.postEnd, studyArea);

  var dnbr = baseline.nbr.subtract(post.nbr).rename('dnbr');
  var baselineObs = baseline.obs.rename('baseline_obs');
  var postObs = post.obs.rename('post_obs');

  // ---- 7.4 候选像元 ----
  var enoughObs = baselineObs.gte(MIN_BASELINE_OBS).and(postObs.gte(MIN_POST_OBS));
  var candidate = dnbr.gte(DNBR_THRESHOLD)
    .and(enoughObs)
    .and(searchZone)
    .unmask(0)
    .rename('burn_candidate')
    .toByte();

  var candidateMask = candidate.eq(1);

  // ---- 7.5 边界质量：3x3 邻域去孤立噪点（不做 MMU）----
  // candidateMask 是 0/1 且无掩膜，所以 focalMean(3x3) 乘 9 就等于窗口内候选像元个数。
  // 只保留"自己 + 至少 (MIN_CANDIDATE_NEIGHBORS - 1) 个邻居"的像元。
  // 一次焦点运算，成本可忽略（对比：connectedPixelCount(1024) 会直接超时）。
  var neighborCount3x3 = candidateMask
    .focalMean(1, 'square', 'pixels', 1)
    .multiply(9);

  var candidateClean = candidateMask
    .and(neighborCount3x3.gte(MIN_CANDIDATE_NEIGHBORS))
    .rename('candidate_clean');

  // ---- 7.6 150 m 内缩（仅 QC 标记，不改原始边界）----
  var core150 = candidateClean.unmask(0)
    .reproject({ crs: ANALYSIS_CRS, scale: LANDSAT_SCALE_M })
    .focalMin(ERODE_DISTANCE_M, 'circle', 'meters', 1)
    .eq(1);

  // ---- 7.7 米制像元坐标（等积投影，单位米）----
  // 本地算 dist_to_edge 必须用米制平面坐标。绝不能拿 lon/lat 当平面坐标：
  // 47.9°N 处 1° 经度只有 74.6 km，而 1° 纬度是 111.3 km，直接用经纬度约有 33% 误差。
  var projectedCoords = ee.Image.pixelCoordinates(ANALYSIS_CRS)
    .rename(['x_m', 'y_m'])
    .updateMask(candidateClean);

  // ---- 7.8 打包成待采样影像 ----
  // 所有波段统一用同一个掩膜（candidateClean）——sample 的 dropNulls 默认为 true，
  // 只要有一个波段为 null 就会丢点，掩膜不一致会静默丢像元。
  var fireStack = ee.Image.cat([
    dnbr.updateMask(candidateClean).rename('dnbr'),
    baselineObs.updateMask(candidateClean).rename('baseline_obs'),
    postObs.updateMask(candidateClean).rename('post_obs'),
    core150.unmask(0).updateMask(candidateClean).rename('in_core150'),
    projectedCoords
  ]);

  // 导出模式：全采样（factor=null，每个候选像元一行）
  // 预览模式：只抽 PREVIEW_SAMPLE_FACTOR，避免为看 5 行而全量计算
  var fireSampleFactor = (MODE === 'preview') ? PREVIEW_SAMPLE_FACTOR : null;

  var firePts = fireStack.sample({
    region: studyArea,
    scale: LANDSAT_SCALE_M,
    projection: ANALYSIS_CRS,
    factor: fireSampleFactor,
    geometries: true,
    dropNulls: true,
    tileScale: 4
  });

  var fireTable = firePts.map(function (f) {
    var c = f.geometry().coordinates();
    var lon = ee.Number(c.get(0));
    var lat = ee.Number(c.get(1));
    var monthKey = month < 10 ? '0' + month : '' + month;

    var pixelKey = ee.String('P').cat('' + YEAR).cat('_M').cat(monthKey).cat('_')
      .cat(lon.multiply(1e6).round().format('%.0f')).cat('_')
      .cat(lat.multiply(1e6).round().format('%.0f'));

    return f.set({
      pixel_key: pixelKey,
      lon: lon,
      lat: lat,
      x_m: ee.Number(f.get('x_m')),
      y_m: ee.Number(f.get('y_m')),
      block_id: blockIdOf(f.get('x_m'), f.get('y_m')),
      fire_year: YEAR,
      fire_month: month,
      pixel_class: 'fire'
    }).setGeometry(null);          // 置空几何 -> CSV 不会出现 .geo 列
  });

  // ---- 7.7 对照环（可选）----
  var tableForExport = fireTable;
  if (EXPORT_CONTROL_RING && !(MODE === 'preview' && PREVIEW_SKIP_RING)) {
    // 环的几何基准是**最终火场**（candidateClean），在等积投影上做米制膨胀，
    // 这样"300 m / 1500 m"才是真正的米制距离。
    var near = candidateClean.unmask(0)
      .reproject({ crs: ANALYSIS_CRS, scale: LANDSAT_SCALE_M })
      .focalMax(RING_OUTER_M, 'circle', 'meters', 1).eq(1);
    var tooNear = candidateClean.unmask(0)
      .reproject({ crs: ANALYSIS_CRS, scale: LANDSAT_SCALE_M })
      .focalMax(RING_INNER_M, 'circle', 'meters', 1).eq(1);

    var ringMask = near.and(tooNear.not())
      .and(candidateMask.not())          // 排除原始候选（含被碎的噪点，避免歧义对照）
      .and(candidateClean.not())
      .and(annualMCDSeed.eq(0))          // 该年 MCD 未过火
      .and(dnbr.lt(DNBR_THRESHOLD));     // 且 Landsat 也没有燃烧信号

    var ringStack = ee.Image.cat([
      dnbr.updateMask(ringMask).rename('dnbr'),
      baselineObs.updateMask(ringMask).rename('baseline_obs'),
      postObs.updateMask(ringMask).rename('post_obs'),
      ee.Image.constant(0).rename('in_core150').updateMask(ringMask),
      ee.Image.pixelCoordinates(ANALYSIS_CRS).rename(['x_m', 'y_m']).updateMask(ringMask)
    ]);

    var ringTable = ringStack.sample({
      region: studyArea,
      scale: LANDSAT_SCALE_M,
      projection: ANALYSIS_CRS,
      factor: (MODE === 'preview') ? PREVIEW_SAMPLE_FACTOR : RING_FACTOR,
      seed: RANDOM_SEED,
      geometries: true,
      dropNulls: true,
      tileScale: 4
    }).map(function (f) {
      var c = f.geometry().coordinates();
      var lon = ee.Number(c.get(0));
      var lat = ee.Number(c.get(1));
      var monthKey = month < 10 ? '0' + month : '' + month;
      var pixelKey = ee.String('C').cat('' + YEAR).cat('_M').cat(monthKey).cat('_')
        .cat(lon.multiply(1e6).round().format('%.0f')).cat('_')
        .cat(lat.multiply(1e6).round().format('%.0f'));
      return f.set({
        pixel_key: pixelKey,
        lon: lon,
        lat: lat,
        x_m: ee.Number(f.get('x_m')),
        y_m: ee.Number(f.get('y_m')),
        block_id: blockIdOf(f.get('x_m'), f.get('y_m')),
        fire_year: YEAR,
        fire_month: month,
        pixel_class: 'control'
      }).setGeometry(null);
    });

    tableForExport = fireTable.merge(ringTable);
  }

  // ---- 7.8 计数（可选）与预览 ----
  // 统计范围：只在搜索域 footprint 内，避免全中国时对 1e10 个 30 m 像元做缩减
  var countGeom = searchZone.selfMask().geometry(100, ANALYSIS_CRS);

  if (PRINT_PIXEL_COUNTS) {
    var fireCount = ee.Number(
      candidate.selfMask().reduceRegion({
        reducer: ee.Reducer.count(),
        geometry: countGeom,
        scale: LANDSAT_SCALE_M,
        crs: ANALYSIS_CRS,
        maxPixels: 1e9,
        tileScale: 4
      }).get('burn_candidate', 0)
    );

    // 碎斑过滤后的计数：这张表能看出"边界质量"这道关砍掉了多少
    var cleanCount = ee.Number(
      candidateClean.selfMask().reduceRegion({
        reducer: ee.Reducer.count(),
        geometry: countGeom,
        scale: LANDSAT_SCALE_M,
        crs: ANALYSIS_CRS,
        maxPixels: 1e9,
        tileScale: 4
      }).get('candidate_clean', 0)
    );

    monthlyPixelCounts.push(
      ee.Feature(null, {
        year: YEAR,
        fire_month: month,
        mcd_seed_count: monthSeedCount,
        candidate_pixel_count: fireCount,
        candidate_area_ha: fireCount.multiply(LANDSAT_SCALE_M * LANDSAT_SCALE_M).divide(10000),
        speckle_filtered_count: cleanCount,
        speckle_filtered_area_ha: cleanCount.multiply(LANDSAT_SCALE_M * LANDSAT_SCALE_M).divide(10000),
        speckle_dropped_pixels: fireCount.subtract(cleanCount),
        baseline_scenes: baseline.sceneSize,
        post_scenes: post.sceneSize,
        baseline_start: win.baselineStart.format('YYYY-MM-dd'),
        post_start: win.postStart.format('YYYY-MM-dd')
      })
    );
    print('月份 ' + month + '：区内 MCD 火像元 ' + monthSeedCount + '，候选像元数见审计表。');
  }

  // ---- 7.9 QC：候选漏斗 + Q1 质量（对照 MCD64A1 独立参考）----
  //
  // 全部数值放进**一个要素**，只打印一次 —— 因为实测 print 的每个参数都是一次
  // 独立的服务端调用，参数一多就会有随机请求失败（上一版 9 个参数就挂了一个）。
  //
  // 字段含义：
  //   A_base_015      基础候选（dNBR>=0.15 & obs>=2 & 搜索域）
  //   A2_thr020/A3_thr030  单纯抬阈值的体积对照
  //   B_same1500      加"同月 MCD 支撑（1500 m）"后的体积
  //   C_same1000      支撑半径收到 1000 m
  //   D_same500       支撑半径收到 500 m
  //   E_same500_obs   再要求两个窗口都 >= FUNNEL_OBS_MIN 次有效观测
  //   F_despeckled    3x3 去噪后
  //   G_core150       150 m 内缩后仍有核心的像元数（边缘分析的可用样本量上限）
  //   S_B/S_C/S_D     B/C/D 三档里 dNBR>=0.30（强燃烧）的像元数
  //   strong_share_X  S_X / X：该档位留下来的是真实火烧还是弱信号噪声的判据
  //   mcd_hit_250m/500m   本月 MCD 过火像元被检出的个数（两个容差）
  //   omission_250m/500m  1 - hit / 本月 MCD 数：漏检率（分母必须是本月）
  //
  // 关键性质（可从定义推出，不需要再测）：
  //   "候选像元落在本月 MCD 像元 c 的 250 m 内"本身就满足"它落在某个本月 MCD 像元的
  //   >= 250 m 范围内"，所以把同月支撑半径从 1500 收到 250 **不会改变** omission。
  //   即：同月支撑约束是**零 omission 代价**的降体积手段（B/C/D 三档 omission 相同）。
  if (QC_QUALITY_SWEEP) {
    var base = dnbr.gte(DNBR_THRESHOLD)
      .and(enoughObs)
      .and(searchZone)
      .unmask(0);

    var obsStrict = baselineObs.gte(FUNNEL_OBS_MIN).and(postObs.gte(FUNNEL_OBS_MIN));

    // 强燃烧参照：dNBR>=0.30（比 0.15 更接近"确实烧过"，用来判断各档位保留下来的是
    // 真实火烧还是弱信号噪声）。注意 dNBR 是边界证据，不是最终火烧强度。
    var strong = dnbr.gte(0.30);

    // ---- 变体窗口：post 提前并缩短 ----
    var altWin = getPhenologyMatchedWindowsCustom(
      YEAR, month, QC_ALT_POST_GAP_DAYS, QC_ALT_POST_WINDOW_DAYS);
    var altBase = getNBRComposite(altWin.baselineStart, altWin.baselineEnd, studyArea);
    var altPost = getNBRComposite(altWin.postStart, altWin.postEnd, studyArea);
    var altDnbr = altBase.nbr.subtract(altPost.nbr);
    var altEnoughObs = altBase.obs.gte(MIN_BASELINE_OBS)
      .and(altPost.obs.gte(MIN_POST_OBS));
    var altCand = altDnbr.gte(DNBR_THRESHOLD)
      .and(altEnoughObs)
      .and(searchZone)
      .unmask(0);
    var altStrong = altDnbr.gte(0.30);

    var sup250 = supportBand(mcdSeed, 250);
    var sup500 = supportBand(mcdSeed, 500);
    var sup1000 = supportBand(mcdSeed, 1000);
    var sup1500 = supportBand(mcdSeed, 1500);

    // ---- 30 m 尺度：12 个计数合并成一次缩减 ----
    // A3_thr030 已经等价于 base ∧ strong，所以强燃烧印证只需在 B/C/D 三档上加。
    var funnelStack = ee.Image.cat([
      base.selfMask().rename('A_base'),
      dnbr.gte(0.20).and(enoughObs).and(searchZone).unmask(0).selfMask().rename('A2_thr020'),
      strong.and(enoughObs).and(searchZone).unmask(0).selfMask().rename('A3_thr030'),
      base.and(sup1500).selfMask().rename('B_same1500'),
      base.and(sup1000).selfMask().rename('C_same1000'),
      base.and(sup500).selfMask().rename('D_same500'),
      base.and(sup500).and(obsStrict).selfMask().rename('E_same500_obs'),
      candidateClean.selfMask().rename('F_despeckled'),
      core150.unmask(0).selfMask().rename('G_core150'),
      base.and(sup1500).and(strong).selfMask().rename('S_B'),
      base.and(sup1000).and(strong).selfMask().rename('S_C'),
      base.and(sup500).and(strong).selfMask().rename('S_D'),
      altCand.selfMask().rename('V_alt_window'),
      altCand.and(altStrong).selfMask().rename('V_alt_strong')
    ]);

    var dF = ee.Dictionary(funnelStack.reduceRegion({
      reducer: ee.Reducer.count(),
      geometry: countGeom,
      scale: LANDSAT_SCALE_M,
      crs: ANALYSIS_CRS,
      maxPixels: 1e9,
      tileScale: 4
    }));

    // ---- 500 m 尺度：3 个计数合并成一次缩减 ----
    // hit_base 用显式 rename，避免像上一版那样取错键（.get('A_base_015') 恒得默认值 0，
    // 于是 omission 假报 1.0）。
    // 两个容差同时给：250 m 与 500 m。
    // MCD64A1 是 500 m 像元，其角点离中心 354 m —— 只烧到像元一角时，候选像元
    // 可能在 300+ m 外，250 m 容差会把这种情况误判成"漏检"。
    var refStack = ee.Image.cat([
      mcdSeed.selfMask().rename('ref_this_month'),
      annualMCDSeed.selfMask().rename('ref_annual'),
      base.and(obsStrict)
        .focalMax(MCD_OMISSION_RADIUS_M, 'circle', 'meters', 1)
        .and(mcdSeed).selfMask().rename('hit_base_250'),
      base.and(obsStrict)
        .focalMax(500, 'circle', 'meters', 1)
        .and(mcdSeed).selfMask().rename('hit_base_500'),
      altCand.focalMax(MCD_OMISSION_RADIUS_M, 'circle', 'meters', 1)
        .and(mcdSeed).selfMask().rename('hit_alt_250'),
      altCand.focalMax(500, 'circle', 'meters', 1)
        .and(mcdSeed).selfMask().rename('hit_alt_500')
    ]);

    var dR = ee.Dictionary(refStack.reduceRegion({
      reducer: ee.Reducer.count(),
      geometry: countGeom,
      scale: 500,
      maxPixels: 1e9,
      tileScale: 4
    }));

    var mcdThisMonth = ee.Number(dR.get('ref_this_month', 0));
    var mcdAnnual = ee.Number(dR.get('ref_annual', 0));
    var hitBase250 = ee.Number(dR.get('hit_base_250', 0));
    var hitBase500 = ee.Number(dR.get('hit_base_500', 0));
    var hitAlt250 = ee.Number(dR.get('hit_alt_250', 0));
    var hitAlt500 = ee.Number(dR.get('hit_alt_500', 0));
    var V = ee.Number(dF.get('V_alt_window', 0));

    // 各档位的强燃烧印证率：收紧支撑半径后这个比例应当**上升**（砍掉的是弱信号）。
    // 如果收紧后反而明显下降，说明砍掉的是真实火烧，半径不能再收。
    var B = ee.Number(dF.get('B_same1500', 0));
    var C = ee.Number(dF.get('C_same1000', 0));
    var D = ee.Number(dF.get('D_same500', 0));

    // ---- 一次请求、一个要素：属性即数值 ----
    var qcRow = ee.Feature(null, {
      year: YEAR,
      fire_month: month,
      A_base_015: ee.Number(dF.get('A_base', 0)),
      A2_thr020: ee.Number(dF.get('A2_thr020', 0)),
      A3_thr030: ee.Number(dF.get('A3_thr030', 0)),
      B_same1500: ee.Number(dF.get('B_same1500', 0)),
      C_same1000: ee.Number(dF.get('C_same1000', 0)),
      D_same500: ee.Number(dF.get('D_same500', 0)),
      E_same500_obs: ee.Number(dF.get('E_same500_obs', 0)),
      F_despeckled: ee.Number(dF.get('F_despeckled', 0)),
      G_core150: ee.Number(dF.get('G_core150', 0)),
      core150_share_of_base: ee.Number(dF.get('G_core150', 0))
        .divide(ee.Number(dF.get('A_base', 0)).max(1)),
      S_B_strong_in_B: ee.Number(dF.get('S_B', 0)),
      S_C_strong_in_C: ee.Number(dF.get('S_C', 0)),
      S_D_strong_in_D: ee.Number(dF.get('S_D', 0)),
      strong_share_B: ee.Number(dF.get('S_B', 0)).divide(B.max(1)),
      strong_share_C: ee.Number(dF.get('S_C', 0)).divide(C.max(1)),
      strong_share_D: ee.Number(dF.get('S_D', 0)).divide(D.max(1)),
      mcd_this_month: mcdThisMonth,
      mcd_annual: mcdAnnual,
      mcd_hit_250m: hitBase250,
      mcd_hit_500m: hitBase500,
      omission_250m: ee.Number(1).subtract(hitBase250.divide(mcdThisMonth.max(1))),
      omission_500m: ee.Number(1).subtract(hitBase500.divide(mcdThisMonth.max(1))),

      // ---- 变体窗口（gap=QC_ALT_POST_GAP_DAYS / window=QC_ALT_POST_WINDOW_DAYS）----
      V_alt_window_pixels: V,
      V_alt_strong_pixels: ee.Number(dF.get('V_alt_strong', 0)),
      V_alt_strong_share: ee.Number(dF.get('V_alt_strong', 0)).divide(V.max(1)),
      mcd_hit_alt_250m: hitAlt250,
      mcd_hit_alt_500m: hitAlt500,
      omission_alt_250m: ee.Number(1).subtract(hitAlt250.divide(mcdThisMonth.max(1))),
      omission_alt_500m: ee.Number(1).subtract(hitAlt500.divide(mcdThisMonth.max(1))),
      alt_post_start: altWin.postStart.format('YYYY-MM-dd'),
      alt_post_end: altWin.postEnd.format('YYYY-MM-dd'),
      alt_post_scenes: altPost.sceneSize
    });

    print('月 ' + month + ' 候选漏斗与 Q1（属性即数值）：', qcRow);
  }

  if (MODE === 'preview') {
    print('--- 月 ' + month + ' 火像元表前 ' + PREVIEW_N + ' 行 ---');
    print(tableForExport.limit(PREVIEW_N));
    print('月 ' + month + ' 采样波段名（= 表列来源）：', fireStack.bandNames());
    print('月 ' + month + ' 火像元表条数：', fireTable.size());
  }

  // ---- 7.9 导出 ----
  if (MODE === 'export' && EXPORT_FIRE_PIXELS) {
    var mm = month < 10 ? '0' + month : '' + month;
    Export.table.toDrive({
      collection: tableForExport,
      description: PREFIX + '_pixels_' + YEAR + mm,
      folder: EXPORT_FOLDER,
      fileNamePrefix: PREFIX + '_pixels_' + YEAR + mm,
      fileFormat: 'CSV',
      selectors: ['pixel_key', 'lon', 'lat', 'x_m', 'y_m', 'block_id',
        'fire_year', 'fire_month', 'pixel_class',
        'dnbr', 'baseline_obs', 'post_obs', 'in_core150']
    });
    print('已建立导出任务：' + PREFIX + '_pixels_' + YEAR + mm);
  }
}

var monthlyAudit = ee.FeatureCollection(monthlyPixelCounts);

// MCD 表：预览或导出
if (MODE === 'preview') {
  print('--- MCD 过火像元表前 ' + PREVIEW_N + ' 行 ---');
  print(mcdTable.limit(PREVIEW_N));
  // Code Editor 的表格视图有时显示 "0 columns"，那只是展示问题、不代表属性丢了。
  // propertyNames() 是直接问要素本身，用它确认真实列结构。
  print('MCD 表真实属性名：', mcdTable.first().propertyNames());
  print('MCD 表第一行明细：', mcdTable.first());
} else if (EXPORT_MCD_PIXELS) {
  Export.table.toDrive({
    collection: mcdTable,
    description: PREFIX + '_mcd_pixels_' + YEAR,
    folder: EXPORT_FOLDER,
    fileNamePrefix: PREFIX + '_mcd_pixels_' + YEAR,
    fileFormat: 'CSV',
    selectors: ['pixel_key', 'lon', 'lat', 'burn_year', 'burn_month',
      'burn_date', 'burn_doy', 'uncertainty', 'shortened']
  });
  print('已建立导出任务：' + PREFIX + '_mcd_pixels_' + YEAR);
}


// -------------------------------------------------------------------------------------
// 8. 控制台审计与地图 QC
// -------------------------------------------------------------------------------------

print('============================================================');
print('P2 v6 像元级导出 - CONFIG');
print('============================================================');
print('YEAR / REGION_MODE / MODE', YEAR, REGION_MODE, MODE);
print('研究区面积(km2)', studyArea.area(1).divide(1e6).format('%.1f'));
print('分析投影', ANALYSIS_CRS_NAME);
print('dNBR 阈值', DNBR_THRESHOLD);
print('MCD 搜索域缓冲(m)', MCD_CONTEXT_BUFFER_M);
print('POST 间隔/窗口(天)', POST_GAP_DAYS, POST_WINDOW_DAYS);
print('内缩距离(m)', ERODE_DISTANCE_M);
print('对照环', EXPORT_CONTROL_RING, RING_INNER_M, RING_OUTER_M, RING_FACTOR);

print('============================================================');
print('月度像元计数审计（这张表是判断导出体积的依据，务必先看）');
print('============================================================');
if (PRINT_PIXEL_COUNTS) {
  print(monthlyAudit);
  // 扁平列表输出：不用在 Console 里展开集合就能看到数值
  print('审计 | 月 =', monthlyAudit.aggregate_array('fire_month'),
    '| MCD火像元 =', monthlyAudit.aggregate_array('mcd_seed_count'),
    '| 候选像元 =', monthlyAudit.aggregate_array('candidate_pixel_count'),
    '| 去噪后 =', monthlyAudit.aggregate_array('speckle_filtered_count'),
    '| 去噪剔除 =', monthlyAudit.aggregate_array('speckle_dropped_pixels'));
} else {
  print('PRINT_PIXEL_COUNTS = false，已跳过');
}

Map.centerObject(studyArea, REGION_MODE === 'china' ? 4 : 9);
Map.addLayer(studyArea, {}, '研究区', false);
Map.addLayer(annualMCDSeed.selfMask().clip(studyArea), { palette: ['0000ff'] },
  'MCD 年度过火像元 (500m)', true);


// -------------------------------------------------------------------------------------
// 9. 数据契约（给本地 Python / 给组会看）
// -------------------------------------------------------------------------------------
//
// A. 两张表
//    fire_pixels_<YEAR><MM>.csv  每个 30 m 候选过火像元一行
//        pixel_key 硬主键 P<year>_M<mm>_<lon*1e6>_<lat*1e6>
//        lon/lat   像元中心（EPSG:4326）
//        fire_year / fire_month  该候选所属的锚定月
//        pixel_class 'fire'（打开对照环时另有 'control'）
//        dnbr      物候匹配的边界证据（baseline - post），**不是**最终火烧强度
//        baseline_obs / post_obs   两个窗口的有效观测次数（质量审计）
//        in_core150 经过 150 m 内缩后仍在核心区的标记（0/1）
//    mcd_pixels_<YEAR>.csv       每个 500 m MCD64A1 过火像元一行（全年并集）
//        burn_doy / burn_month / burn_date / uncertainty / shortened
//
// B. 本地要做的（GEE 不做）
//    1) 用 fire_pixels 的 8 邻域 BFS 聚成斑块 -> patch_id
//    2) 对每个斑块（含 300 m 缓冲）取 mcd_pixels 里落入的像元：
//         p10/p50/p90 燃烧日
//       锚定月规则：p50 换算出的月份必须等于该斑块候选的 fire_month，
//                   且该斑块内当月的 MCD 火像元数 > 0
//       DOY 跨度规则：p90 - p10 <= 45 天（时间上混了多场火的组分区剔除）
//    3) 面积门槛：>= 1 ha 进注册表；>= 9 ha 且内缩后有核心区 -> 可做边缘距离分析
//    4) cKDTree：由斑块边界算有符号距离（场内为正、场外为负），对接 Cox / GAM
//
// C. 为什么不在 GEE 里做斑块
//    reduceToVectors + 逐斑块 reduceRegion 在实测密度下（895 km² 出 989 个斑块）
//    单月就要近 9000 次服务端缩减；全中国单年 1e4-1e5 个斑块，必然跑不完。
//    本地 BFS + cKDTree 是 O(n) 的确定性算法，反而更快、更可复现、更容易加断言。
//
// D. 已知取舍
//    * 候选是"边界证据"阈值（0.15）下的宽松集合，含非火干扰（采伐、洪水、物候差）。
//      锚定月 + DOY 跨度 + 面积三道规则在本地筛，因此导出体积会比最终样本大。
//      GEE 侧可通过收紧 MCD_CONTEXT_BUFFER_M 来减小体积（正式敏感性建议 500/1000/1500 m）。
//    * 对照环已按 300-1500 m 开启，并固定随机种子 0；换档重跑即可做敏感性。
//    * GEE 侧只做 3x3 去孤立噪点，**不做** 1 ha 的 MMU；MMU 与碎斑块剔除
//      全部在本地 BFS 里执行（它有精确的连通域大小，且能把剔除数量写进审计表）。
//
// E. 参数选择的质量判据 Q1-Q3（**必须在查看边缘效应之前定下来**并写进论文方法）
//    红线：不许用"哪一档让边缘效应最显著"来选 300-1000 / 300-1500 / 300-2000 m，
//          也不许用它来选 DNBR_THRESHOLD 或 MCD_CONTEXT_BUFFER_M。
//    Q1 边界一致性：抽一批候选斑块，与独立参考（MCD64A1 过火像元，或高阈值
//       dNBR >= 0.30 的"确定烧过"区域）比对，报 commission / omission 误差。
//       **选误差最小的那一档。**
//    Q2 边界稳定性：同一批斑块在不同参数档下的面积、周长变化率；
//       变化率最小说明边界最稳，选它。
//    Q3 事件独立性：用锚定月 + DOY 跨度筛完后，把 1500 m 缓冲相互重叠的斑块并成
//       同一"火事件"，报独立事件数。独立事件数不足则该档/该区域不适合做边缘效应分析。
//    三项都是"越低越好"的质量指标，与边缘效应显著性无关 —— 这是为了避免
//    "按结果挑参数"的选择性报告。
//
// F. dist_to_edge 的正确算法（本地 Python）
//    * 用本表导出的 x_m / y_m（等积投影、单位米）建 KD 树。
//      **不要**用 lon/lat 当平面坐标算距离：47.9°N 处 1° 经度 = 74.6 km、
//      1° 纬度 = 111.3 km，直接用经纬度约有 33% 误差。
//    * 斑块由 fire_pixels 的 8 邻域 BFS 得到；边界像元 = 其 8 邻域内存在
//      非本斑块像元的像元。
//    * 有符号距离：火场内像元取"到最近边界像元中心"的距离（正）；
//      对照像元取"到最近斑块边界像元中心"的距离（负）。
//    * 入口断言：用 x_m / y_m 复算一次像元间距，应等于 30.0 ± 0.1 m；
//      并断言 len(df) > 0（组会红线）。间距不等于 30 说明投影或缩放错位，
//      此时所有距离都不可信，必须停下来查。
//
// G. 空间独立性与随机效应
//    block_id 是 50 km 米制网格编号，可直接用于空间阻断交叉验证（P2 协议）与
//    随机效应分组，避免把邻近视作独立样本。
