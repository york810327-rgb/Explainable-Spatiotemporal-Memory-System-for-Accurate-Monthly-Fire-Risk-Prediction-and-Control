// =====================================================================================
// P2 / 轨一 —— 诊断 v2：绝对 dNBR vs 局部异常 dNBR（并带背景对照）
// gee_p2_diag_local_anomaly.js
// =====================================================================================
// 【上一轮诊断结论（已证实）】
//   同一块(130.5, 47.5)、同一个 3 月、30/120 窗口，在 MCD 火烧格子上的 dNBR 分布：
//     2008-03  n=316  mean -0.072  p50 -0.069  p90 -0.025   base 0.603 -> post 0.683（NBR 反而升高）
//     2003-03  n= 88  mean  0.146  p50  0.097  p90  0.385   base 0.654 -> post 0.518
//   两点：
//     (a) 2008 年 dNBR 全分位为负 —— 不是漏检，是"年际气候偏移"（约 +0.07 NBR）盖过了火烧信号；
//     (b) 即使 2003 这个"好年份"，MCD 火烧格子的中位 dNBR 也只有 0.097，低于 0.15 阈值
//         —— 500 m 的 MCD 格被判过火，但格内真正烧掉的比例往往不大。
//
// 【本脚本检验的修法】局部异常 dNBR：
//     dnbr_anom = dNBR(500 m) − dNBR 的 REGIONAL_RADIUS_M 邻域均值
//   气候偏移在空间上平滑（整片一起变），火烧迹地是局部的（几 km）—— 减掉邻域均值即可
//   抵消偏移、保留火烧信号，不需要多年基线。
//
// 【关键对照】每个年份给两组：
//   fire    = 该月森林 MCD 火烧格子
//   control = 同块森林、但距火烧格子 > CONTROL_EXCLUDE_M 的背景格子
//   只有 fire 组的异常明显高于 control 组，说明"局部异常"真的能把火烧从气候背景里分离出来。
// =====================================================================================


var BLOCK = [130.5, 47.5];
var BLOCK_HALF_DEG = 0.35;

var CASES = [
  { year: 2008, month: 3 },
  { year: 2003, month: 3 }
];

var GAP_DAYS = 30;
var WINDOW_DAYS = 120;

var FOREST_LC_MAX_TYPE = 5;
var CELL_SCALE_M = 500;          // 统计格尺度（与 MCD 栅格对齐）
var COARSE_SCALE_M = 4000;       // 邻域均值的采样尺度（降采样以省算力）
var REGIONAL_RADIUS_M = 30000;   // "区域背景"半径：远比火烧迹地大，避免被自身污染
var CONTROL_EXCLUDE_M = 1000;    // 背景格子要离火烧格子至少这么远

// 结果改为导出任务：print 一个多行要素表会让每行的每个属性各触发一次服务端缩减，
// 一次性求值过多会直接 "Failed to contact Earth Engine servers"。导出任务没有这个限制。
var EXPORT_FOLDER = 'GEE_exports_P2_v6';
var EXPORT_NAME = 'P2_diag_anomaly';


// -------------------------------------------------------------------------------------
// 投影与工具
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

var ANALYSIS_CRS = ee.Projection(EASE_GRID2_WKT);

var REGION = ee.Geometry.Rectangle([
  BLOCK[0] - BLOCK_HALF_DEG, BLOCK[1] - BLOCK_HALF_DEG,
  BLOCK[0] + BLOCK_HALF_DEG, BLOCK[1] + BLOCK_HALF_DEG
]);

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
    sceneSize: merged.size()
  };
}

function bitIsOne(qa, bit) {
  return qa.bitwiseAnd(1 << bit).neq(0);
}

function forestMaskOf(year) {
  return ee.Image(
    ee.ImageCollection('MODIS/061/MCD12Q1')
      .filterDate(ee.Date.fromYMD(year, 1, 1), ee.Date.fromYMD(year + 1, 1, 1))
      .first()
  ).select('LC_Type1').lte(FOREST_LC_MAX_TYPE);
}

function monthSeedOf(year, month) {
  var start = makeDate(year, month, 1);
  var image = ee.Image(
    ee.ImageCollection('MODIS/061/MCD64A1')
      .filterDate(start, start.advance(1, 'month'))
      .first()
  );
  var qa = image.select('QA');
  var valid = bitIsOne(qa, 0).and(bitIsOne(qa, 1))
    .and(image.select('BurnDate').gt(0));
  return valid.rename('seed').toByte()
    .and(forestMaskOf(year)).rename('seed').unmask(0).toByte()
    .reproject({ crs: ANALYSIS_CRS, scale: CELL_SCALE_M });
}

// 一组掩膜上的分布统计（mean + p10/p50/p90）
function statsOn(stack, mask) {
  return ee.Dictionary(stack.updateMask(mask).reduceRegion({
    reducer: ee.Reducer.mean().combine({
      reducer2: ee.Reducer.percentile([10, 50, 90]),
      sharedInputs: true
    }),
    geometry: REGION,
    scale: CELL_SCALE_M,
    crs: ANALYSIS_CRS,
    maxPixels: 1e9,
    tileScale: 4
  }));
}

function countOn(mask) {
  return ee.Number(
    mask.selfMask().reduceRegion({
      reducer: ee.Reducer.count(),
      geometry: REGION,
      scale: CELL_SCALE_M,
      crs: ANALYSIS_CRS,
      maxPixels: 1e9,
      tileScale: 4
    }).get('seed', 0)
  );
}


// -------------------------------------------------------------------------------------
// 逐案例 x 逐组（fire / control）计算
// -------------------------------------------------------------------------------------

var rows = [];

for (var ci = 0; ci < CASES.length; ci++) {
  var year = CASES[ci].year;
  var month = CASES[ci].month;

  var seed = monthSeedOf(year, month);
  var forest = forestMaskOf(year);
  var w = getWindows(year, month, GAP_DAYS, WINDOW_DAYS);
  var baseline = getNBRComposite(w.baselineStart, w.baselineEnd, REGION);
  var post = getNBRComposite(w.postStart, w.postEnd, REGION);

  var dnbr = baseline.nbr.subtract(post.nbr).rename('dnbr');

  // 区域背景：降到 2 km 采样后做 REGIONAL_RADIUS_M 邻域均值（比在 30 m 上做便宜两个数量级）
  var dnbrCoarse = dnbr.reproject({ crs: ANALYSIS_CRS, scale: COARSE_SCALE_M });
  var regional = dnbrCoarse.unmask(0)
    .focalMean(REGIONAL_RADIUS_M, 'circle', 'meters', 1)
    .reproject({ crs: ANALYSIS_CRS, scale: COARSE_SCALE_M });
  var anom = dnbr.subtract(regional).rename('anom');

  var nearFire = seed.unmask(0)
    .focalMax(CONTROL_EXCLUDE_M, 'circle', 'meters', 1).gt(0);
  var controlMask = forest.and(nearFire.not())
    .reproject({ crs: ANALYSIS_CRS, scale: CELL_SCALE_M });

  var stack = ee.Image.cat([
    dnbr.rename('d_dnbr'),
    anom.rename('d_anom'),
    baseline.nbr.rename('d_nbr_base'),
    post.nbr.rename('d_nbr_post')
  ]);

  var sets = [
    { name: 'fire', mask: seed },
    { name: 'control', mask: controlMask }
  ];

  for (var si = 0; si < sets.length; si++) {
    var st = statsOn(stack, sets[si].mask);
    rows.push(ee.Feature(null, {
      year: year,
      fire_month: month,
      set: sets[si].name,
      n_cells: countOn(sets[si].mask),
      dnbr_mean: ee.Number(st.get('d_dnbr_mean', 0)),
      dnbr_p50: ee.Number(st.get('d_dnbr_p50', 0)),
      dnbr_p90: ee.Number(st.get('d_dnbr_p90', 0)),
      anom_mean: ee.Number(st.get('d_anom_mean', 0)),
      anom_p50: ee.Number(st.get('d_anom_p50', 0)),
      anom_p90: ee.Number(st.get('d_anom_p90', 0)),
      nbr_base_p50: ee.Number(st.get('d_nbr_base_p50', 0)),
      nbr_post_p50: ee.Number(st.get('d_nbr_post_p50', 0))
    }));
  }
}

var table = ee.FeatureCollection(rows);
print('=== 已构建 ' + rows.length + ' 行诊断表，改为导出任务（避免交互式求值失败）===');

Export.table.toDrive({
  collection: table,
  description: EXPORT_NAME,
  folder: EXPORT_FOLDER,
  fileNamePrefix: EXPORT_NAME,
  fileFormat: 'CSV',
  selectors: ['year', 'fire_month', 'set', 'n_cells', 'dnbr_mean', 'dnbr_p50', 'dnbr_p90',
    'anom_mean', 'anom_p50', 'anom_p90', 'nbr_base_p50', 'nbr_post_p50']
});

print('已建立导出任务：' + EXPORT_NAME + ' —— 去 Tasks 标签页点 RUN');

print('---------------------------------------------');
print('判读：');
print('1) 看 control 组：它的 dnbr_p50 就是"区域气候偏移"的量级');
print('   —— 2008 年预计约 -0.07，这正是吃掉火烧信号的东西。');
print('2) 看 fire 组的 anom_p50 是否明显高于 control 组的 anom_p50：');
print('   是 -> 局部异常把气候偏移消掉了，可以用 anom 做 delineation（阈值另定）；');
print('   否 -> 这些 MCD 格子在 Landsat 上确实没有局部信号，只能以 MCD 为锚、Landsat 仅做形态细化。');
print('3) anom_p90 可用来定"强燃烧"的异常阈值。');

Map.centerObject(REGION, 9);
Map.addLayer(REGION, {}, '测试块', false);
