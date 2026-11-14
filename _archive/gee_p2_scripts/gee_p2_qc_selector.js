// =====================================================================================
// P2 / 轨一 —— 参数选择器 v3（QC 专用，不是生产导出）   gee_p2_qc_selector.js
// =====================================================================================
// 【v3 修的是"统计范围算空"导致的假 0】
//   症状：8 行全是 0（volume=0、mcd_this_month=0、omission=1），但定位器在同一个块
//         里数到 78 个森林火像元 —— 数据在，是统计几何空了。
//   根因：var countGeom = searchZone.selfMask().geometry(100, ANALYSIS_CRS);
//         Image.geometry() 是从掩膜算"影像足迹"的；这条链里混进了 MCD12Q1 森林掩膜后，
//         影像默认投影会退化，足迹在 1° 网格上采样，在 0.7° 的块里塌成空几何。
//   修法：countGeom 直接用 REGION（块本来只有 0.7°，500 m 下约 1.5 万格，很便宜）。
//         内容不变，因为候选已经被 searchZone 当掩膜限制住了。
//   另修：所有 500 m 计数统一指定 crs = ANALYSIS_CRS（等积米制网格）。
//         否则带森林掩膜的链和原始 MCD 会落在不同网格上，出现
//         "森林火像元 5 > 全部火像元 4" 这种不可能的比值。
//   另加：每月打印 omission 的分母自检（这类"关键量悄悄变 0"的 bug 以后一眼可见）。
//
// 【当前设置】YEAR = 2008，BLOCK_MODE = 'fixed' -> 块 (130.5, 47.5) 黑龙江东部
//   依据：跨年目录（2001-2019 x 24 块）里 2008 该块森林连续过火峰值 0.602（唯一 >0.6）、
//         森林火像元 316（约 79 km²）、森林占比 32%；2011 同块 0.540 / 154 作外部验证年。
//
// 【它解决两个问题】
//   ① 测试块怎么选：按"森林里最大的连续过火体"选，而不是按"火像元总数"
//   ② post 窗口怎么定：用 Q1 指标（对照 MCD64A1）扫描窗口长度
//
// 【用法】整份贴进 Code Editor → Run → Tasks 标签页 → RUN → 下载 P2_qc_selector_<YEAR>.csv
//
// 【红线】选窗口与阈值只能看 Q1 质量指标，不许看"哪一档让边缘效应最显著"。
// =====================================================================================


// -------------------------------------------------------------------------------------
// 1. 参数
// -------------------------------------------------------------------------------------

// 火年：由跨年目录（gee_p2_block_catalog.js，2001-2019 x 24 块）选定。
//   2008 该块森林连续过火峰值 0.602（全表唯一 >0.6）、森林火像元 316（约 79 km²）、
//   森林占比 32%；2011 同块 0.540 / 154，留作外部验证年。
//   2003 该块只有 0.257 / 88 / 20% —— 2003 不是林火年，已弃用。
var YEAR = 2008;

var EXPORT_FOLDER = 'GEE_exports_P2_v6';
var EXPORT_NAME = 'P2_qc_selector_' + YEAR;

// 候选块中心（0.7° x 0.7° 块）：覆盖中国主要林区与火险区
var CANDIDATE_CENTERS = [
  [122.5, 52.5],  // 大兴安岭北部（针叶林）
  [121.0, 50.0],  // 大兴安岭中部
  [119.5, 49.5],  // 呼伦贝尔（草原为主，作对照）
  [130.5, 47.5],  // 黑龙江东部（农林交错）
  [127.5, 42.5],  // 长白山（针阔混交林）
  [116.0, 44.0],  // 锡林郭勒（草原）
  [115.5, 41.0],  // 河北北部（落叶阔叶）
  [112.0, 37.5],  // 山西
  [107.5, 33.5],  // 陕西南部
  [103.5, 35.0],  // 甘肃南部
  [101.5, 30.5],  // 川西（高山针叶）
  [101.0, 27.5],  // 川滇交界
  [102.0, 24.5],  // 云南中部
  [101.0, 22.5],  // 云南南部（热带林）
  [106.0, 26.5],  // 贵州
  [108.0, 23.5],  // 广西
  [113.5, 24.0],  // 广东北部
  [117.5, 26.0],  // 福建
  [115.0, 27.5],  // 江西
  [111.0, 31.0],  // 湖北
  [86.0, 45.0],   // 新疆北部（泰加林）
  [80.0, 42.0],   // 新疆西部
  [95.0, 30.0],   // 西藏东南（高山林）
  [109.5, 19.2]   // 海南
];

var BLOCK_HALF_DEG = 0.35;           // 块半径（度）-> 0.7° x 0.7°（约 4000 km²）

// 选块方式：
//   'fixed' = 强制用 FIXED_CENTER。**推荐** —— 块已由跨年目录选定，
//             否则每次运行都会因为森林峰值差距极小（0.22 量级、相差 4%）而翻块。
//   'auto'  = 重扫 24 个候选块，取森林峰值最高者（只用于探索）。
var BLOCK_MODE = 'fixed';
var FIXED_CENTER = [130.5, 47.5];    // 2008 年全时段最强连片森林过火所在块
var CONTIGUITY_RADIUS_M = 3000;      // "连续过火体"判定尺度（3 km 邻域内的过火占比峰值）
var MCD_CONTEXT_BUFFER_M = 1500;     // 与生产脚本一致：MCD 只定义搜索域
var LANDSAT_SCALE_M = 30;
var MIN_OBS = 2;
var MCD_OMISSION_RADIUS_M = 250;     // "MCD 像元被检出"的容差（与生产脚本一致）

// 森林掩膜：MCD12Q1 的 LC_Type1（IGBP）1-5 类
//   1 常绿针叶 2 常绿阔叶 3 落叶针叶 4 落叶阔叶 5 混交林
var FOREST_ONLY = true;
var FOREST_LC_MAX_TYPE = 5;

// 窗口变体 [gapDays, windowDays]
var WINDOW_VARIANTS = [[30, 120], [10, 30], [10, 45], [10, 60]];

// 两个阈值（数组必须正好两个元素）：[0] 边界证据 [1] 强燃烧参照
var THRESHOLDS = [0.15, 0.30];

var MAX_MONTHS = 3;                  // 最多扫几个火月
var MIN_MCD_CELLS_FOR_SWEEP = 20;    // 火月至少要这么多 MCD 火像元才值得扫


// -------------------------------------------------------------------------------------
// 2. 分析投影
// -------------------------------------------------------------------------------------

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

// GEE 解析不了 'EPSG:6933' 字符串，必须用 WKT 构造投影对象
var ANALYSIS_CRS = ee.Projection(EASE_GRID2_WKT);
var MCD_GRID_SCALE_M = 500;


// -------------------------------------------------------------------------------------
// 3. 森林掩膜与输入工具
// -------------------------------------------------------------------------------------

// 火年当年的 IGBP 土地覆盖（MCD12Q1 是年产品）
var forestMask = ee.Image(
  ee.ImageCollection('MODIS/061/MCD12Q1')
    .filterDate(ee.Date.fromYMD(YEAR, 1, 1), ee.Date.fromYMD(YEAR + 1, 1, 1))
    .first()
).select('LC_Type1').lte(FOREST_LC_MAX_TYPE);

var mcd64 = ee.ImageCollection('MODIS/061/MCD64A1');

var SR_SCALE = 0.0000275;
var SR_OFFSET = -0.2;

function makeDate(year, month, day) {
  var mm = month < 10 ? '0' + month : '' + month;
  var dd = day < 10 ? '0' + day : '' + day;
  return ee.Date(year + '-' + mm + '-' + dd);
}

function getWindows(year, month, gapDays, windowDays) {
  var fireMonthStart = makeDate(year, month, 1);
  var fireMonthEnd = fireMonthStart.advance(1, 'month');
  var postStart = fireMonthEnd.advance(gapDays, 'day');
  var postEnd = postStart.advance(windowDays, 'day');
  return {
    postStart: postStart,
    postEnd: postEnd,
    baselineStart: postStart.advance(-1, 'year'),
    baselineEnd: postEnd.advance(-1, 'year')
  };
}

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
    sceneSize: merged.size()
  };
}

function bitIsOne(qa, bit) {
  return qa.bitwiseAnd(1 << bit).neq(0);
}

// 月度 MCD64A1（bit0 陆地、bit1 有效），可选森林限定。
// 输出显式钉在等积米制 500 m 网格上，避免与 MCD12Q1 混合后默认投影退化。
function getMCDMonthInfo(year, month, restrictToForest) {
  var start = makeDate(year, month, 1);
  var monthly = mcd64.filterDate(start, start.advance(1, 'month'));
  var image = ee.Image(monthly.first());
  var burnDate = image.select('BurnDate');
  var qa = image.select('QA');
  var valid = bitIsOne(qa, 0).and(bitIsOne(qa, 1)).and(burnDate.gt(0));
  var seed = valid.rename('mcd_seed').toByte();
  if (restrictToForest) {
    seed = seed.and(forestMask).rename('mcd_seed').unmask(0).toByte();
  }
  return {
    seed: seed.reproject({ crs: ANALYSIS_CRS, scale: MCD_GRID_SCALE_M })
  };
}

// 所有 500 m 计数统一用等积米制网格，保证分子分母同网格
function countCells(img, bandName, region) {
  return ee.Number(
    img.selfMask().reduceRegion({
      reducer: ee.Reducer.count(),
      geometry: region,
      scale: MCD_GRID_SCALE_M,
      crs: ANALYSIS_CRS,
      maxPixels: 1e9,
      tileScale: 4
    }).get(bandName, 0)
  );
}


// -------------------------------------------------------------------------------------
// 4. 定位器：找"森林里连续过火体"最大的块
// -------------------------------------------------------------------------------------

var yearSeedRaw = ee.ImageCollection('MODIS/061/MCD64A1')
  .filterDate(ee.Date.fromYMD(YEAR, 1, 1), ee.Date.fromYMD(YEAR + 1, 1, 1))
  .map(function (img) {
    var qa = img.select('QA');
    return img.select('BurnDate').gt(0)
      .and(qa.bitwiseAnd(1).neq(0))
      .and(qa.bitwiseAnd(2).neq(0))
      .rename('mcd_seed').toByte();
  })
  .max()
  .reproject({ crs: ANALYSIS_CRS, scale: MCD_GRID_SCALE_M });

var yearSeed = FOREST_ONLY
  ? yearSeedRaw.and(forestMask).rename('mcd_seed').unmask(0).toByte()
      .reproject({ crs: ANALYSIS_CRS, scale: MCD_GRID_SCALE_M })
  : yearSeedRaw;

var contiguity = yearSeed.focalMean(CONTIGUITY_RADIUS_M, 'circle', 'meters', 1);

// 一次求值里并发聚合过多会报 "Too many concurrent aggregations"，所以分批
var LOCATOR_BATCH_SIZE = 4;

var peaks = [];
var cells = [];
var allCells = [];
for (var b0 = 0; b0 < CANDIDATE_CENTERS.length; b0 += LOCATOR_BATCH_SIZE) {
  var pkBatch = [];
  var clBatch = [];
  var alBatch = [];
  var bEnd = Math.min(b0 + LOCATOR_BATCH_SIZE, CANDIDATE_CENTERS.length);

  for (var bi = b0; bi < bEnd; bi++) {
    var bc = CANDIDATE_CENTERS[bi];
    var box = ee.Geometry.Rectangle([
      bc[0] - BLOCK_HALF_DEG, bc[1] - BLOCK_HALF_DEG,
      bc[0] + BLOCK_HALF_DEG, bc[1] + BLOCK_HALF_DEG
    ]);
    pkBatch.push(ee.Number(
      contiguity.reduceRegion({
        reducer: ee.Reducer.max(),
        geometry: box,
        scale: MCD_GRID_SCALE_M,
        crs: ANALYSIS_CRS,
        maxPixels: 1e9,
        tileScale: 4
      }).get('mcd_seed', 0)
    ));
    clBatch.push(countCells(yearSeed, 'mcd_seed', box));
    alBatch.push(countCells(yearSeedRaw, 'mcd_seed', box));
  }

  peaks = peaks.concat(ee.List(pkBatch).getInfo());
  cells = cells.concat(ee.List(clBatch).getInfo());
  allCells = allCells.concat(ee.List(alBatch).getInfo());
  print('定位器进度：' + peaks.length + ' / ' + CANDIDATE_CENTERS.length + ' 个块');
}

// 先记下自动选择的结果，再按 BLOCK_MODE 决定是否覆盖
var autoBest = 0;
for (var i = 1; i < peaks.length; i++) {
  if (peaks[i] > peaks[autoBest]) autoBest = i;
}
var best = autoBest;

if (BLOCK_MODE === 'fixed') {
  var fixedIdx = -1;
  for (var fi = 0; fi < CANDIDATE_CENTERS.length; fi++) {
    if (CANDIDATE_CENTERS[fi][0] === FIXED_CENTER[0] &&
        CANDIDATE_CENTERS[fi][1] === FIXED_CENTER[1]) {
      fixedIdx = fi;
      break;
    }
  }
  if (fixedIdx < 0) {
    throw new Error('FIXED_CENTER 不在 CANDIDATE_CENTERS 列表里，请先把它加进去');
  }
  best = fixedIdx;
  print('BLOCK_MODE = fixed：强制使用 (' + FIXED_CENTER[0] + ', ' + FIXED_CENTER[1] +
    ')，森林峰值 =', peaks[best], '；自动选择原本是 (' +
    CANDIDATE_CENTERS[autoBest][0] + ', ' + CANDIDATE_CENTERS[autoBest][1] +
    ')，峰值 =', peaks[autoBest]);
} else {
  print('BLOCK_MODE = auto：取森林峰值最高的块');
}

var bestCenter = CANDIDATE_CENTERS[best];

var REGION = ee.Geometry.Rectangle([
  bestCenter[0] - BLOCK_HALF_DEG, bestCenter[1] - BLOCK_HALF_DEG,
  bestCenter[0] + BLOCK_HALF_DEG, bestCenter[1] + BLOCK_HALF_DEG
]);

print('============================================================');
print('定位器结果（FOREST_ONLY =', FOREST_ONLY, '，IGBP 1-' + FOREST_LC_MAX_TYPE + '）');
for (var j = 0; j < CANDIDATE_CENTERS.length; j++) {
  print('  中心 (' + CANDIDATE_CENTERS[j][0] + ', ' + CANDIDATE_CENTERS[j][1] + ')',
    ' 森林峰值 =', peaks[j], ' 森林火像元 =', cells[j], ' 全部火像元 =', allCells[j]);
}
print('选中块：中心 (' + bestCenter[0] + ', ' + bestCenter[1] + ')',
  ' 森林峰值 =', peaks[best], ' 森林火像元 =', cells[best], ' 全部火像元 =', allCells[best]);
print('选中块范围 =', REGION);


// -------------------------------------------------------------------------------------
// 5. 该块的月度统计 -> 选火最多且规模够的火月
// -------------------------------------------------------------------------------------

var monthInfo = [];
for (var m1 = 1; m1 <= 12; m1++) {
  monthInfo.push(getMCDMonthInfo(YEAR, m1, FOREST_ONLY));
}

// 12 个月的统计也分批求值（同样的并发聚合限制）
var monthVals = [];
for (var g0 = 0; g0 < 12; g0 += 6) {
  var mcBatch = [];
  var mEnd = Math.min(g0 + 6, 12);
  for (var m2 = g0 + 1; m2 <= mEnd; m2++) {
    mcBatch.push(countCells(monthInfo[m2 - 1].seed, 'mcd_seed', REGION));
  }
  monthVals = monthVals.concat(ee.List(mcBatch).getInfo());
}
print(YEAR + ' 年选中块逐月森林 MCD 火像元数 =', monthVals);

var order = [];
for (var m3 = 1; m3 <= 12; m3++) {
  if (monthVals[m3 - 1] >= MIN_MCD_CELLS_FOR_SWEEP) {
    order.push({ m: m3, n: monthVals[m3 - 1] });
  }
}
order.sort(function (a, b) { return b.n - a.n; });
var useMonths = [];
for (var q = 0; q < order.length && q < MAX_MONTHS; q++) {
  useMonths.push(order[q].m);
}
print('将扫描的火月（>= ' + MIN_MCD_CELLS_FOR_SWEEP + ' 个森林火像元，最多 ' +
  MAX_MONTHS + ' 个）=', useMonths);

if (useMonths.length === 0) {
  throw new Error('选中块在 ' + YEAR + ' 年没有达到 ' + MIN_MCD_CELLS_FOR_SWEEP +
    ' 个森林火像元的火月，请换 YEAR / 换块 / 放宽 FOREST_LC_MAX_TYPE');
}


// -------------------------------------------------------------------------------------
// 6. 窗口扫描
// -------------------------------------------------------------------------------------

var rows = [];

for (var mi = 0; mi < useMonths.length; mi++) {
  var month = useMonths[mi];
  var mcdSeed = monthInfo[month - 1].seed;

  // 搜索域：本月 ± 1 月的（森林）MCD 支撑膨胀 1500 m
  var eventSupportSeed = mcdSeed.unmask(0);
  if (month > 1) {
    eventSupportSeed = eventSupportSeed.or(monthInfo[month - 2].seed.unmask(0));
  }
  if (month < 12) {
    eventSupportSeed = eventSupportSeed.or(monthInfo[month].seed.unmask(0));
  }
  var searchZone = eventSupportSeed
    .rename('mcd_event_support_seed')
    .clip(REGION.buffer(MCD_CONTEXT_BUFFER_M))
    .focalMax(MCD_CONTEXT_BUFFER_M, 'circle', 'meters', 1)
    .gt(0)
    .clip(REGION);

  // 统计范围直接用 REGION：
  //   不要用 searchZone.selfMask().geometry(...) —— 影像足迹在混合投影后会塌成空几何，
  //   导致所有计数返回 0（v2 就是这么出现 8 行全 0 的）。
  //   块只有 0.7°，500 m 下约 1.5 万格；内容不变，因为候选已被 searchZone 掩膜限制。
  var countGeom = REGION;

  var mcdThisMonth = countCells(mcdSeed, 'mcd_seed', countGeom);
  var mcdAnnual = countCells(yearSeed, 'mcd_seed', countGeom);
  // 关键量自检：这个分母必须 > 0，且应等于上方"逐月森林 MCD 火像元数"里对应月份的值
  print('月 ' + month + ' 自检：omission 分母 mcd_this_month =', mcdThisMonth,
    '（应等于逐月表里 月 ' + month + ' 的值 =', monthVals[month - 1], '）');

  for (var vi = 0; vi < WINDOW_VARIANTS.length; vi++) {
    var gap = WINDOW_VARIANTS[vi][0];
    var win = WINDOW_VARIANTS[vi][1];
    var w = getWindows(YEAR, month, gap, win);

    var baseline = getNBRComposite(w.baselineStart, w.baselineEnd, REGION);
    var post = getNBRComposite(w.postStart, w.postEnd, REGION);
    var dnbr = baseline.nbr.subtract(post.nbr).rename('dnbr');
    var enoughObs = baseline.obs.gte(MIN_OBS).and(post.obs.gte(MIN_OBS));

    var candBase = dnbr.gte(THRESHOLDS[0]).and(enoughObs).and(searchZone);
    var candBoundary = FOREST_ONLY
      ? candBase.and(forestMask).unmask(0)
      : candBase.unmask(0);
    var candStrong = FOREST_ONLY
      ? dnbr.gte(THRESHOLDS[1]).and(enoughObs).and(searchZone).and(forestMask).unmask(0)
      : dnbr.gte(THRESHOLDS[1]).and(enoughObs).and(searchZone).unmask(0);

    var stack = ee.Image.cat([
      candBoundary.selfMask().rename('c_boundary'),
      candStrong.selfMask().rename('c_strong'),
      candBoundary.focalMax(MCD_OMISSION_RADIUS_M, 'circle', 'meters', 1)
        .and(mcdSeed).selfMask().rename('hit')
    ]);

    // 30 m 尺度：两个体积
    var d30 = ee.Dictionary(stack.select(['c_boundary', 'c_strong']).reduceRegion({
      reducer: ee.Reducer.count(),
      geometry: countGeom,
      scale: LANDSAT_SCALE_M,
      crs: ANALYSIS_CRS,
      maxPixels: 1e9,
      tileScale: 4
    }));
    // 500 m 尺度：检出数，必须与 mcd_this_month 同网格
    var dHit = ee.Dictionary(stack.select(['hit']).reduceRegion({
      reducer: ee.Reducer.count(),
      geometry: countGeom,
      scale: MCD_GRID_SCALE_M,
      crs: ANALYSIS_CRS,
      maxPixels: 1e9,
      tileScale: 4
    }));

    var vBoundary = ee.Number(d30.get('c_boundary', 0));
    var vStrong = ee.Number(d30.get('c_strong', 0));
    var hit = ee.Number(dHit.get('hit', 0));

    rows.push(ee.Feature(null, {
      year: YEAR,
      forest_only: FOREST_ONLY ? 1 : 0,
      block_lon: bestCenter[0],
      block_lat: bestCenter[1],
      forest_contiguity_peak: peaks[best],
      fire_month: month,
      gap_days: gap,
      window_days: win,
      post_start: w.postStart.format('YYYY-MM-dd'),
      post_end: w.postEnd.format('YYYY-MM-dd'),
      post_scenes: post.sceneSize,
      baseline_scenes: baseline.sceneSize,
      volume_boundary: vBoundary,
      volume_strong: vStrong,
      strong_share: vStrong.divide(vBoundary.max(1)),
      mcd_this_month: mcdThisMonth,
      mcd_annual: mcdAnnual,
      mcd_hit: hit,
      omission: ee.Number(1).subtract(hit.divide(mcdThisMonth.max(1)))
    }));
  }
}

var rowsFC = ee.FeatureCollection(rows);
print('共 ' + rows.length + ' 行（' + useMonths.length + ' 个火月 × ' +
  WINDOW_VARIANTS.length + ' 个窗口变体）');

Export.table.toDrive({
  collection: rowsFC,
  description: EXPORT_NAME,
  folder: EXPORT_FOLDER,
  fileNamePrefix: EXPORT_NAME,
  fileFormat: 'CSV',
  selectors: ['year', 'forest_only', 'block_lon', 'block_lat', 'forest_contiguity_peak',
    'fire_month', 'gap_days', 'window_days', 'post_start', 'post_end',
    'post_scenes', 'baseline_scenes', 'volume_boundary', 'volume_strong', 'strong_share',
    'mcd_this_month', 'mcd_annual', 'mcd_hit', 'omission']
});

print('已建立导出任务：' + EXPORT_NAME + ' —— 去 Tasks 标签页点 RUN');

Map.centerObject(REGION, 9);
Map.addLayer(REGION, {}, '选中测试块', false);
Map.addLayer(yearSeed.selfMask().clip(REGION), { palette: ['ff0000'] },
  '森林 MCD 年度过火像元 (500m)', true);
Map.addLayer(forestMask.updateMask(forestMask).clip(REGION), { palette: ['00ff00'] },
  'MCD12Q1 森林掩膜 (IGBP 1-' + FOREST_LC_MAX_TYPE + ')', false);


// -------------------------------------------------------------------------------------
// 7. 判读与判据
// -------------------------------------------------------------------------------------
//
// 实测记录（论文方法可引用）：
//   呼伦贝尔草原块 2003-06（277 个 MCD 火像元）：
//     30/120 → strong_share 0.119，omission 0.874
//     10/30  → 0.323 / 0.794
//     10/45  → 0.324 / 0.798
//     10/60  → 0.300 / 0.765
//   => 草原火后 3-6 周即返青，Landsat 合成抓不住；换窗口只能把 strong_share 抬到 0.3，
//      omission 仍在 0.77-0.87。这是"地类不适用"，不是参数没调好 → 抽样框限定森林火。
//
//   2003 年 24 个候选块的森林连续过火峰值：最高 0.229（云南中部），次高 0.220（黑龙江东部），
//   大兴安岭/长白山等林区为 0。=> 2003 年没有大面积森林火，不能作为最终样本年。
//
//   跨年目录（2001-2019 x 24 块，456 行）结果：
//     只有 2008 (130.5,47.5) 过 0.6 门槛（0.602 / 316 像元 / 980 全部）；
//     2011 同块 0.540 / 154；其余最高 0.336（2005 云南中部）。
//     全表森林火像元最多 316（约 79 km²），没有任何块达到 500 像元（约 125 km²）。
//   => 中国林火在此网格上多为中小规模；样本框应写作
//      "24 个候选林区块中，2001-2019 年最强连片森林过火出现在 2008 年黑龙江东部"，
//      不要写成"中国最强森林火"（手挑块可能漏掉块与块之间的火，如 2002 内蒙古大兴安岭
//      约 121.5E/51.5N 就落在两个候选块之间）。
//
// 判读：森林块上 omission 明显低于 0.77（理想 <0.4）且 strong_share 明显高于 0.3 才算成立。
//     若森林块也是 0.7 以上，则"用 Landsat dNBR 独立定边界"在本数据上不成立，
//      应改为"MCD 事件为锚 + Landsat 只做边界细化"，而不是继续调窗口。
//
// 红线：参数只按提取质量选（Q1 commission/omission、Q2 边界稳定性、Q3 独立事件数），
//       不许按"哪一档让边缘效应最显著"选。
