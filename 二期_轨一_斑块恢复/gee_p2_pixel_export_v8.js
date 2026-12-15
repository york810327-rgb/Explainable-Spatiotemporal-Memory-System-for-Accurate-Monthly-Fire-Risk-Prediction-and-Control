// =====================================================================================
// P2 / 轨一 —— 30 m 火烧迹地像元级导出 v8（全任务版：零交互求值）
// gee_p2_pixel_export_v8.js
// =====================================================================================
// 【为什么这一版不会再报 "Failed to contact Earth Engine servers"】
//   那个错误只发生在 Console 的交互式求值（print/getInfo 触发服务端计算）时。
//   本脚本 **一次 getInfo() 都不调用**：Console 只输出静态文字，所有结果都是
//   Drive 导出任务。你 Run 之后去 Tasks 标签页会看到 4 个任务，逐个 RUN、下载 CSV 即可。
//
// 【出哪 4 个任务】
//   T1  <PREFIX>_mcd_counts_<YEAR>   12 行：逐月森林 MCD 火像元数（用来确定火月）
//   T2  <PREFIX>_audit_<YEAR>        每月一行：候选面积 vs MCD 过火面积（判断提取质量）
//   T3  <PREFIX>_pixels_<YEAR>       候选过火像元（含对照环，pixel_class 区分）
//   T4  <PREFIX>_mcd_pixels_<YEAR>   每个 500 m MCD 过火像元一行（本地算事件时间用）
//
// 【候选定义（定稿，依据见下）】
//   候选 = dNBR >= DNBR_STRONG(0.30)
//        ∧ baseline_obs >= MIN_OBS ∧ post_obs >= MIN_OBS
//        ∧ 同月 MCD 支撑 <= ANCHOR_RADIUS_M(500 m)
//        ∧ 森林(MCD12Q1 IGBP 1-5)
//   依据（本项目实测，可直接写进论文）：
//     1) dNBR>=0.15 在本区域是"区域散斑场"：地图核对显示它铺满半个研究区、面积是 MCD
//        过火面积的 5.8 倍，MCD 火烧格子只是其中两小块 —— 不能当火烧判据，故抬到 0.30。
//     2) MCD 判定过火的 500 m 格子，其 30 m dNBR 中位数仅 0.097（2003，好年份），
//        未过火森林是 0.082 —— 两者几乎无差别；只有 dNBR>=0.30 的部分才对应火烧。
//     3) 年际气候偏移可达 0.07（2008 年 dNBR 全分位为负，NBR 0.603->0.683），与每格
//        火烧信号同阶，所以"MCD 定事件 + Landsat 在事件域内细化边界"是唯一站得住的方案。
//     4) 同月支撑约束是零 omission 代价的（落在某 MCD 格 500 m 内的候选必然落在该格
//        支撑域内），它只砍体积、不损失检出。
//     5) 窗口 gap=30/window=120 保留：春季林火受积雪限制，更早的窗口基线观测不足
//        （实测 2003-03 该块 10/30 档基线仅 3 景，候选只剩 17 个像元）。
//
// 【GEE 只交数据】多边形化、patch_id、MMU、dist_to_edge、Cox/GAM 全在本地 Python。
//   要素几何全部 setGeometry(null) => CSV 不会追加 .geo 列（组会红线）。
//   pixel_key = P<year>_M<mm>_<lon*1e6>_<lat*1e6> 为硬主键。
// =====================================================================================


// -------------------------------------------------------------------------------------
// 1. 参数
// -------------------------------------------------------------------------------------

var YEAR = 2003;

// 研究块：由跨年目录（2001-2019 x 24 块）选定。
// 2003 与 2011 都在此块；2011 森林峰值 0.540 / 154 像元，可作外部验证年。
var BLOCK_LON = 130.5;
var BLOCK_LAT = 47.5;
var BLOCK_HALF_DEG = 0.35;

// 要处理的火月。已由 T1（_mcd_counts_2003.csv）确认：
//   2003 年该块只有 3 月有森林火（88 格），其余 11 个月全为 0。
//   只跑 3 月 -> T3 的 Landsat 合成链从 8 条降到 2 条，任务几乎不可能超时。
//   换年份时先跑一次 T1，按它的逐月表填这里。
var FIRE_MONTHS = [3];

// 候选定义
var DNBR_STRONG = 0.30;             // 强燃烧阈值（0.15 已证明是区域散斑，弃用）
var ANCHOR_RADIUS_M = 500;          // 同月 MCD 事件锚半径
var MIN_OBS = 2;
var MIN_NEIGHBORS = 3;              // 3x3 去孤立噪点
var ERODE_M = 150;                  // 内缩，仅作 in_core150 标记

// 窗口
var GAP_DAYS = 30;
var WINDOW_DAYS = 120;

// 森林掩膜：MCD12Q1 IGBP 1-5
var FOREST_LC_MAX_TYPE = 5;

// 对照环：距最终火场边界 300-1500 m，随机抽 10%
var EXPORT_CONTROL_RING = true;
var RING_INNER_M = 300;
var RING_OUTER_M = 1500;
var RING_FACTOR = 0.1;
var RANDOM_SEED = 0;

// 导出
var LANDSAT_SCALE_M = 30;
var MCD_GRID_SCALE_M = 500;
var EXPORT_FOLDER = 'GEE_exports_P2_v8';
var PREFIX = 'P2_30m_' + YEAR + '_BLK' +
  String(Math.round(BLOCK_LON * 10)) + '_' + String(Math.round(BLOCK_LAT * 10));

// 质控门槛（写进 T2 的两列，便于筛选）
var TARGET_AREA_RATIO_MIN = 0.5;    // 候选面积 / MCD 过火面积 的期望下界
var TARGET_AREA_RATIO_MAX = 1.5;    // 期望上界


// -------------------------------------------------------------------------------------
// 2. 研究区与分析投影
// -------------------------------------------------------------------------------------

var REGION = ee.Geometry.Rectangle([
  BLOCK_LON - BLOCK_HALF_DEG, BLOCK_LAT - BLOCK_HALF_DEG,
  BLOCK_LON + BLOCK_HALF_DEG, BLOCK_LAT + BLOCK_HALF_DEG
]);

// GEE 解析不了 'EPSG:6933' 字符串，必须用 WKT 构造投影对象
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


// -------------------------------------------------------------------------------------
// 3. 工具
// -------------------------------------------------------------------------------------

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

// 该年森林掩膜
var forestMask = ee.Image(
  ee.ImageCollection('MODIS/061/MCD12Q1')
    .filterDate(ee.Date.fromYMD(YEAR, 1, 1), ee.Date.fromYMD(YEAR + 1, 1, 1))
    .first()
).select('LC_Type1').lte(FOREST_LC_MAX_TYPE);

// 该月 MCD64A1（森林限定），钉在等积 500 m 网格
function getMonthSeed(month) {
  var start = makeDate(YEAR, month, 1);
  var image = ee.Image(
    ee.ImageCollection('MODIS/061/MCD64A1')
      .filterDate(start, start.advance(1, 'month'))
      .first()
  );
  var qa = image.select('QA');
  var valid = bitIsOne(qa, 0).and(bitIsOne(qa, 1))
    .and(image.select('BurnDate').gt(0));
  return valid.rename('mcd_seed').toByte()
    .and(forestMask).rename('mcd_seed').unmask(0).toByte()
    .reproject({ crs: ANALYSIS_CRS, scale: MCD_GRID_SCALE_M });
}

// 年度森林过火（对照环要排除当年其它火）
var annualSeed = ee.ImageCollection('MODIS/061/MCD64A1')
  .filterDate(ee.Date.fromYMD(YEAR, 1, 1), ee.Date.fromYMD(YEAR + 1, 1, 1))
  .map(function (img) {
    var qa = img.select('QA');
    return img.select('BurnDate').gt(0)
      .and(bitIsOne(qa, 0)).and(bitIsOne(qa, 1))
      .rename('mcd_seed').toByte();
  })
  .max()
  .and(forestMask).rename('mcd_seed').unmask(0).toByte()
  .reproject({ crs: ANALYSIS_CRS, scale: MCD_GRID_SCALE_M });

// 500 m 计数（所有 500 m 量走同一网格，避免分子分母不一致）
function countCells(img, bandName, region) {
  return countAt(img, bandName, MCD_GRID_SCALE_M, region);
}

// 任意尺度的计数。注意：30 m 的量（候选像元）必须用 LANDSAT_SCALE_M，
// 用 500 m 计数再把结果乘 30x30 会把面积低估 278 倍（v8 早期版本踩过）。
function countAt(img, bandName, scaleM, region) {
  return ee.Number(
    img.selfMask().reduceRegion({
      reducer: ee.Reducer.count(),
      geometry: region,
      scale: scaleM,
      crs: ANALYSIS_CRS,
      maxPixels: 1e9,
      tileScale: 4
    }).get(bandName, 0)
  );
}

function blockIdOf(x, y) {
  return ee.String('B')
    .cat(ee.Number(x).divide(50000).floor().format('%.0f'))
    .cat('_')
    .cat(ee.Number(y).divide(50000).floor().format('%.0f'))
}


// -------------------------------------------------------------------------------------
// 4. 任务 T1：逐月森林 MCD 火像元数（12 行，用来确定火月）
// -------------------------------------------------------------------------------------

var countRows = [];
for (var mAll = 1; mAll <= 12; mAll++) {
  countRows.push(ee.Feature(null, {
    year: YEAR,
    fire_month: mAll,
    mcd_forest_cells: countCells(getMonthSeed(mAll), 'mcd_seed', REGION)
  }));
}

Export.table.toDrive({
  collection: ee.FeatureCollection(countRows),
  description: PREFIX + '_mcd_counts_' + YEAR,
  folder: EXPORT_FOLDER,
  fileNamePrefix: PREFIX + '_mcd_counts_' + YEAR,
  fileFormat: 'CSV',
  selectors: ['year', 'fire_month', 'mcd_forest_cells']
});


// -------------------------------------------------------------------------------------
// 5. 任务 T2/T3：逐月候选 -> 审计 + 像元表
// -------------------------------------------------------------------------------------

var fireFC = ee.FeatureCollection([]);
var auditRows = [];

for (var fi = 0; fi < FIRE_MONTHS.length; fi++) {
  var month = FIRE_MONTHS[fi];
  var mcdSeed = getMonthSeed(month);

  // 事件域：同月 MCD 支撑
  var anchorZone = mcdSeed.unmask(0)
    .focalMax(ANCHOR_RADIUS_M, 'circle', 'meters', 1).gt(0);

  // 窗口与 dNBR
  var w = getWindows(YEAR, month, GAP_DAYS, WINDOW_DAYS);
  var baseline = getNBRComposite(w.baselineStart, w.baselineEnd, REGION);
  var post = getNBRComposite(w.postStart, w.postEnd, REGION);
  var dnbr = baseline.nbr.subtract(post.nbr).rename('dnbr');
  var enoughObs = baseline.obs.gte(MIN_OBS).and(post.obs.gte(MIN_OBS));

  // 候选（定稿定义）
  var candidateMask = dnbr.gte(DNBR_STRONG)
    .and(enoughObs).and(anchorZone).and(forestMask).unmask(0);

  // 3x3 去孤立噪点
  var neighborCount = candidateMask
    .focalMean(1, 'square', 'pixels', 1).multiply(9);
  var candidateClean = candidateMask
    .and(neighborCount.gte(MIN_NEIGHBORS)).rename('candidate_clean');

  // 150 m 内缩（仅标记）
  var core150 = candidateClean.unmask(0)
    .reproject({ crs: ANALYSIS_CRS, scale: LANDSAT_SCALE_M })
    .focalMin(ERODE_M, 'circle', 'meters', 1).eq(1);

  // 米制坐标
  var coords = ee.Image.pixelCoordinates(ANALYSIS_CRS)
    .rename(['x_m', 'y_m']).updateMask(candidateClean);

  var fireStack = ee.Image.cat([
    dnbr.updateMask(candidateClean).rename('dnbr'),
    baseline.obs.updateMask(candidateClean).rename('baseline_obs'),
    post.obs.updateMask(candidateClean).rename('post_obs'),
    core150.unmask(0).updateMask(candidateClean).rename('in_core150'),
    coords
  ]);

  var mk = month < 10 ? '0' + month : '' + month;

  var fireTable = fireStack.sample({
    region: REGION,
    scale: LANDSAT_SCALE_M,
    projection: ANALYSIS_CRS,
    geometries: true,
    dropNulls: true,
    tileScale: 4
  }).map(function (f) {
    var c = f.geometry().coordinates();
    var lon = ee.Number(c.get(0));
    var lat = ee.Number(c.get(1));
    return f.set({
      pixel_key: ee.String('P').cat('' + YEAR).cat('_M').cat(mk).cat('_')
        .cat(lon.multiply(1e6).round().format('%.0f')).cat('_')
        .cat(lat.multiply(1e6).round().format('%.0f')),
      lon: lon, lat: lat,
      x_m: ee.Number(f.get('x_m')), y_m: ee.Number(f.get('y_m')),
      block_id: blockIdOf(f.get('x_m'), f.get('y_m')),
      fire_year: YEAR, fire_month: month, pixel_class: 'fire'
    }).setGeometry(null);
  });

  fireFC = fireFC.merge(fireTable);

  // 对照环
  if (EXPORT_CONTROL_RING) {
    var nearOuter = candidateClean.unmask(0)
      .reproject({ crs: ANALYSIS_CRS, scale: LANDSAT_SCALE_M })
      .focalMax(RING_OUTER_M, 'circle', 'meters', 1).eq(1);
    var nearInner = candidateClean.unmask(0)
      .reproject({ crs: ANALYSIS_CRS, scale: LANDSAT_SCALE_M })
      .focalMax(RING_INNER_M, 'circle', 'meters', 1).eq(1);

    var ringMask = nearOuter.and(nearInner.not())
      .and(candidateMask.not()).and(candidateClean.not())
      .and(annualSeed.eq(0)).and(forestMask)
      .and(dnbr.lt(DNBR_STRONG));

    var ringStack = ee.Image.cat([
      dnbr.updateMask(ringMask).rename('dnbr'),
      baseline.obs.updateMask(ringMask).rename('baseline_obs'),
      post.obs.updateMask(ringMask).rename('post_obs'),
      ee.Image.constant(0).rename('in_core150').updateMask(ringMask),
      ee.Image.pixelCoordinates(ANALYSIS_CRS).rename(['x_m', 'y_m']).updateMask(ringMask)
    ]);

    var ringTable = ringStack.sample({
      region: REGION,
      scale: LANDSAT_SCALE_M,
      projection: ANALYSIS_CRS,
      factor: RING_FACTOR,
      seed: RANDOM_SEED,
      geometries: true,
      dropNulls: true,
      tileScale: 4
    }).map(function (f) {
      var c = f.geometry().coordinates();
      var lon = ee.Number(c.get(0));
      var lat = ee.Number(c.get(1));
      return f.set({
        pixel_key: ee.String('C').cat('' + YEAR).cat('_M').cat(mk).cat('_')
          .cat(lon.multiply(1e6).round().format('%.0f')).cat('_')
          .cat(lat.multiply(1e6).round().format('%.0f')),
        lon: lon, lat: lat,
        x_m: ee.Number(f.get('x_m')), y_m: ee.Number(f.get('y_m')),
        block_id: blockIdOf(f.get('x_m'), f.get('y_m')),
        fire_year: YEAR, fire_month: month, pixel_class: 'control'
      }).setGeometry(null);
    });

    fireFC = fireFC.merge(ringTable);
  }

  // 审计行：候选是 30 m 量 -> 用 countAt(30 m)；MCD 是 500 m 量 -> countCells
  var candPixels = countAt(candidateMask, 'dnbr', LANDSAT_SCALE_M, REGION);
  var cleanPixels = countAt(candidateClean, 'candidate_clean', LANDSAT_SCALE_M, REGION);
  var mcdCells = countCells(mcdSeed, 'mcd_seed', REGION);
  var mcdKm2 = mcdCells.multiply(0.25);
  var candKm2 = candPixels.multiply(LANDSAT_SCALE_M * LANDSAT_SCALE_M).divide(1e6);

  auditRows.push(ee.Feature(null, {
    year: YEAR,
    fire_month: month,
    mcd_forest_cells: mcdCells,
    mcd_km2: mcdKm2,
    candidate_pixels: candPixels,
    candidate_km2: candKm2,
    area_ratio: candKm2.divide(mcdKm2.max(0.0001)),
    ratio_in_target: candKm2.divide(mcdKm2.max(0.0001))
      .gte(TARGET_AREA_RATIO_MIN)
      .and(candKm2.divide(mcdKm2.max(0.0001)).lte(TARGET_AREA_RATIO_MAX)),
    despeckled_pixels: cleanPixels,
    despeckled_km2: cleanPixels.multiply(LANDSAT_SCALE_M * LANDSAT_SCALE_M).divide(1e6),
    baseline_scenes: baseline.sceneSize,
    post_scenes: post.sceneSize,
    baseline_start: w.baselineStart.format('YYYY-MM-dd'),
    post_start: w.postStart.format('YYYY-MM-dd')
  }));
}

Export.table.toDrive({
  collection: ee.FeatureCollection(auditRows),
  description: PREFIX + '_audit_' + YEAR,
  folder: EXPORT_FOLDER,
  fileNamePrefix: PREFIX + '_audit_' + YEAR,
  fileFormat: 'CSV',
  selectors: ['year', 'fire_month', 'mcd_forest_cells', 'mcd_km2',
    'candidate_pixels', 'candidate_km2', 'area_ratio', 'ratio_in_target',
    'despeckled_pixels', 'despeckled_km2', 'baseline_scenes', 'post_scenes',
    'baseline_start', 'post_start']
});

Export.table.toDrive({
  collection: fireFC,
  description: PREFIX + '_pixels_' + YEAR,
  folder: EXPORT_FOLDER,
  fileNamePrefix: PREFIX + '_pixels_' + YEAR,
  fileFormat: 'CSV',
  selectors: ['pixel_key', 'lon', 'lat', 'x_m', 'y_m', 'block_id',
    'fire_year', 'fire_month', 'pixel_class',
    'dnbr', 'baseline_obs', 'post_obs', 'in_core150']
});


// -------------------------------------------------------------------------------------
// 6. 任务 T4：MCD 过火像元表（年度并集）
// -------------------------------------------------------------------------------------

var burnDoy = ee.ImageCollection('MODIS/061/MCD64A1')
  .filterDate(ee.Date.fromYMD(YEAR, 1, 1), ee.Date.fromYMD(YEAR + 1, 1, 1))
  .map(function (img) {
    var qa = img.select('QA');
    var valid = bitIsOne(qa, 0).and(bitIsOne(qa, 1))
      .and(img.select('BurnDate').gt(0));
    return img.select('BurnDate').updateMask(valid).rename('burn_doy').toInt16();
  })
  .max()
  .updateMask(annualSeed)
  .rename('burn_doy');

var mcdTable = ee.Image.cat([
  annualSeed.rename('mcd_seed'),
  burnDoy
]).updateMask(annualSeed).sample({
  region: REGION,
  scale: MCD_GRID_SCALE_M,
  geometries: true,
  dropNulls: true,
  tileScale: 4
}).map(function (f) {
  var c = f.geometry().coordinates();
  var lon = ee.Number(c.get(0));
  var lat = ee.Number(c.get(1));
  var doy = ee.Number(f.get('burn_doy'));
  var d = ee.Date.fromYMD(YEAR, 1, 1).advance(doy.subtract(1), 'day');
  return f.set({
    pixel_key: ee.String('M').cat('' + YEAR).cat('_')
      .cat(lon.multiply(1e6).round().format('%.0f')).cat('_')
      .cat(lat.multiply(1e6).round().format('%.0f')),
    lon: lon, lat: lat,
    burn_year: YEAR,
    burn_month: d.get('month'),
    burn_date: d.format('YYYY-MM-dd'),
    burn_doy: doy
  }).setGeometry(null);
});

Export.table.toDrive({
  collection: mcdTable,
  description: PREFIX + '_mcd_pixels_' + YEAR,
  folder: EXPORT_FOLDER,
  fileNamePrefix: PREFIX + '_mcd_pixels_' + YEAR,
  fileFormat: 'CSV',
  selectors: ['pixel_key', 'lon', 'lat', 'burn_year', 'burn_month', 'burn_date', 'burn_doy']
});


// -------------------------------------------------------------------------------------
// 7. Console 只输出静态文字（没有任何 getInfo，所以不会再出现网络错误）
// -------------------------------------------------------------------------------------

print('============================================================');
print('P2 v8 全部任务已提交，共 4 个（去右上 Tasks 标签页逐个 RUN）');
print('============================================================');
print('T1  ' + PREFIX + '_mcd_counts_' + YEAR + '   12 行，逐月森林 MCD 火像元数');
print('T2  ' + PREFIX + '_audit_' + YEAR + '   每月一行，候选面积 vs MCD 过火面积');
print('T3  ' + PREFIX + '_pixels_' + YEAR + '   候选过火像元（pixel_class=fire/control）');
print('T4  ' + PREFIX + '_mcd_pixels_' + YEAR + '   500 m MCD 过火像元');
print('------------------------------------------------------------');
print('年份 ' + YEAR + '，研究块 (' + BLOCK_LON + ', ' + BLOCK_LAT + ')，半径 ' + BLOCK_HALF_DEG + ' 度');
print('候选定义：dNBR>=' + DNBR_STRONG + ' ∧ obs>=' + MIN_OBS +
  ' ∧ 同月MCD支撑<=' + ANCHOR_RADIUS_M + 'm ∧ 森林(IGBP 1-' + FOREST_LC_MAX_TYPE + ')');
print('窗口 gap/window = ' + GAP_DAYS + '/' + WINDOW_DAYS + ' 天');
print('处理火月 = ' + FIRE_MONTHS);
print('------------------------------------------------------------');
print('判据：T2 的 ratio_in_target 为 1 说明候选面积落在 MCD 过火面积的 ' +
  TARGET_AREA_RATIO_MIN + '-' + TARGET_AREA_RATIO_MAX + ' 倍内，即方案成立。');
print('若明显 >1.5 倍：把 DNBR_STRONG 抬到 0.40；若 <0.5 倍：把 ANCHOR_RADIUS_M 放宽到 1000。');
print('若某月 baseline_scenes < 6：该月表面被积雪/云限制，不要用。');

Map.centerObject(REGION, 9);
Map.addLayer(REGION, { color: 'ffffff' }, '研究块', false);
Map.addLayer(annualSeed.selfMask().clip(REGION), { palette: ['0000ff'] },
  'MCD 年度森林过火 (500m)', true);
Map.addLayer(forestMask.updateMask(forestMask).clip(REGION), { palette: ['00ff00'] },
  '森林掩膜 (IGBP 1-5)', false);


// -------------------------------------------------------------------------------------
// 8. 数据契约（给本地 Python）
// -------------------------------------------------------------------------------------
//
// A. 三张表（T2 是审计，T3/T4 是数据）
//   <PREFIX>_pixels_<YEAR>.csv
//       pixel_key  硬主键 P<year>_M<mm>_<lon*1e6>_<lat*1e6>
//       pixel_class 'fire' / 'control'
//       lon/lat    像元中心 EPSG:4326
//       x_m/y_m    等积投影米制坐标（EASE-Grid 2.0），**算距离只能用这对**
//       block_id   50 km 米制网格（空间阻断 CV / 随机效应分组）
//       dnbr       边界证据，不是火烧强度
//       baseline_obs / post_obs  两窗口有效观测数
//       in_core150 150 m 内缩后仍在核心区（0/1）
//   <PREFIX>_mcd_pixels_<YEAR>.csv
//       burn_doy / burn_month / burn_date
//   <PREFIX>_audit_<YEAR>.csv        每月提取质量
//
// B. 本地要做（GEE 不做）
//   1) fire_pixels（pixel_class='fire'）8 邻域 BFS -> patch_id，面积 >= 1 ha 进注册表
//   2) 每斑块（含 300 m 缓冲）内 mcd_pixels 燃烧日 p10/p50/p90
//      锚定月规则：p50 所在月 == 该斑块候选的 fire_month
//      DOY 跨度规则：p90 - p10 <= 45 天
//   3) >= 9 ha 且内缩后有核心区 -> 可做边缘距离分析
//   4) cKDTree 由斑块边界算有符号距离（场内正、场外负）
//   5) control 像元与 fire 像元按 block_id 配对，构成"斑块-对照"设计
//
// C. 入口断言（组会红线）
//   * assert len(df) > 0
//   * pixel_key 唯一
//   * 用 x_m/y_m 复算像元间距 == 30.0 ± 0.1 m
//   * lon/lat 与 pixel_key 互相咬合
//
// D. 已知局限性（论文可直接引用）
//   * dNBR>=0.15 在本区域是区域散斑场（面积 5.8 倍于 MCD 过火），不能作为火烧判据，
//     故本方案用 0.30 + 事件锚定；即放弃"Landsat 独立发现火场"，改为
//     "MCD64A1 定事件（时间+位置）+ Landsat 在事件域内细化边界"。
//   * 单年基线的年际气候偏移可达 0.07（2008 年 dNBR 全分位为负），与每格火烧信号同阶，
//     因此 2008 年这类年份只能用于事件登记，不能用于边界提取。
//   * GEE 侧只做 3x3 去孤立噪点，不做 1 ha MMU（MMU 在本地 BFS 里做）。
