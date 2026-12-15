// =====================================================================================
// P2 / 轨一 —— GEE 报错"分段定位"脚本 v2   (gee_p2_debug_stages_v2.js)
// =====================================================================================
// v2 相对 v1 的改动（依据你第一次跑的 Console）：
//   1) 你原来那个 967 km² 的川西方块，在 2003-08 一个火像元都没有。
//      v2 因此会自动定位"有火的块 + 火最多的月份"，并把 30 km 测试块
//      锚定在一个真实火像元上 —— 保证后面每一段都有真数据可算。
//   2) STAGE 1 现在分别报"原始 BurnDate>0 / 陆地 / 陆地+有效"三个数，
//      用来区分"那块真的没火"和"QA 位把火像元掩掉了"。
//
// 用法：
//   STAGE = 1 开始，逐个 +1，每段都会印 STAGE_n_OK。
//   某段没有 OK → 故障就在那一段，把红色报错原文发我。
//   打开 Run 旁边的 Profiler，能看每行 EECU 耗时。
// 浏览器卡就把 ADD_LAYERS 设成 false。
// =====================================================================================

var STAGE = 1;
var ADD_LAYERS = true;

var YEAR = 2003;

// true  = 自动定位"有火的 1° 块 + 火最多的月份 + 锚在真实火像元上的 30 km 测试块"
// false = 用下面的手工范围与月份
var AUTO_LOCATE = true;

var MANUAL_MONTH = 8;
var MANUAL_REGION = ee.Geometry.Rectangle([101.5, 29.5, 101.8, 29.8]);

// v5/v3 关键修正：原来这里是 'EPSG:6933'，GEE 解析不了这个权威码，会报
//   Projection: The CRS of a map projection could not be parsed.
// 改成在 REGION 确定之后取投影对象（见下面 Map.centerObject 之后的段落）。
var ANALYSIS_CRS = null;
var LANDSAT_SCALE_M = 30;
var DNBR_THRESHOLD = 0.15;
var MCD_CONTEXT_BUFFER_M = 1500;
var POST_GAP_DAYS = 30;
var POST_WINDOW_DAYS = 120;
var MIN_OBS = 2;
var ERODE_DISTANCE_M = 150;
var MCD_CONFIRM_BUFFER_M = 300;

// ---------------------------------------------------------------------------
// 0. 通用工具
// ---------------------------------------------------------------------------

// 一个月 MCD64A1 的各个分量（QA 位含义：bit0 陆地、bit1 有效、bit2 映射期偏短）
function monthlyMCD(year, month) {
  var start = ee.Date.fromYMD(year, month, 1);
  var img = ee.Image(
    ee.ImageCollection('MODIS/061/MCD64A1')
      .filterDate(start, start.advance(1, 'month'))
      .first()
  );
  var qa = img.select('QA');
  var burnDate = img.select('BurnDate');
  var isLand = qa.bitwiseAnd(1).neq(0);
  var isValid = qa.bitwiseAnd(2).neq(0);

  return {
    image: img,
    burnDate: burnDate,
    isLand: isLand,
    isValid: isValid,
    isShortened: qa.bitwiseAnd(4).neq(0),
    seed: burnDate.gt(0).and(isLand).and(isValid).rename('mcd_seed').toByte()
  };
}

function countPixels(img, bandName, region) {
  return ee.Number(
    img.selfMask().reduceRegion({
      reducer: ee.Reducer.count(),
      geometry: region,
      scale: 500,
      maxPixels: 1e9,
      tileScale: 4
    }).get(bandName, 0)
  );
}

// 24 个候选火区中心（1° 方块），覆盖中国主要火险区
var CANDIDATE_CENTERS = [
  [122.5, 52.5],  // 大兴安岭北部
  [121.0, 50.0],  // 大兴安岭中部
  [119.5, 49.5],  // 呼伦贝尔
  [130.5, 47.5],  // 黑龙江东部
  [127.5, 42.5],  // 长白山
  [116.0, 44.0],  // 锡林郭勒
  [115.5, 41.0],  // 河北北部
  [112.0, 37.5],  // 山西
  [107.5, 33.5],  // 陕西南部
  [103.5, 35.0],  // 甘肃南部
  [101.5, 30.5],  // 川西
  [101.0, 27.5],  // 川滇交界
  [102.0, 24.5],  // 云南中部
  [101.0, 22.5],  // 云南南部
  [106.0, 26.5],  // 贵州
  [108.0, 23.5],  // 广西
  [113.5, 24.0],  // 广东北部
  [117.5, 26.0],  // 福建
  [115.0, 27.5],  // 江西
  [111.0, 31.0],  // 湖北
  [86.0, 45.0],   // 新疆北部
  [80.0, 42.0],   // 新疆西部
  [95.0, 30.0],   // 西藏东南
  [109.5, 19.2]   // 海南
];

// ---------------------------------------------------------------------------
// 0.5 自动定位测试块
//   ① 24 个候选 1° 块 → 全年（12 个月并集）火像元数 → 取最多的一块
//   ② 在这块里逐月数火像元 → 取火最多的月份
//   ③ 在这个月的这块里取第一个火像元质心，扩 15 km → 30 km 测试块
//      （这样保证测试块里一定有火，STAGE 4-7 不会空转）
// ---------------------------------------------------------------------------
var REGION = MANUAL_REGION;
var MONTH = MANUAL_MONTH;

if (AUTO_LOCATE) {
  var yearSeeds = ee.ImageCollection('MODIS/061/MCD64A1')
    .filterDate(ee.Date.fromYMD(YEAR, 1, 1), ee.Date.fromYMD(YEAR + 1, 1, 1))
    .map(function (img) {
      var qa = img.select('QA');
      return img.select('BurnDate').gt(0)
        .and(qa.bitwiseAnd(1).neq(0))
        .and(qa.bitwiseAnd(2).neq(0))
        .rename('mcd_seed')
        .toByte();
    });

  var yearSeed = yearSeeds.max();   // 全年火像元并集

  // ① 各候选块全年火像元数（客户端循环建 24 个惰性对象，一次 getInfo 全部求值）
  var boxCounts = [];
  for (var bi = 0; bi < CANDIDATE_CENTERS.length; bi++) {
    var c = CANDIDATE_CENTERS[bi];
    var box = ee.Geometry.Rectangle([c[0] - 0.5, c[1] - 0.5, c[0] + 0.5, c[1] + 0.5]);
    boxCounts.push(countPixels(yearSeed, 'mcd_seed', box));
  }
  var boxVals = ee.List(boxCounts).getInfo();
  print('各候选 1° 块 ' + YEAR + ' 年火像元数 =', boxVals);

  var bestIdx = 0;
  for (var i = 1; i < boxVals.length; i++) {
    if (boxVals[i] > boxVals[bestIdx]) bestIdx = i;
  }
  var bc = CANDIDATE_CENTERS[bestIdx];
  var bestBox = ee.Geometry.Rectangle([bc[0] - 0.5, bc[1] - 0.5, bc[0] + 0.5, bc[1] + 0.5]);
  print('火最多的候选块：中心 (' + bc[0] + ', ' + bc[1] + ')，全年火像元 ' + boxVals[bestIdx]);

  if (boxVals[bestIdx] === 0) {
    print('警告：24 个候选块在 ' + YEAR + ' 年都没有火像元，退回 MANUAL_REGION / MANUAL_MONTH。');
  } else {
    // ② 逐月
    var monthCounts = [];
    for (var mm = 1; mm <= 12; mm++) {
      monthCounts.push(countPixels(monthlyMCD(YEAR, mm).seed, 'mcd_seed', bestBox));
    }
    var monthVals = ee.List(monthCounts).getInfo();
    print(YEAR + ' 年该块逐月火像元数（1→12 月）=', monthVals);

    var bestM = 0;
    for (var j = 1; j < monthVals.length; j++) {
      if (monthVals[j] > monthVals[bestM]) bestM = j;
    }
    MONTH = bestM + 1;

    // ③ 锚定一个真实火像元
    var firePts = monthlyMCD(YEAR, MONTH).seed.selfMask().reduceToVectors({
      geometry: bestBox,
      scale: 500,
      geometryType: 'centroid',
      maxPixels: 1e9,
      tileScale: 4
    });
    var firePt = ee.Feature(firePts.first());
    REGION = firePt.geometry().buffer(15000).bounds();

    print('自动测试块：' + YEAR + '-' + MONTH + ' 月，锚定真实火像元，中心 =', firePt.geometry().coordinates());
    print('自动测试块范围 =', REGION.bounds().coordinates());
  }
}

print('=== 即将使用：YEAR =', YEAR, ' MONTH =', MONTH,
  ' 面积(km2) =', REGION.area(1).divide(1e6).format('%.1f'), '===');

Map.centerObject(REGION, 9);

// ---------------------------------------------------------------------------
// ★ CRS 修正 ★
//   GEE 用 Java GeoTools 解析 CRS，只认可"一组基础投影 + WKT 文本"，
//   所以 'EPSG:6933' 这种权威码会直接报 could not be parsed。
//   这里默认取研究区内一景 Landsat 自身的投影（UTM、米制），完全不经过字符串解析。
// ---------------------------------------------------------------------------
// CRS 自检实测：WKT 等积投影可用，且不受单条 UTM 带限制，故选为默认
var PROJECTION_MODE = 'wkt_equal_area';   // 'wkt_equal_area' | 'native_utm'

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

if (PROJECTION_MODE === 'wkt_equal_area') {
  ANALYSIS_CRS = ee.Projection(EASE_GRID2_WKT);
} else {
  ANALYSIS_CRS = ee.Image(
    ee.ImageCollection('LANDSAT/LC08/C02/T1_L2')
      .merge(ee.ImageCollection('LANDSAT/LE07/C02/T1_L2'))
      .merge(ee.ImageCollection('LANDSAT/LT05/C02/T1_L2'))
      .filterBounds(REGION)
      .first()
  ).select(0).projection();
}

// 打印投影本身就是一次自检：解析不了的话，这一行会直接报错。
print('分析用投影 =', ANALYSIS_CRS);

// ---------------------------------------------------------------------------
// STAGE 1：MCD64A1 月度影像 + QA 位 + 火像元掩膜
//   三个计数用来区分"真没火"和"QA 掩过头"
// ---------------------------------------------------------------------------
if (STAGE >= 1) {
  var m1 = monthlyMCD(YEAR, MONTH);

  var rawCount = countPixels(m1.burnDate.gt(0).rename('x').toByte(), 'x', REGION);
  var landCount = countPixels(m1.burnDate.gt(0).and(m1.isLand).rename('x').toByte(), 'x', REGION);
  var seedCount = countPixels(m1.seed, 'mcd_seed', REGION);

  if (ADD_LAYERS) {
    Map.addLayer(m1.seed.selfMask().clip(REGION), {palette: ['ff0000']}, 'S1 MCD seed', true);
  }
  print('STAGE_1_OK  原始 BurnDate>0 =', rawCount,
    ' | 陆地 =', landCount,
    ' | 陆地+有效(seed) =', seedCount);
}

// ---------------------------------------------------------------------------
// STAGE 2：原脚本写法 —— 先全球 focalMax，最后才 clip
// ---------------------------------------------------------------------------
if (STAGE >= 2) {
  var s2zone = m1.seed.unmask(0)
    .focalMax(MCD_CONTEXT_BUFFER_M, 'circle', 'meters', 1)
    .gt(0)
    .clip(REGION);

  if (ADD_LAYERS) {
    Map.addLayer(s2zone.selfMask(), {palette: ['0000ff']}, 'S2 searchZone (focal→clip 原写法)', true);
  }
  print('STAGE_2_OK  原写法 searchZone 已提交（对比 STAGE 3 的 EECU）');
}

// ---------------------------------------------------------------------------
// STAGE 3：v5 写法 —— 先 clip 到研究区+缓冲，再 focalMax
// ---------------------------------------------------------------------------
if (STAGE >= 3) {
  var s3zone = m1.seed.unmask(0)
    .clip(REGION.buffer(MCD_CONTEXT_BUFFER_M))
    .focalMax(MCD_CONTEXT_BUFFER_M, 'circle', 'meters', 1)
    .gt(0)
    .clip(REGION);

  if (ADD_LAYERS) {
    Map.addLayer(s3zone.selfMask(), {palette: ['00ff00']}, 'S3 searchZone (clip→focal v5写法)', true);
  }
  print('STAGE_3_OK  v5 写法 searchZone 已提交（与 STAGE 2 比 EECU）');
}

// ---------------------------------------------------------------------------
// STAGE 4：单月 Landsat 合成（基线窗口 + 火后窗口）+ 观测次数
// ---------------------------------------------------------------------------
var SR_SCALE = 0.0000275;
var SR_OFFSET = -0.2;

function mask57(img) {
  var qa = img.select('QA_PIXEL');
  var rad = img.select('QA_RADSAT');
  var good = qa.bitwiseAnd(1).eq(0)
    .and(qa.bitwiseAnd(2).eq(0))
    .and(qa.bitwiseAnd(8).eq(0))
    .and(qa.bitwiseAnd(16).eq(0))
    .and(qa.bitwiseAnd(32).eq(0))
    .and(qa.bitwiseAnd(128).eq(0))
    .and(rad.eq(0));
  return img.updateMask(good);
}

function mask8(img) {
  var qa = img.select('QA_PIXEL');
  var rad = img.select('QA_RADSAT');
  var good = qa.bitwiseAnd(1).eq(0)
    .and(qa.bitwiseAnd(2).eq(0))
    .and(qa.bitwiseAnd(4).eq(0))
    .and(qa.bitwiseAnd(8).eq(0))
    .and(qa.bitwiseAnd(16).eq(0))
    .and(qa.bitwiseAnd(32).eq(0))
    .and(qa.bitwiseAnd(128).eq(0))
    .and(rad.eq(0));
  return img.updateMask(good);
}

function nbr57(img) {
  var nir = img.select('SR_B4').multiply(SR_SCALE).add(SR_OFFSET);
  var swir = img.select('SR_B7').multiply(SR_SCALE).add(SR_OFFSET);
  return nir.subtract(swir).divide(nir.add(swir)).rename('NBR')
    .copyProperties(img, ['system:time_start']);
}

function nbr8(img) {
  var nir = img.select('SR_B5').multiply(SR_SCALE).add(SR_OFFSET);
  var swir = img.select('SR_B7').multiply(SR_SCALE).add(SR_OFFSET);
  return nir.subtract(swir).divide(nir.add(swir)).rename('NBR')
    .copyProperties(img, ['system:time_start']);
}

var postStart = null;
var postEnd = null;
var baseNBR = null;
var postNBR = null;
var baseObs = null;
var postObs = null;

if (STAGE >= 4) {
  postStart = ee.Date.fromYMD(YEAR, MONTH, 1).advance(1, 'month').advance(POST_GAP_DAYS, 'day');
  postEnd = postStart.advance(POST_WINDOW_DAYS, 'day');
  var baseStart = postStart.advance(-1, 'year');
  var baseEnd = postEnd.advance(-1, 'year');

  var l5b = ee.ImageCollection('LANDSAT/LT05/C02/T1_L2').filterDate(baseStart, baseEnd).filterBounds(REGION);
  var l7b = ee.ImageCollection('LANDSAT/LE07/C02/T1_L2').filterDate(baseStart, baseEnd).filterBounds(REGION);
  var l8b = ee.ImageCollection('LANDSAT/LC08/C02/T1_L2').filterDate(baseStart, baseEnd).filterBounds(REGION);
  var l5p = ee.ImageCollection('LANDSAT/LT05/C02/T1_L2').filterDate(postStart, postEnd).filterBounds(REGION);
  var l7p = ee.ImageCollection('LANDSAT/LE07/C02/T1_L2').filterDate(postStart, postEnd).filterBounds(REGION);
  var l8p = ee.ImageCollection('LANDSAT/LC08/C02/T1_L2').filterDate(postStart, postEnd).filterBounds(REGION);

  var baseColl = l5b.map(mask57).map(nbr57)
    .merge(l7b.map(mask57).map(nbr57))
    .merge(l8b.map(mask8).map(nbr8));
  var postColl = l5p.map(mask57).map(nbr57)
    .merge(l7p.map(mask57).map(nbr57))
    .merge(l8p.map(mask8).map(nbr8));

  baseNBR = baseColl.median().rename('baseline_nbr').clip(REGION);
  postNBR = postColl.median().rename('post_nbr').clip(REGION);
  baseObs = baseColl.count().rename('baseline_obs').clip(REGION);
  postObs = postColl.count().rename('post_obs').clip(REGION);

  if (ADD_LAYERS) {
    Map.addLayer(baseNBR, {min: -0.2, max: 0.8}, 'S4 baseline NBR', false);
    Map.addLayer(postNBR, {min: -0.2, max: 0.8}, 'S4 post NBR', false);
    Map.addLayer(baseObs, {min: 0, max: 6, palette: ['ffffff', '0000ff']}, 'S4 baseline obs', false);
    Map.addLayer(postObs, {min: 0, max: 6, palette: ['ffffff', 'ff00ff']}, 'S4 post obs', false);
  }
  print('STAGE_4_OK  基线窗口 L5/L7/L8 =', l5b.size(), l7b.size(), l8b.size(),
    ' | 火后窗口 =', l5p.size(), l7p.size(), l8p.size(),
    ' | 基线 =', baseStart.format('YYYY-MM-dd'), '~', baseEnd.format('YYYY-MM-dd'),
    ' | 火后 =', postStart.format('YYYY-MM-dd'), '~', postEnd.format('YYYY-MM-dd'));
}

// ---------------------------------------------------------------------------
// STAGE 5：dNBR -> 候选火烧迹地 -> 150 m 内缩核心
// ---------------------------------------------------------------------------
var dnbr = null;
var candidate = null;
var cand30 = null;

if (STAGE >= 5) {
  dnbr = baseNBR.subtract(postNBR).rename('delineation_dnbr');
  var enoughObs = baseObs.gte(MIN_OBS).and(postObs.gte(MIN_OBS));

  candidate = dnbr.gte(DNBR_THRESHOLD)
    .and(enoughObs)
    .and(s3zone)
    .unmask(0)
    .rename('burn_candidate')
    .toByte();

  cand30 = candidate.eq(1).selfMask()
    .reproject({crs: ANALYSIS_CRS, scale: LANDSAT_SCALE_M});

  var core150 = candidate.eq(1).unmask(0)
    .reproject({crs: ANALYSIS_CRS, scale: LANDSAT_SCALE_M})
    .focalMin(ERODE_DISTANCE_M, 'circle', 'meters', 1)
    .eq(1).selfMask().rename('core150');

  var candCount = ee.Number(
    candidate.selfMask().reduceRegion({
      reducer: ee.Reducer.count(),
      geometry: REGION,
      scale: LANDSAT_SCALE_M,
      crs: ANALYSIS_CRS,
      maxPixels: 1e9,
      tileScale: 4
    }).get('burn_candidate', 0)
  );

  if (ADD_LAYERS) {
    Map.addLayer(cand30, {palette: ['ff0000']}, 'S5 candidate 30m', true);
    Map.addLayer(core150, {palette: ['00ff00']}, 'S5 core150 (内缩150m)', false);
  }
  print('STAGE_5_OK  候选像元数 =', candCount, '，对应面积(ha) =',
    candCount.multiply(900).divide(10000).format('%.1f'));
}

// ---------------------------------------------------------------------------
// STAGE 6：reduceToVectors —— 原脚本参数原封不动（这是最可疑的一段）
// ---------------------------------------------------------------------------
var polys = null;

if (STAGE >= 6) {
  polys = cand30.rename('patch_label').toInt32().reduceToVectors({
    geometry: REGION,
    scale: LANDSAT_SCALE_M,
    crs: ANALYSIS_CRS,
    geometryType: 'polygon',
    eightConnected: true,
    labelProperty: 'patch_label',
    bestEffort: false,
    maxPixels: 1e13,
    tileScale: 4,
    geometryInNativeProjection: false
  });

  if (ADD_LAYERS) {
    Map.addLayer(polys.style({color: '00ffff', fillColor: '00000000', width: 2}), {},
      'S6 patches (原参数)', true);
  }
  print('STAGE_6_OK  原参数矢量化斑块数 =', polys.size());
}

// ---------------------------------------------------------------------------
// STAGE 7：逐斑块 reduceRegion 富集（前 3 个斑块）
// ---------------------------------------------------------------------------
if (STAGE >= 7) {
  var enriched = polys.limit(3).map(function (f) {
    var g = f.geometry();
    var confirmGeom = g.buffer(MCD_CONFIRM_BUFFER_M, 30);
    var area = g.area(1);

    var doyStats = ee.Dictionary(
      m1.burnDate.updateMask(m1.seed).reduceRegion({
        reducer: ee.Reducer.percentile([10, 50, 90]),
        geometry: confirmGeom,
        scale: 500,
        maxPixels: 1e7,
        tileScale: 4
      })
    );

    var dnbrStats = ee.Dictionary(
      dnbr.updateMask(candidate).reduceRegion({
        reducer: ee.Reducer.mean(),
        geometry: g,
        scale: LANDSAT_SCALE_M,
        crs: ANALYSIS_CRS,
        maxPixels: 1e8,
        tileScale: 4
      })
    );

    return f.set({
      patch_area_m2: area,
      mcd_burn_doy_p10: ee.Number(doyStats.get('BurnDate_p10', -9999)),
      mcd_burn_doy_p50: ee.Number(doyStats.get('BurnDate_p50', -9999)),
      mcd_burn_doy_p90: ee.Number(doyStats.get('BurnDate_p90', -9999)),
      delineation_dnbr_mean: ee.Number(dnbrStats.get('delineation_dnbr', -9999))
    });
  });

  print('STAGE_7_OK  逐斑块富集(前3个) =', enriched);
}

// ---------------------------------------------------------------------------
// STAGE 8：放大测试 —— 用原脚本的 3°x3° 范围重跑矢量化
//   故意让它挂：STAGE 6 通过而 STAGE 8 超时，就证实"整个 studyArea 上做
//   30 m 矢量化"是原脚本跑不动的根本原因。
// ---------------------------------------------------------------------------
if (STAGE >= 8) {
  var BIG = ee.Geometry.Rectangle([101, 29, 104, 32]);
  print('STAGE_8_开始  3°x3° 的 30 m 像元量级 =',
    BIG.area(1).divide(LANDSAT_SCALE_M * LANDSAT_SCALE_M).format('%.3e'),
    '（对比当前测试块 =', REGION.area(1).divide(LANDSAT_SCALE_M * LANDSAT_SCALE_M).format('%.3e'), '）');

  var bigPolys = cand30.rename('patch_label').toInt32().reduceToVectors({
    geometry: BIG,
    scale: LANDSAT_SCALE_M,
    crs: ANALYSIS_CRS,
    geometryType: 'polygon',
    eightConnected: true,
    labelProperty: 'patch_label',
    bestEffort: false,
    maxPixels: 1e13,
    tileScale: 4,
    geometryInNativeProjection: false
  });

  print('STAGE_8_OK  3°x3° 矢量化斑块数 =', bigPolys.size());
}

print('=== 本次 STAGE =', STAGE, ' 已提交，逐个看上面的 STAGE_n_OK ===');
