// =====================================================================================
// P2 / 轨一 —— 30 m 火烧迹地像元级导出 v7（定稿方案：MCD 定事件 + Landsat 细化边界）
// gee_p2_pixel_export_v7.js
// =====================================================================================
// 【v7 与 v6 的本质区别：候选定义换了】
//   v6:  候选 = dNBR >= 0.15 ∧ obs>=2 ∧ 搜索域(MCD 膨胀 1500 m) ∧ 森林
//   v7:  候选 = dNBR >= 0.30 ∧ obs>=2 ∧ 同月 MCD 支撑 <= 500 m ∧ 森林
//
// 【为什么必须这么改（有实测证据，可直接写进论文）】
//   1) dNBR >= 0.15 在本区域不是火烧判据，而是"区域散斑场"：
//      地图核对显示 0.15 候选铺满半个研究区（碎斑/条纹状），面积是 MCD 过火面积的 5.8 倍，
//      而 MCD 火烧格子只是其中两小块 —— 候选与火场的"命中"很大程度是巧合。
//   2) 在 MCD 判定过火的 500 m 格子上，30 m dNBR 的中位数只有 0.097（2003 年，好年份），
//      p90 才 0.385；而未过火森林（control）是 0.082 —— 两者几乎无差别。
//      只有 dNBR >= 0.30 的那部分才真正对应火烧。
//   3) 年际气候偏移可达 0.07 量级（2008 年 dNBR 全分位为负，NBR 从 0.603 升到 0.683），
//      与"每格 0.10"的火烧信号同阶 —— 单年基线不能独立判定火烧。
//   4) 因此：MCD64A1 定事件（时间 + 位置），Landsat 只在事件域内（<=500 m）用 0.30 细化边界。
//      同月支撑约束是"零 omission 代价"的（从定义可直接推出：落在某 MCD 格 500 m 内的候选
//      必然也落在该格的支撑域内），它只砍体积、不损失检出。
//   5) 窗口 gap=30/window=120 保留：1999-2019 的春季林火受积雪限制，更早的窗口基线观测不足
//      （实测 2003-03 该块 10/30 档基线仅 3 景，候选只剩 17 个像元），必须先等雪化。
//
// 【GEE 只做两件事】导出两张 CSV：
//   ① fire_pixels：候选过火像元（+ 可选 300-1500 m 对照环像元）
//   ② mcd_pixels ：该年 MCD64A1 过火像元（供本地算事件时间证据）
//   多边形化、patch_id、MMU、dist_to_edge、Cox/GAM 全部在本地 Python 做。
//
// 【红线对齐】
//   * 只用轻量 CSV；要素几何置空(setGeometry(null)) => CSV 不会追加 .geo 列
//   * 硬主键 pixel_key = P<year>_M<mm>_<lon*1e6>_<lat*1e6>
//   * 150 m 内缩只作为 in_core150 标记导出，绝不改动原始边界
//   * 所有 500 m 计数统一 crs=ANALYSIS_CRS + scale=500（等积米制网格），避免分子分母不同网格
// =====================================================================================


// -------------------------------------------------------------------------------------
// 1. 参数
// -------------------------------------------------------------------------------------

var YEAR = 2003;

// 研究块：由跨年目录（2001-2019 x 24 块）选定，2003 与 2011 都在此块
//   （2011: 森林峰值 0.540 / 154 像元，作为外部验证年）
var BLOCK_LON = 130.5;
var BLOCK_LAT = 47.5;
var BLOCK_HALF_DEG = 0.35;

var MODE = 'preview';               // 'preview' 只打印与建 schema；'export' 建 Drive 任务

// 候选定义（定稿）
var DNBR_STRONG = 0.30;             // 强燃烧阈值；0.15 已证明是区域散斑场，弃用
var ANCHOR_RADIUS_M = 500;          // 同月 MCD 事件锚半径（零 omission 代价）
var MIN_OBS = 2;                    // 两个窗口各自的最少有效观测
var MIN_NEIGHBORS = 3;              // 3x3 去孤立噪点（自己 + 至少 2 个邻居）
var ERODE_M = 150;                  // 内缩，仅作 in_core150 标记

// 窗口（保留 v5 原始设置：春季林火受积雪限制，不能提前）
var GAP_DAYS = 30;
var WINDOW_DAYS = 120;

// 森林掩膜：MCD12Q1 的 IGBP 1-5 类（1 常绿针叶 2 常绿阔叶 3 落叶针叶 4 落叶阔叶 5 混交林）
var FOREST_LC_MAX_TYPE = 5;

// 对照环：距最终火场边界 300-1500 m
var EXPORT_CONTROL_RING = true;
var RING_INNER_M = 300;
var RING_OUTER_M = 1500;
var RING_FACTOR = 0.1;              // 均匀随机抽 10%
var RANDOM_SEED = 0;

// 导出
var LANDSAT_SCALE_M = 30;
var MCD_GRID_SCALE_M = 500;
var EXPORT_FOLDER = 'GEE_exports_P2_v7';
var PREFIX = 'P2_30m_' + YEAR + '_BLK' +
  String(Math.round(BLOCK_LON * 10)) + '_' + String(Math.round(BLOCK_LAT * 10));

// 预览
var PREVIEW_N = 5;
var PREVIEW_SAMPLE_FACTOR = 0.02;
var PREVIEW_SKIP_RING = true;
var MIN_MCD_CELLS = 20;             // 森林火像元少于这个数的月份不处理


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
// 3. 工具函数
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

// 500 m 计数：核心尺度，所有计数都走这个函数，保证同网格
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

function blockIdOf(x, y) {
  return ee.String('B')
    .cat(ee.Number(x).divide(50000).floor().format('%.0f'))
    .cat('_')
    .cat(ee.Number(y).divide(50000).floor().format('%.0f'));
}


// -------------------------------------------------------------------------------------
// 4. 逐月：候选像元 -> 像元表
// -------------------------------------------------------------------------------------

// 先按月数森林火像元（分批求值，避免并发聚合上限）
var monthSeedCounts = [];
for (var g0 = 0; g0 < 12; g0 += 6) {
  var batch = [];
  var mEnd = Math.min(g0 + 6, 12);
  for (var m1 = g0 + 1; m1 <= mEnd; m1++) {
    batch.push(countCells(getMonthSeed(m1), 'mcd_seed', REGION));
  }
  monthSeedCounts = monthSeedCounts.concat(ee.List(batch).getInfo());
}
print(YEAR + ' 年该块逐月森林 MCD 火像元数 =', monthSeedCounts);

var auditRows = [];

for (var month = 1; month <= 12; month++) {
  if (monthSeedCounts[month - 1] < MIN_MCD_CELLS) {
    continue;
  }

  var mcdSeed = getMonthSeed(month);

  // ---- 事件域：同月 MCD 支撑 <= ANCHOR_RADIUS_M ----
  var anchorZone = mcdSeed.unmask(0)
    .focalMax(ANCHOR_RADIUS_M, 'circle', 'meters', 1)
    .gt(0);

  // ---- 窗口与 dNBR ----
  var w = getWindows(YEAR, month, GAP_DAYS, WINDOW_DAYS);
  var baseline = getNBRComposite(w.baselineStart, w.baselineEnd, REGION);
  var post = getNBRComposite(w.postStart, w.postEnd, REGION);
  var dnbr = baseline.nbr.subtract(post.nbr).rename('dnbr');
  var enoughObs = baseline.obs.gte(MIN_OBS).and(post.obs.gte(MIN_OBS));

  // ---- 候选（定稿定义）----
  var candidateMask = dnbr.gte(DNBR_STRONG)
    .and(enoughObs)
    .and(anchorZone)
    .and(forestMask)
    .unmask(0);

  // ---- 3x3 去孤立噪点（不做 MMU；权威 MMU 在本地 BFS）----
  var neighborCount = candidateMask
    .focalMean(1, 'square', 'pixels', 1).multiply(9);
  var candidateClean = candidateMask
    .and(neighborCount.gte(MIN_NEIGHBORS))
    .rename('candidate_clean');

  // ---- 150 m 内缩（仅标记）----
  var core150 = candidateClean.unmask(0)
    .reproject({ crs: ANALYSIS_CRS, scale: LANDSAT_SCALE_M })
    .focalMin(ERODE_M, 'circle', 'meters', 1)
    .eq(1);

  // ---- 米制坐标（等积投影，单位米）----
  var coords = ee.Image.pixelCoordinates(ANALYSIS_CRS)
    .rename(['x_m', 'y_m']).updateMask(candidateClean);

  var fireStack = ee.Image.cat([
    dnbr.updateMask(candidateClean).rename('dnbr'),
    baseline.obs.updateMask(candidateClean).rename('baseline_obs'),
    post.obs.updateMask(candidateClean).rename('post_obs'),
    core150.unmask(0).updateMask(candidateClean).rename('in_core150'),
    coords
  ]);

  var fireFactor = (MODE === 'preview') ? PREVIEW_SAMPLE_FACTOR : null;
  var firePts = fireStack.sample({
    region: REGION,
    scale: LANDSAT_SCALE_M,
    projection: ANALYSIS_CRS,
    factor: fireFactor,
    geometries: true,
    dropNulls: true,
    tileScale: 4
  });

  var fireTable = firePts.map(function (f) {
    var c = f.geometry().coordinates();
    var lon = ee.Number(c.get(0));
    var lat = ee.Number(c.get(1));
    var mk = month < 10 ? '0' + month : '' + month;
    return f.set({
      pixel_key: ee.String('P').cat('' + YEAR).cat('_M').cat(mk).cat('_')
        .cat(lon.multiply(1e6).round().format('%.0f')).cat('_')
        .cat(lat.multiply(1e6).round().format('%.0f')),
      lon: lon,
      lat: lat,
      x_m: ee.Number(f.get('x_m')),
      y_m: ee.Number(f.get('y_m')),
      block_id: blockIdOf(f.get('x_m'), f.get('y_m')),
      fire_year: YEAR,
      fire_month: month,
      pixel_class: 'fire'
    }).setGeometry(null);
  });

  // ---- 对照环（300-1500 m，排除候选与当年其它火）----
  var tableForExport = fireTable;
  if (EXPORT_CONTROL_RING && !(MODE === 'preview' && PREVIEW_SKIP_RING)) {
    var nearOuter = candidateClean.unmask(0)
      .reproject({ crs: ANALYSIS_CRS, scale: LANDSAT_SCALE_M })
      .focalMax(RING_OUTER_M, 'circle', 'meters', 1).eq(1);
    var nearInner = candidateClean.unmask(0)
      .reproject({ crs: ANALYSIS_CRS, scale: LANDSAT_SCALE_M })
      .focalMax(RING_INNER_M, 'circle', 'meters', 1).eq(1);

    var ringMask = nearOuter.and(nearInner.not())
      .and(candidateMask.not())
      .and(candidateClean.not())
      .and(annualSeed.eq(0))
      .and(forestMask)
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
      factor: (MODE === 'preview') ? PREVIEW_SAMPLE_FACTOR : RING_FACTOR,
      seed: RANDOM_SEED,
      geometries: true,
      dropNulls: true,
      tileScale: 4
    }).map(function (f) {
      var c = f.geometry().coordinates();
      var lon = ee.Number(c.get(0));
      var lat = ee.Number(c.get(1));
      var mk = month < 10 ? '0' + month : '' + month;
      return f.set({
        pixel_key: ee.String('C').cat('' + YEAR).cat('_M').cat(mk).cat('_')
          .cat(lon.multiply(1e6).round().format('%.0f')).cat('_')
          .cat(lat.multiply(1e6).round().format('%.0f')),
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

  // ---- 审计（每月一个要素，最后一起打印）----
  var candCount = ee.Number(
    candidateMask.selfMask().reduceRegion({
      reducer: ee.Reducer.count(),
      geometry: REGION,
      scale: LANDSAT_SCALE_M,
      crs: ANALYSIS_CRS,
      maxPixels: 1e9,
      tileScale: 4
    }).get('dnbr', 0)
  );
  var cleanCount = ee.Number(
    candidateClean.selfMask().reduceRegion({
      reducer: ee.Reducer.count(),
      geometry: REGION,
      scale: LANDSAT_SCALE_M,
      crs: ANALYSIS_CRS,
      maxPixels: 1e9,
      tileScale: 4
    }).get('candidate_clean', 0)
  );

  auditRows.push(ee.Feature(null, {
    year: YEAR,
    fire_month: month,
    mcd_forest_cells: monthSeedCounts[month - 1],
    candidate_pixels: candCount,
    candidate_km2: candCount.multiply(LANDSAT_SCALE_M * LANDSAT_SCALE_M).divide(1e6),
    despeckled_pixels: cleanCount,
    despeckled_km2: cleanCount.multiply(LANDSAT_SCALE_M * LANDSAT_SCALE_M).divide(1e6),
    baseline_scenes: baseline.sceneSize,
    post_scenes: post.sceneSize,
    baseline_start: w.baselineStart.format('YYYY-MM-dd'),
    post_start: w.postStart.format('YYYY-MM-dd')
  }));

  if (MODE === 'preview') {
    print('--- 月 ' + month + ' 火像元表前 ' + PREVIEW_N + ' 行 ---');
    print(tableForExport.limit(PREVIEW_N));
    print('月 ' + month + ' 波段名：', fireStack.bandNames());
  } else {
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

var audit = ee.FeatureCollection(auditRows);
// 审计表一律导出，绝不 print：
//   一个多行要素表里每个属性都要单独求值（每月 2 次 reduceRegion + 2 次集合 size），
//   一次性 print 会直接 "Failed to contact Earth Engine servers"（本项目已踩过两次）。
print('============================================================');
print('月度审计已作为导出任务提交（去 Tasks 标签页 RUN）');
print('============================================================');

Export.table.toDrive({
  collection: audit,
  description: PREFIX + '_audit_' + YEAR,
  folder: EXPORT_FOLDER,
  fileNamePrefix: PREFIX + '_audit_' + YEAR,
  fileFormat: 'CSV',
  selectors: ['year', 'fire_month', 'mcd_forest_cells', 'candidate_pixels', 'candidate_km2',
    'despeckled_pixels', 'despeckled_km2', 'baseline_scenes', 'post_scenes',
    'baseline_start', 'post_start']
});
print('已建立导出任务：' + PREFIX + '_audit_' + YEAR);


// -------------------------------------------------------------------------------------
// 5. MCD 过火像元表（年度并集，每 500 m 格一行）
// -------------------------------------------------------------------------------------

var mcdStack = ee.Image.cat([
  annualSeed.rename('mcd_seed'),
  ee.ImageCollection('MODIS/061/MCD64A1')
    .filterDate(ee.Date.fromYMD(YEAR, 1, 1), ee.Date.fromYMD(YEAR + 1, 1, 1))
    .map(function (img) {
      var qa = img.select('QA');
      var valid = bitIsOne(qa, 0).and(bitIsOne(qa, 1))
        .and(img.select('BurnDate').gt(0));
      return img.select('BurnDate').updateMask(valid).rename('burn_doy').toInt16();
    })
    .max()
    .updateMask(annualSeed)
    .rename('burn_doy')
]);

var mcdTable = mcdStack.updateMask(annualSeed).sample({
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
    lon: lon,
    lat: lat,
    burn_year: YEAR,
    burn_month: d.get('month'),
    burn_date: d.format('YYYY-MM-dd'),
    burn_doy: doy
  }).setGeometry(null);
});

if (MODE === 'preview') {
  print('--- MCD 过火像元表前 ' + PREVIEW_N + ' 行 ---');
  print(mcdTable.limit(PREVIEW_N));
  print('MCD 表属性名：', mcdTable.first().propertyNames());
} else {
  Export.table.toDrive({
    collection: mcdTable,
    description: PREFIX + '_mcd_pixels_' + YEAR,
    folder: EXPORT_FOLDER,
    fileNamePrefix: PREFIX + '_mcd_pixels_' + YEAR,
    fileFormat: 'CSV',
    selectors: ['pixel_key', 'lon', 'lat', 'burn_year', 'burn_month', 'burn_date', 'burn_doy']
  });
  print('已建立导出任务：' + PREFIX + '_mcd_pixels_' + YEAR);
}


// -------------------------------------------------------------------------------------
// 6. 配置与地图
// -------------------------------------------------------------------------------------

print('============================================================');
print('P2 v7 定稿方案 - CONFIG');
print('============================================================');
print('YEAR / MODE', YEAR, MODE);
print('研究块', BLOCK_LON, BLOCK_LAT, '半径(度)', BLOCK_HALF_DEG);
print('块面积(km2)', REGION.area(1).divide(1e6).format('%.1f'));
print('候选定义: dNBR>=', DNBR_STRONG, '∧ obs>=', MIN_OBS,
  '∧ 同月MCD支撑<=', ANCHOR_RADIUS_M, 'm ∧ 森林(IGBP 1-' + FOREST_LC_MAX_TYPE + ')');
print('窗口 gap/window(天)', GAP_DAYS, WINDOW_DAYS);
print('去噪邻域/内缩(m)', MIN_NEIGHBORS, ERODE_M);
print('对照环', EXPORT_CONTROL_RING, RING_INNER_M, RING_OUTER_M, '抽样', RING_FACTOR);

Map.centerObject(REGION, 9);
Map.addLayer(REGION, { color: 'ffffff' }, '研究块', false);
Map.addLayer(annualSeed.selfMask().clip(REGION), { palette: ['0000ff'] },
  'MCD 年度森林过火 (500m)', true);
Map.addLayer(forestMask.updateMask(forestMask).clip(REGION), { palette: ['00ff00'] },
  '森林掩膜 (IGBP 1-5)', false);


// -------------------------------------------------------------------------------------
// 7. 数据契约（给本地 Python）
// -------------------------------------------------------------------------------------
//
// A. 两张表
//   fire_pixels_<YEAR><MM>.csv   每个 30 m 候选过火像元一行
//       pixel_key  硬主键 P<year>_M<mm>_<lon*1e6>_<lat*1e6>
//       lon/lat    像元中心（EPSG:4326）
//       x_m/y_m    等积投影米制坐标（EASE-Grid 2.0），**算距离只能用这对**
//       block_id   50 km 米制网格编号（空间阻断交叉验证与随机效应分组用）
//       dnbr       边界证据，不是火烧强度
//       baseline_obs / post_obs  两窗口有效观测数（质量审计）
//       in_core150 150 m 内缩后仍在核心区（0/1）
//   mcd_pixels_<YEAR>.csv        每个 500 m MCD64A1 过火像元一行
//       burn_doy / burn_month / burn_date
//
// B. 本地要做（GEE 不做）
//   1) fire_pixels 8 邻域 BFS -> patch_id；面积门槛 >= 1 ha 进注册表
//   2) 每斑块（含 300 m 缓冲）内 mcd_pixels 的燃烧日 p10/p50/p90
//      锚定月规则：p50 所在月 == 该斑块候选的 fire_month，且当月 MCD 像元数 > 0
//      DOY 跨度规则：p90 - p10 <= 45 天（剔除时间上混了多场火的组分区）
//   3) >= 9 ha 且内缩后有核心区的斑块 -> 可做边缘距离分析
//   4) cKDTree 由斑块边界算有符号距离（场内正、场外负），对接 Cox / GAM
//
// C. 入口断言（组会红线）
//   * assert len(df) > 0
//   * pixel_key 唯一
//   * 用 x_m/y_m 复算像元间距 == 30.0 ± 0.1 m（不等于 30 说明投影错位，所有距离不可信）
//   * lon/lat 与 pixel_key 互相咬合
//
// D. 为什么不在 GEE 里做斑块
//   reduceToVectors + 逐斑块 reduceRegion 在实测密度下（895 km2 出 989 个斑块）单月就要
//   近 9000 次服务端缩减；本地 BFS + cKDTree 是 O(n) 确定性算法，更快更可复现。
//
// E. 已知取舍（论文局限性直接引用）
//   * dNBR >= 0.15 在本区域是区域散斑场（铺满半个研究区、面积 5.8 倍于 MCD 过火），
//     不能作为火烧判据；本方案改用 0.30 + 事件锚定，因此**放弃了"Landsat 独立发现火场"**，
//     改为"MCD 定事件、Landsat 细化边界"。这是本数据条件下可辩护的选择。
//   * 单年基线的年际气候偏移可达 0.07（2008 年 dNBR 全分位为负），与每格火烧信号同阶，
//     所以 2008 年这类年份不能用于边界提取，只能用于事件登记。
//   * GEE 侧只做 3x3 去孤立噪点，不做 1 ha MMU（MMU 与碎斑块剔除在本地 BFS 里做，
//     因为 connectedPixelCount 超 maxSize 的语义不明确，maxSize=1024 会直接超时）。
