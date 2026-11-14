     
// P2 Step 1 v4
// Fire-patch registry for edge-to-interior post-fire recovery analysis
//
// SCIENTIFIC TARGET
//   Build original 30 m burn-scar geometries for later testing of:
//
//       distance-to-edge x patch scale -> post-fire vegetation recovery
//
// MAJOR CHANGES FROM v3
//   1) NO annual union before vectorization.
//      Each fire month is delineated independently.
//
//   2) Phenology-matched IMMEDIATE post-fire boundary evidence.
//      BASELINE = the same calendar window one year before the post-fire window
//      POST     = an immediate post-fire window after the anchor fire month
//      This reduces seasonal mismatch WITHOUT waiting one full year after fire.
//      That matters because a YEAR+1 post image could already contain recovery
//      and could bias the inferred boundary toward slow-recovering interiors.
//
//   3) Anchor-month event assignment.
//      A monthly Landsat polygon is retained only when the median MCD64A1
//      BurnDate inside/near that polygon belongs to that same anchor month.
//      This removes duplicate representations of fires spanning adjacent months.
//
//   4) Temporal coherence is now a HARD event-quality filter by default.
//      Components with very wide MCD BurnDate p10-p90 span are excluded from the
//      formal registry because they may merge temporally distinct fires.
//
//   5) The ORIGINAL 30 m polygon is still preserved.
//      150 m erosion is QC only and NEVER replaces the boundary.
//
// IMPORTANT DATA CONTRACT
//   - MCD64A1 = independent fire location / timing support.
//   - Landsat = 30 m scar delineation.
//   - delineation_dnbr_* = boundary evidence only.
//   - final burn severity must be recomputed later with a locked protocol.
//   - this script DOES NOT estimate vegetation recovery.
//
// FORMAL USE
//   One YEAR per run. Test first, then switch TEST_MODE = false.
//   Recommended fire years: 2001-2019 if recovery is followed through 2024.
     


     
// 1. USER PARAMETERS
     

// One fire year per run.
var YEAR = 2003;

// true  = small QC region
// false = full China
var TEST_MODE = true;

// Export switches. Keep false until visual + console QC is passed.
var CREATE_PATCH_EXPORT = false;
var CREATE_AUDIT_EXPORT = false;

// ---------------------------------------------------------------------------
// v5 新增：性能 / 调试开关
// ---------------------------------------------------------------------------

// 该月研究区内完全没有 MCD64A1 过火像元时，直接跳过这个月。
// 跳过能省掉 2 次 Landsat 合成 + 1 次 reduceToVectors，通常是最大的加速来源。
var SKIP_EMPTY_MONTHS = true;

// 是否添加重图层（12 个月候选并集、斑块边界）。浏览器卡就设 false。
var ADD_QC_LAYERS = true;

// 是否 print 12 行的月度审计表。
// 注意：print 这张表会强制把整年 12 个月全部算完，
// 这是 "Computation timed out" 的第一大来源。
var PRINT_MONTHLY_AUDIT = false;

// 是否先按面积过滤、再做昂贵的逐斑块 reduceRegion（两段式 map）。
var EARLY_AREA_FILTER = true;

// reduceToVectors 的 maxPixels。1e13 等于关掉保护，很容易 OOM。
// 这里宁可让它"明确报错"，也不要让它悄悄降分辨率（保持 bestEffort=false 的用意）。
var MAX_PIXELS_VECTOR = 1e9;

// 矢量化范围：
//   'study_area'  = 原写法：在 studyArea 整个矩形上逐 30 m 像元矢量化（安全，但很贵）
//   'mcd_support' = 只在 MCD 支撑区的 footprint 内矢量化（快得多；正式跑之前
//                   请用审计字段 candidate_pixel_count 与斑块像元总数对账）
var VECTOR_ZONE = 'study_area';

// ---------------------------------------------------------------------------
// QC 期护栏：每个月最多把多少个斑块送进"昂贵富集"（0 = 不限制）
//
// 为什么需要它：逐斑块 map 里每个斑块要做 9 次 reduceRegion，是整条管线最贵的一环。
// 2003-04 实测：895 km² 的方块就出了 989 个斑块 -> 单月近 9000 次 reduceRegion。
// 按这个密度，全中国单年会有 1e4-1e5 个斑块，逐斑块富集不可能在交互环境跑完。
//
// 建议的放开路线（每档跑一次，确认完成时间可接受再往上加）：
//   50 -> 200 -> 1000 -> 0（不限制，正式跑）
// 注意：这是按顺序截取前 N 个斑块，只为 QC，不是科学抽样。
var QC_MAX_PATCHES_PER_MONTH = 50;

// Study-period contract.
var MIN_YEAR = 2001;
var MAX_YEAR = 2019;

     
// Primary Landsat scar threshold.
// Keep 0.15 as the main operational definition.
// Formal sensitivity should rerun at 0.10 and 0.20.
     
var DNBR_THRESHOLD = 0.15;

     
// MCD64A1 only defines the fire-support/search neighborhood.
// Landsat is allowed to extend beyond the ~500 m MODIS burned pixel.
// Formal sensitivity can test 500, 1000, 1500, 2000 m.
     
var MCD_CONTEXT_BUFFER_M = 1500;

// Small tolerance for confirming a 30 m Landsat polygon against MCD64A1.
var MCD_CONFIRM_BUFFER_M = 300;

     
// PHENOLOGY-MATCHED IMMEDIATE post-fire delineation.
//
// For a fire assigned to month m in YEAR:
//   POST starts after the end of the fire month + POST_GAP_DAYS.
//   BASELINE is exactly the same calendar window shifted one year backward.
//
// Example: August fire
//   POST     ~ late Sep to late Jan
//   BASELINE ~ the same dates one year earlier
//
// This preserves seasonal comparability while keeping the post-fire evidence
// close to the disturbance, reducing circularity with later vegetation recovery.
     
var POST_GAP_DAYS = 30;
var POST_WINDOW_DAYS = 120;

// Minimum valid clear observations per pixel in each matched window.
var MIN_BASELINE_OBS = 2;
var MIN_POST_OBS = 2;

// Landsat / raster scale.
var LANDSAT_SCALE_M = 30;

// Projection used for rasterization/vectorization and area QC.
//
// v5 关键修正：
//   原写法 ANALYSIS_CRS = 'EPSG:6933' 会让 GEE 直接报
//     Projection: The CRS of a map projection could not be parsed.
//   GEE 用 Java GeoTools 解析 CRS，只认可"一组基础投影 + WKT 文本"，
//   并不是所有 EPSG 权威码都能当字符串塞进 crs= 参数。
//   Final distance-to-edge should later be computed in a local metric CRS.
//
//   因此拆成两个变量：
//     ANALYSIS_CRS      投影对象（传给 crs= 参数；值在 STUDY AREA 之后才确定）
//     ANALYSIS_CRS_NAME 字符串（只写进要素属性，不参与计算）
var ANALYSIS_CRS = null;
var ANALYSIS_CRS_NAME = '';

// 实测（gee_p2_crs_test.js 自检）：
//   字符串 'EPSG:6933'   -> 报 could not be parsed（原脚本的错因）
//   字符串 'EPSG:32647'  -> 正常
//   影像自身投影对象      -> 正常
//   WKT 等积投影对象      -> 正常（reproject 与 reduceRegion 都能吃）
// 因此默认改用 WKT 等积投影：既保留原设计"等积"的科学意图，
// 又不受单条 UTM 带的限制（全中国跨 43-53 带可用同一个 CRS）。
// 'wkt_equal_area' = 用 WKT 定义的 EASE-Grid 2.0 Global 等积投影（默认）
// 'native_utm'     = 取研究区内一景 Landsat 自身的投影（UTM、米制；单带区块可用）
var PROJECTION_MODE = 'wkt_equal_area';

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

// Registry minimum area. Keep permissive to avoid deleting the small-patch tail.
var MIN_REGISTRY_PATCH_AREA_M2 = 10000;  // 1 ha

// Interior-core QC only. Does NOT modify the exported original boundary.
var ERODE_DISTANCE_M = 150;

// Provisional later edge-analysis readiness flag only.
var MIN_EDGE_ANALYSIS_AREA_M2 = 90000;   // 9 ha ~100 30 m pixels
var MIN_EDGE_CORE_AREA_M2 = 9000;        // ~10 30 m pixels after 150 m erosion

     
// Temporal event-coherence rule.
//
// A retained monthly Landsat component must have nearby annual MCD BurnDates
// with p90-p10 <= this threshold. This removes obvious temporal mixtures.
     
var MAX_EVENT_DOY_SPAN_DAYS = 45;

// Recommended true for the formal registry.
// Set false only for auditing how many patches are rejected.
var HARD_FILTER_TEMPORAL_COHERENCE = true;

// Recommended true for the formal registry.
// A monthly candidate is retained only if annual MCD median BurnDate maps back
// to the same month that generated the Landsat candidate.
var HARD_FILTER_ANCHOR_MONTH = true;

// Export destination.
var EXPORT_FOLDER = 'GEE_exports_P2_v4';

var PATCH_EXPORT_NAME =
  'P2_fire_patch_registry_v4_' +
  YEAR +
  (TEST_MODE ? '_TEST' : '');

var AUDIT_EXPORT_NAME =
  'P2_fire_patch_audit_v4_' +
  YEAR +
  (TEST_MODE ? '_TEST' : '');


     
// 2. PARAMETER CHECKS
     

if (YEAR < MIN_YEAR || YEAR > MAX_YEAR) {
  throw new Error('YEAR must be between ' + MIN_YEAR + ' and ' + MAX_YEAR);
}

if (DNBR_THRESHOLD <= 0) {
  throw new Error('DNBR_THRESHOLD must be > 0');
}

if (POST_GAP_DAYS < 0 || POST_WINDOW_DAYS <= 0) {
  throw new Error('POST_GAP_DAYS must be >= 0 and POST_WINDOW_DAYS must be > 0');
}


     
// 3. STUDY AREA
     

var chinaBoundary = ee.FeatureCollection('FAO/GAUL/2015/level0')
  .filter(ee.Filter.eq('ADM0_NAME', 'China'));

var chinaGeometry = chinaBoundary.geometry();

// TEST_MODE 的 QC 区块。
//
// v5：这个方块由 gee_p2_debug_stages_v3.js 自动定位得到，2003 年实测：
//   24 个候选 1° 块里火像元最多的是"黑龙江东部"中心 (130.5, 47.5)，全年 1562 个；
//   该块逐月火像元 = [0,5,456,533,13,0,0,0,0,0,5,0] -> 火最多的月份是 4 月；
//   再锚定一个真实火像元 (130.83, 47.87)，取 ±0.25° -> 约 0.5° x 0.5°。
// 原来的川西块 (101.5,29.5)-(101.8,29.8) 在 2003-04 一个有火像元都没有，
// TEST_MODE 跑出来会是空的，不适合做 QC。
//
// 换 YEAR 时请重新定位（不同年份火区不同）。
// 注意：原脚本的 3° 块在 reduceToVectors(scale=30, bestEffort=false) 下
// 约 1.1e8 像元/月，交互运行极易超时，这里不再默认启用。
var testRegion = ee.Geometry.Rectangle([130.58, 47.62, 131.08, 48.12]);
// var testRegion = ee.Geometry.Rectangle([101, 29, 104, 32]);   // 原 3° 区块

var studyArea = TEST_MODE ? testRegion : chinaGeometry;

// v5：分析投影必须在 studyArea 之后才能确定（要拿它去筛 Landsat 影像）。
if (PROJECTION_MODE === 'wkt_equal_area') {
  ANALYSIS_CRS = ee.Projection(EASE_GRID2_WKT);
  ANALYSIS_CRS_NAME = 'EASE-Grid 2.0 Global (WKT, equal-area, meters)';
} else {
  // 取研究区内一景 Landsat 的自带投影：UTM、米制，且完全不经过 CRS 字符串解析
  var projRef = ee.Image(
    ee.ImageCollection('LANDSAT/LC08/C02/T1_L2')
      .merge(ee.ImageCollection('LANDSAT/LE07/C02/T1_L2'))
      .merge(ee.ImageCollection('LANDSAT/LT05/C02/T1_L2'))
      .filterBounds(studyArea)
      .first()
  );
  ANALYSIS_CRS = projRef.select(0).projection();
  ANALYSIS_CRS_NAME = 'native Landsat UTM (metric)';
}


     
// 4. INPUT COLLECTIONS
     

var mcd64 = ee.ImageCollection('MODIS/061/MCD64A1');

var landsat5 = ee.ImageCollection('LANDSAT/LT05/C02/T1_L2');
var landsat7 = ee.ImageCollection('LANDSAT/LE07/C02/T1_L2');
var landsat8 = ee.ImageCollection('LANDSAT/LC08/C02/T1_L2');


     
// 5. DATE HELPERS
     

function makeDate(year, month, day) {
  var mm = month < 10 ? '0' + month : '' + month;
  var dd = day < 10 ? '0' + day : '' + day;
  return ee.Date(year + '-' + mm + '-' + dd);
}

function getPhenologyMatchedWindows(year, month) {
  var fireMonthStart = makeDate(year, month, 1);
  var fireMonthEnd = fireMonthStart.advance(1, 'month');

  // Immediate post-fire observation window.
  var postStart = fireMonthEnd.advance(POST_GAP_DAYS, 'day');
  var postEnd = postStart.advance(POST_WINDOW_DAYS, 'day');

  // Exact same calendar period one year earlier, guaranteed pre-fire.
  var baselineStart = postStart.advance(-1, 'year');
  var baselineEnd = postEnd.advance(-1, 'year');

  return {
    fireMonthStart: fireMonthStart,
    fireMonthEnd: fireMonthEnd,
    baselineStart: baselineStart,
    baselineEnd: baselineEnd,
    postStart: postStart,
    postEnd: postEnd
  };
}


     
// 6. GENERIC QA HELPERS
     

function bitIsZero(qa, bit) {
  return qa.bitwiseAnd(1 << bit).eq(0);
}

function bitIsOne(qa, bit) {
  return qa.bitwiseAnd(1 << bit).neq(0);
}


     
// 7. LANDSAT QA
     

// Landsat 5 / 7 Collection 2 Level 2 QA_PIXEL:
// bit 0 fill
// bit 1 dilated cloud
// bit 3 cloud
// bit 4 cloud shadow
// bit 5 snow
// bit 7 water
function maskL57(image) {
  var qa = image.select('QA_PIXEL');
  var rad = image.select('QA_RADSAT');

  var good = bitIsZero(qa, 0)
    .and(bitIsZero(qa, 1))
    .and(bitIsZero(qa, 3))
    .and(bitIsZero(qa, 4))
    .and(bitIsZero(qa, 5))
    .and(bitIsZero(qa, 7))
    .and(rad.eq(0));

  return image.updateMask(good);
}

// Landsat 8 additionally masks cirrus bit 2.
function maskL8(image) {
  var qa = image.select('QA_PIXEL');
  var rad = image.select('QA_RADSAT');

  var good = bitIsZero(qa, 0)
    .and(bitIsZero(qa, 1))
    .and(bitIsZero(qa, 2))
    .and(bitIsZero(qa, 3))
    .and(bitIsZero(qa, 4))
    .and(bitIsZero(qa, 5))
    .and(bitIsZero(qa, 7))
    .and(rad.eq(0));

  return image.updateMask(good);
}


     
// 8. LANDSAT NBR
     

var SR_SCALE = 0.0000275;
var SR_OFFSET = -0.2;

function computeNBR_L57(image) {
  var nir = image.select('SR_B4').multiply(SR_SCALE).add(SR_OFFSET);
  var swir2 = image.select('SR_B7').multiply(SR_SCALE).add(SR_OFFSET);

  return nir.subtract(swir2)
    .divide(nir.add(swir2))
    .rename('NBR')
    .copyProperties(image, ['system:time_start', 'SPACECRAFT_ID']);
}

function computeNBR_L8(image) {
  var nir = image.select('SR_B5').multiply(SR_SCALE).add(SR_OFFSET);
  var swir2 = image.select('SR_B7').multiply(SR_SCALE).add(SR_OFFSET);

  return nir.subtract(swir2)
    .divide(nir.add(swir2))
    .rename('NBR')
    .copyProperties(image, ['system:time_start', 'SPACECRAFT_ID']);
}


     
// 9. BUILD LANDSAT NBR COMPOSITE
     

function getNBRComposite(startDate, endDate, region) {
  var l5 = landsat5
    .filterDate(startDate, endDate)
    .filterBounds(region)
    .map(maskL57)
    .map(computeNBR_L57);

  var l7 = landsat7
    .filterDate(startDate, endDate)
    .filterBounds(region)
    .map(maskL57)
    .map(computeNBR_L57);

  var l8 = landsat8
    .filterDate(startDate, endDate)
    .filterBounds(region)
    .map(maskL8)
    .map(computeNBR_L8);

  var merged = l5.merge(l7).merge(l8);

  var nbr = merged
    .median()
    .rename('NBR')
    .clip(region);

  var obs = merged
    .count()
    .rename('obs_count')
    .clip(region);

  return {
    nbr: nbr,
    obs: obs,
    sceneSize: merged.size(),
    l5Size: l5.size(),
    l7Size: l7.size(),
    l8Size: l8.size()
  };
}


     
// 10. MCD64A1 MONTHLY FIRE INFORMATION
     

function getMCDMonthInfo(year, month) {
  var start = makeDate(year, month, 1);
  var end = start.advance(1, 'month');

  var monthly = mcd64.filterDate(start, end);
  var image = ee.Image(monthly.first());

  var burnDate = image.select('BurnDate');
  var uncertainty = image.select('Uncertainty');
  var qa = image.select('QA');

  var qaLand = bitIsOne(qa, 0);
  var qaValid = bitIsOne(qa, 1);
  var qaShortened = bitIsOne(qa, 2);

  var seed = burnDate
    .gt(0)
    .and(qaLand)
    .and(qaValid)
    .rename('mcd_seed')
    .toByte();

  var burnDoy = burnDate
    .updateMask(seed)
    .rename('mcd_burn_doy')
    .toInt16();

  var burnUncertainty = uncertainty
    .updateMask(seed)
    .rename('mcd_uncertainty');

  var shortened = qaShortened
    .updateMask(seed)
    .rename('mcd_shortened')
    .toByte();

  return {
    imageCount: monthly.size(),
    seed: seed,
    burnDoy: burnDoy,
    uncertainty: burnUncertainty,
    shortened: shortened
  };
}


     
// 11. BUILD ANNUAL MCD SUPPORT FIRST
//
// This is used ONLY for event confirmation and timing diagnostics.
// It does NOT define the final 30 m polygon.
     

var annualMCDSeed = null;
var annualBurnDoy = null;
var annualUncertainty = null;
var annualShortened = null;
var monthlyMCDInfo = [];

for (var m0 = 1; m0 <= 12; m0++) {
  var info0 = getMCDMonthInfo(YEAR, m0);
  monthlyMCDInfo.push(info0);

  if (annualMCDSeed === null) {
    annualMCDSeed = info0.seed.unmask(0).rename('mcd_seed');
    annualBurnDoy = info0.burnDoy.unmask(0).rename('mcd_burn_doy');
    annualUncertainty = info0.uncertainty.unmask(0).rename('mcd_uncertainty');
    annualShortened = info0.shortened.unmask(0).rename('mcd_shortened');
  } else {
    annualMCDSeed = annualMCDSeed
      .or(info0.seed.unmask(0))
      .rename('mcd_seed');

    annualBurnDoy = annualBurnDoy
      .max(info0.burnDoy.unmask(0))
      .rename('mcd_burn_doy');

    annualUncertainty = annualUncertainty
      .max(info0.uncertainty.unmask(0))
      .rename('mcd_uncertainty');

    annualShortened = annualShortened
      .max(info0.shortened.unmask(0))
      .rename('mcd_shortened');
  }
}

annualBurnDoy = annualBurnDoy.updateMask(annualMCDSeed);
annualUncertainty = annualUncertainty.updateMask(annualMCDSeed);
annualShortened = annualShortened.updateMask(annualMCDSeed);


     
// 12. HELPER: BUILD A STABLE-ISH PATCH ID
     

function addPatchId(feature, anchorMonth) {
  var geom = feature.geometry();
  var area = ee.Number(feature.get('patch_area_m2'));
  var centroid = geom.centroid(1);
  var coords = centroid.coordinates();

  var lon = ee.Number(coords.get(0));
  var lat = ee.Number(coords.get(1));

  // v5：服务端只负责"数字 -> 整数文本"，且统一用 %.0f。
  // 原来的 %d / %02d / %04d 对 double 有触发 Java Formatter 异常的风险
  // （GEE 的 Number.format 遵循 Java Formatter 语义，%d 只接受整数类型）；
  // 而 YEAR / month 本来就是本地 JS 数字，直接拼字符串最稳。
  var lonKey = lon.multiply(100000).round().format('%.0f');
  var latKey = lat.multiply(100000).round().format('%.0f');
  var areaKey = area.round().format('%.0f');
  var monthKey = anchorMonth < 10 ? '0' + anchorMonth : '' + anchorMonth;

  var patchId = ee.String('P')
    .cat('' + YEAR)
    .cat('_M')
    .cat(monthKey)
    .cat('_')
    .cat(lonKey)
    .cat('_')
    .cat(latKey)
    .cat('_')
    .cat(areaKey);

  return feature.set({
    patch_id: patchId,
    centroid_lon: lon,
    centroid_lat: lat
  });
}


     
// 13. MONTH-BY-MONTH EVENT DELINEATION
//
// IMPORTANT:
//   We DO NOT create an annual Landsat union before vectorization.
//   Every month is delineated independently.
//
// De-duplication across neighboring months is handled by the anchor-month rule:
//   retain a monthly polygon only if the annual MCD median BurnDate associated
//   with that polygon maps back to the same month.
     

var allFinalPatches = ee.FeatureCollection([]);
var allAuditRows = [];

// Optional monthly candidate layers for visual QC.
var qcCandidateImages = [];

for (var month = 1; month <= 12; month++) {

  // ------------------------------------------------------------------------
  // 13.1 Monthly MCD support
  // ------------------------------------------------------------------------

  var fireMonthStart = makeDate(YEAR, month, 1);
  var fireMonthEnd = fireMonthStart.advance(1, 'month');

  var mcdInfo = monthlyMCDInfo[month - 1];
  var mcdSeed = mcdInfo.seed;

  // v5：先算清"这个月研究区内到底有没有 MCD 过火像元"，没有就整月跳过。
  // 这一步用 getInfo() 做客户端阻塞判断，换来的加速远超这点开销：
  // 空月份可以直接省掉 2 次 Landsat 合成 + 1 次 reduceToVectors。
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
    print('月份 ' + month + '：研究区内无 MCD 过火像元，整月跳过。');
    allAuditRows.push(
      ee.Feature(null, {
        year: YEAR,
        fire_month: month,
        mcd_seed_pixel_count: 0,
        skipped_empty_month: true
      })
    );
    continue;
  }

  // Use current month +/- one neighboring month as event-support context.
  // This lets a real fire crossing a month boundary be delineated as one scar,
  // while the later anchor-month + DOY-span rules still prevent an annual union.
  var eventSupportSeed = mcdSeed.unmask(0);
  if (month > 1) {
    eventSupportSeed = eventSupportSeed.or(
      monthlyMCDInfo[month - 2].seed.unmask(0)
    );
  }
  if (month < 12) {
    eventSupportSeed = eventSupportSeed.or(
      monthlyMCDInfo[month].seed.unmask(0)
    );
  }
  eventSupportSeed = eventSupportSeed.rename('mcd_event_support_seed');

  // MCD only defines the local search domain.
  //
  // v5 性能修正：先 clip 再 focalMax。
  // 原写法是"先在全球 MCD64A1 上做形态学膨胀，最后才 clip"。
  // GEE 不会把 clip 下推到 focal 之前，而 MCD64A1 是全球 500 m 影像，
  // 于是每个月都在整幅全球影像上做 1500 m 半径的 focalMax —— 算力爆炸的主因之一。
  var searchZone = eventSupportSeed
    .clip(studyArea.buffer(MCD_CONTEXT_BUFFER_M))
    .focalMax(MCD_CONTEXT_BUFFER_M, 'circle', 'meters', 1)
    .gt(0)
    .clip(studyArea);

  // ------------------------------------------------------------------------
  // 13.2 Phenology-matched Landsat windows
  // ------------------------------------------------------------------------

  var win = getPhenologyMatchedWindows(YEAR, month);

  var baseline = getNBRComposite(win.baselineStart, win.baselineEnd, studyArea);
  var post = getNBRComposite(win.postStart, win.postEnd, studyArea);

  // Positive dNBR-like anomaly = loss relative to the same seasonal window
  // one year earlier. This is immediate post-fire evidence with phenology matched.
  var dNBR = baseline.nbr
    .subtract(post.nbr)
    .rename('delineation_dnbr');

  var enoughObservations = baseline.obs
    .gte(MIN_BASELINE_OBS)
    .and(post.obs.gte(MIN_POST_OBS));

  // ------------------------------------------------------------------------
  // 13.3 Monthly 30 m scar candidate
  // ------------------------------------------------------------------------

  var candidate = dNBR
    .gte(DNBR_THRESHOLD)
    .and(enoughObservations)
    .and(searchZone)
    .unmask(0)
    .rename('burn_candidate')
    .toByte();

  var candidate30 = candidate
    .eq(1)
    .selfMask()
    .reproject({
      crs: ANALYSIS_CRS,
      scale: LANDSAT_SCALE_M
    });

  // v5：区内候选像元总数。用来和"各斑块像元总数"对账，
  // 特别是 VECTOR_ZONE='mcd_support' 时确认没有把小火斑悄悄漏掉。
  // 它是惰性的：只有打印/导出月度审计表时才会真正计算。
  var candidatePixelCount = ee.Number(
    candidate.selfMask().reduceRegion({
      reducer: ee.Reducer.count(),
      geometry: studyArea,
      scale: LANDSAT_SCALE_M,
      crs: ANALYSIS_CRS,
      maxPixels: 1e9,
      tileScale: 4
    }).get('burn_candidate', 0)
  );

  // v5：注意！要进 ImageCollection 做并集(max) 的影像必须用**同一个波段名**，
  // 否则会报：
  //   Expected a homogeneous image collection, but an image with incompatible
  //   bands was encountered: First image type: 1 bands ([candidate_m02]).
  // 原脚本给每个月起了 candidate_m02 / candidate_m03 ... 的名字，正好踩这个坑。
  // 想单独看某个月，在 Map.addLayer 的时候再 rename 即可。
  qcCandidateImages.push(candidate30.rename('candidate'));

  // Boundary-evidence rasters for patch summaries.
  var dnbrEvidence = dNBR.updateMask(candidate);
  var baselineObsEvidence = baseline.obs.updateMask(candidate).rename('baseline_obs');
  var postObsEvidence = post.obs.updateMask(candidate).rename('post_obs');

  // 150 m core QC FOR THIS MONTH ONLY.
  var candidateBinary30 = candidate
    .eq(1)
    .unmask(0)
    .reproject({
      crs: ANALYSIS_CRS,
      scale: LANDSAT_SCALE_M
    });

  var core150Mask = candidateBinary30
    .focalMin(ERODE_DISTANCE_M, 'circle', 'meters', 1)
    .eq(1)
    .selfMask()
    .rename('core150');

  // ------------------------------------------------------------------------
  // 13.4 Vectorize MONTHLY candidate, not annual union
  // ------------------------------------------------------------------------

  // v5：矢量化范围。
  // 原写法 geometry: studyArea 会在整个矩形上按 30 m 逐像元扫描做矢量化，
  // 无论里面有没有火。TEST_MODE 是 3°（约 1.1e8 像元/月），
  // 正式模式全中国约 1e10 像元/月 —— 这个量级在任何交互环境里都跑不动。
  var vectorZone = (VECTOR_ZONE === 'mcd_support')
    ? searchZone.selfMask().geometry(100, ANALYSIS_CRS)
    : studyArea;

  var rawMonthlyPatches = candidate30
    .rename('patch_label')
    .toInt32()
    .reduceToVectors({
      geometry: vectorZone,
      scale: LANDSAT_SCALE_M,
      crs: ANALYSIS_CRS,
      geometryType: 'polygon',
      eightConnected: true,
      labelProperty: 'patch_label',
      // 保持 false：宁可让它明确报错，也不要像 bestEffort=true 那样悄悄降分辨率
      bestEffort: false,
      maxPixels: MAX_PIXELS_VECTOR,
      tileScale: 4,
      geometryInNativeProjection: false
    });

  // ------------------------------------------------------------------------
  // 13.5 Enrich monthly polygons
  // ------------------------------------------------------------------------

  // v5：两段式 map。
  // 第一段只算几何属性（area / perimeter，几乎免费），并立刻按面积门槛过滤；
  // 第二段才对留下的斑块做那些昂贵的逐斑块 reduceRegion。
  // 原写法把面积过滤放在全部 reduceRegion 之后，等于给 1 ha 以下的碎斑块
  // 也逐个做了 8 次 reduceRegion —— 算力被浪费掉的主因。
  var geomProps = rawMonthlyPatches.map(function(feature) {
    var geom = feature.geometry();
    var area = geom.area(1);
    var perimeter = geom.perimeter(1);

    return feature.set({
      patch_area_m2: area,
      patch_perimeter_m: perimeter,
      compactness_4piA_P2: ee.Number(4 * Math.PI)
        .multiply(area)
        .divide(ee.Number(perimeter).pow(2)),
      shape_index_P2_4piA: ee.Number(perimeter)
        .pow(2)
        .divide(ee.Number(area).multiply(4 * Math.PI))
    });
  });

  // 过 1 ha 面积门槛后的完整集合（审计对照用，不封顶）
  var areaFilteredAll = EARLY_AREA_FILTER
    ? geomProps.filter(ee.Filter.gte('patch_area_m2', MIN_REGISTRY_PATCH_AREA_M2))
    : geomProps;

  // v5 QC 护栏：只把前 N 个斑块送进昂贵富集（0 = 不封顶）。
  // 注意 afterMcd / afterAnchor / finalMonthly 都是从这个封顶后的集合算出来的，
  // 因此它们的计数 <= QC_MAX_PATCHES_PER_MONTH；完整数量看审计字段
  // after_area_filter_all。
  var areaFiltered = areaFilteredAll;
  if (QC_MAX_PATCHES_PER_MONTH > 0) {
    print('月份 ' + month + '：QC 护栏生效，只富集前 ' + QC_MAX_PATCHES_PER_MONTH +
      ' 个斑块（完整数量见审计字段 after_area_filter_all）。');
    areaFiltered = areaFilteredAll.limit(QC_MAX_PATCHES_PER_MONTH);
  }

  var enrichedMonthly = areaFiltered.map(function(feature) {
    var geom = feature.geometry();

    // 面积/周长/形状指标已在第一段算好并保留在属性里
    var area = ee.Number(feature.get('patch_area_m2'));

    // MCD confirmation geometry.
    var confirmGeom = geom.buffer(MCD_CONFIRM_BUFFER_M, 30);

    // MCD burned-pixel count.
    var seedCountDict = annualMCDSeed
      .selfMask()
      .reduceRegion({
        reducer: ee.Reducer.count(),
        geometry: confirmGeom,
        scale: 500,
        maxPixels: 1e7,
        tileScale: 4
      });

    var seedCount = ee.Number(
      ee.Dictionary(seedCountDict).get('mcd_seed', 0)
    );

    // Current anchor-month MCD support inside/near the polygon.
    var anchorSeedCountDict = mcdSeed
      .selfMask()
      .reduceRegion({
        reducer: ee.Reducer.count(),
        geometry: confirmGeom,
        scale: 500,
        maxPixels: 1e7,
        tileScale: 4
      });

    var anchorSeedCount = ee.Number(
      ee.Dictionary(anchorSeedCountDict).get('mcd_seed', 0)
    );

    // MCD BurnDate p10 / p50 / p90.
    var doyStats = ee.Dictionary(
      annualBurnDoy.reduceRegion({
        reducer: ee.Reducer.percentile([10, 50, 90]),
        geometry: confirmGeom,
        scale: 500,
        maxPixels: 1e7,
        tileScale: 4
      })
    );

    var doyP10 = ee.Number(doyStats.get('mcd_burn_doy_p10', -9999));
    var doyP50 = ee.Number(doyStats.get('mcd_burn_doy_p50', -9999));
    var doyP90 = ee.Number(doyStats.get('mcd_burn_doy_p90', -9999));

    var doySpan = ee.Number(
      ee.Algorithms.If(
        seedCount.gt(0),
        doyP90.subtract(doyP10),
        -9999
      )
    );

    // Convert annual median DOY to month.
    var yearStart = makeDate(YEAR, 1, 1);

    var medianMcdMonth = ee.Number(
      ee.Algorithms.If(
        seedCount.gt(0),
        yearStart
          .advance(doyP50.subtract(1), 'day')
          .get('month'),
        -9999
      )
    );

    var anchorMonthMatch = seedCount.gt(0)
      .and(anchorSeedCount.gt(0))
      .and(medianMcdMonth.eq(month));

    // Temporal coherence.
    var temporalCoherent = seedCount.gt(0)
      .and(doySpan.gte(0))
      .and(doySpan.lte(MAX_EVENT_DOY_SPAN_DAYS));

    // MCD uncertainty.
    var uncertaintyDict = annualUncertainty.reduceRegion({
      reducer: ee.Reducer.median(),
      geometry: confirmGeom,
      scale: 500,
      maxPixels: 1e7,
      tileScale: 4
    });

    var uncertaintyMedian = ee.Number(
      ee.Dictionary(uncertaintyDict).get('mcd_uncertainty', -9999)
    );

    // Fraction of MCD fire pixels with shortened mapping-period QA.
    var shortenedDict = annualShortened.reduceRegion({
      reducer: ee.Reducer.mean(),
      geometry: confirmGeom,
      scale: 500,
      maxPixels: 1e7,
      tileScale: 4
    });

    var shortenedFraction = ee.Number(
      ee.Dictionary(shortenedDict).get('mcd_shortened', -9999)
    );

    // Delineation dNBR evidence.
    var dnbrStats = ee.Dictionary(
      dnbrEvidence.reduceRegion({
        reducer: ee.Reducer.mean().combine({
          reducer2: ee.Reducer.max(),
          sharedInputs: true
        }),
        geometry: geom,
        scale: LANDSAT_SCALE_M,
        crs: ANALYSIS_CRS,
        maxPixels: 1e8,
        tileScale: 4
      })
    );

    var delineationDnbrMean = ee.Number(
      dnbrStats.get('delineation_dnbr_mean', -9999)
    );

    var delineationDnbrMax = ee.Number(
      dnbrStats.get('delineation_dnbr_max', -9999)
    );

    // Observation diagnostics.
    var baselineObsDict = baselineObsEvidence.reduceRegion({
      reducer: ee.Reducer.mean(),
      geometry: geom,
      scale: LANDSAT_SCALE_M,
      crs: ANALYSIS_CRS,
      maxPixels: 1e8,
      tileScale: 4
    });

    var postObsDict = postObsEvidence.reduceRegion({
      reducer: ee.Reducer.mean(),
      geometry: geom,
      scale: LANDSAT_SCALE_M,
      crs: ANALYSIS_CRS,
      maxPixels: 1e8,
      tileScale: 4
    });

    var baselineObsMean = ee.Number(
      ee.Dictionary(baselineObsDict).get('baseline_obs', -9999)
    );

    var postObsMean = ee.Number(
      ee.Dictionary(postObsDict).get('post_obs', -9999)
    );

    // 150 m interior-core QC.
    var coreCountDict = core150Mask
      .unmask(0)
      .reduceRegion({
        reducer: ee.Reducer.sum(),
        geometry: geom,
        scale: LANDSAT_SCALE_M,
        crs: ANALYSIS_CRS,
        maxPixels: 1e8,
        tileScale: 4
      });

    var corePixelCount = ee.Number(
      ee.Dictionary(coreCountDict).get('core150', 0)
    );

    var coreAreaM2 = corePixelCount
      .multiply(LANDSAT_SCALE_M * LANDSAT_SCALE_M);

    var coreFraction = coreAreaM2.divide(area);
    var hasCore150 = coreAreaM2.gt(0);

    // Provisional edge-analysis readiness flag only.
    var edgeAnalysisReady = ee.Number(area)
      .gte(MIN_EDGE_ANALYSIS_AREA_M2)
      .and(coreAreaM2.gte(MIN_EDGE_CORE_AREA_M2))
      .and(temporalCoherent)
      .and(anchorMonthMatch);

    var out = feature.set({
      fire_year: YEAR,
      candidate_anchor_month: month,
      mcd_median_month: medianMcdMonth,
      anchor_month_match: anchorMonthMatch,

      event_assignment: 'monthly_Landsat_candidate__MCD_median_month_anchor',
      fire_source: 'MCD64A1_support__Landsat_pheno_matched_dNBR_refined',

      // patch_area_m2 / patch_perimeter_m / 形状指标已在第一段写入，这里不重复
      patch_area_ha: ee.Number(area).divide(10000),

      mcd_seed_count: seedCount,
      anchor_mcd_seed_count: anchorSeedCount,
      mcd_burn_doy_p10: doyP10,
      mcd_burn_doy_p50: doyP50,
      mcd_burn_doy_p90: doyP90,
      mcd_doy_span_p90_p10: doySpan,
      max_allowed_doy_span_days: MAX_EVENT_DOY_SPAN_DAYS,
      mcd_uncertainty_median: uncertaintyMedian,
      mcd_shortened_fraction: shortenedFraction,

      temporal_coherent: temporalCoherent,

      delineation_method: 'same_season_baseline_vs_immediate_postfire',
      delineation_dnbr_threshold: DNBR_THRESHOLD,
      delineation_dnbr_mean: delineationDnbrMean,
      delineation_dnbr_max: delineationDnbrMax,
      delineation_baseline_obs_mean: baselineObsMean,
      delineation_post_obs_mean: postObsMean,
      post_gap_days: POST_GAP_DAYS,
      post_window_days: POST_WINDOW_DAYS,

      mcd_context_buffer_m: MCD_CONTEXT_BUFFER_M,
      mcd_confirm_buffer_m: MCD_CONFIRM_BUFFER_M,

      erode_qc_distance_m: ERODE_DISTANCE_M,
      core150_pixel_count: corePixelCount,
      core150_area_m2: coreAreaM2,
      core150_fraction: coreFraction,
      has_core150: hasCore150,
      edge_analysis_ready: edgeAnalysisReady,

      registry_min_area_m2: MIN_REGISTRY_PATCH_AREA_M2,
      // v5：属性必须是字符串，不能塞投影对象
      analysis_crs: ANALYSIS_CRS_NAME,
      analysis_scale_m: LANDSAT_SCALE_M
    });

    return addPatchId(out, month);
  });

  // ------------------------------------------------------------------------
  // 13.6 Formal filters
  // ------------------------------------------------------------------------

  // v5：EARLY_AREA_FILTER=true 时面积门槛已经在 map 之前下推，
  // 这里保留变量只是为了让审计字段 after_area_filter 维持原有语义。
  var afterArea = EARLY_AREA_FILTER
    ? enrichedMonthly
    : enrichedMonthly.filter(
        ee.Filter.gte('patch_area_m2', MIN_REGISTRY_PATCH_AREA_M2)
      );

  var afterMcd = afterArea
    .filter(ee.Filter.gt('mcd_seed_count', 0))
    .filter(ee.Filter.gt('anchor_mcd_seed_count', 0));

  // v5：anchor_month_match / temporal_coherent 是用 ee.Number.gt / .and 算出来的
  // 0/1（Number，不是 boolean）。过滤时必须拿数字比，不能拿 true/false 比：
  // 拿 boolean 比会"静默地一个斑块都留不下"，不报错，但结果全空。
  var afterAnchor = HARD_FILTER_ANCHOR_MONTH
    ? afterMcd.filter(ee.Filter.eq('anchor_month_match', 1))
    : afterMcd;

  var finalMonthly = HARD_FILTER_TEMPORAL_COHERENCE
    ? afterAnchor.filter(ee.Filter.eq('temporal_coherent', 1))
    : afterAnchor;

  allFinalPatches = allFinalPatches.merge(finalMonthly);

  // ------------------------------------------------------------------------
  // 13.7 Monthly audit row
  // ------------------------------------------------------------------------

  // v5：这个计数在循环开头已经用 monthSeedCount 算过了，不再重复一次 reduceRegion。
  var seedCountMonth = monthSeedCount;

  allAuditRows.push(
    ee.Feature(null, {
      year: YEAR,
      fire_month: month,
      fire_month_start: fireMonthStart.format('YYYY-MM-dd'),
      fire_month_end: fireMonthEnd.format('YYYY-MM-dd'),

      baseline_start: win.baselineStart.format('YYYY-MM-dd'),
      baseline_end: win.baselineEnd.format('YYYY-MM-dd'),
      post_start: win.postStart.format('YYYY-MM-dd'),
      post_end: win.postEnd.format('YYYY-MM-dd'),

      mcd_image_count: mcdInfo.imageCount,
      mcd_seed_pixel_count: seedCountMonth,
      candidate_pixel_count: candidatePixelCount,

      baseline_landsat_scene_count: baseline.sceneSize,
      baseline_l5_scene_count: baseline.l5Size,
      baseline_l7_scene_count: baseline.l7Size,
      baseline_l8_scene_count: baseline.l8Size,

      post_landsat_scene_count: post.sceneSize,
      post_l5_scene_count: post.l5Size,
      post_l7_scene_count: post.l7Size,
      post_l8_scene_count: post.l8Size,

      raw_monthly_components: rawMonthlyPatches.size(),
      after_area_filter_all: areaFilteredAll.size(),
      after_area_filter: afterArea.size(),
      after_mcd_confirmation: afterMcd.size(),
      after_anchor_month_filter: afterAnchor.size(),
      final_monthly_patch_count: finalMonthly.size(),

      dnbr_threshold: DNBR_THRESHOLD,
      post_gap_days: POST_GAP_DAYS,
      post_window_days: POST_WINDOW_DAYS,
      max_event_doy_span_days: MAX_EVENT_DOY_SPAN_DAYS,
      hard_filter_anchor_month: HARD_FILTER_ANCHOR_MONTH,
      hard_filter_temporal_coherence: HARD_FILTER_TEMPORAL_COHERENCE
    })
  );

  // v5：每月一行进度（只印已经算好的标量，不触发额外计算）。
  // 整年超时时，这行能立刻告诉你卡在哪个月。
  print('月份完成：' + month + ' | 区内 MCD 火像元 ' + monthSeedCount);
}


     
// 14. FINAL YEARLY COLLECTION + YEAR-LEVEL FLAGS
     

var finalPatches = allFinalPatches;
var monthlyAudit = ee.FeatureCollection(allAuditRows);

var finalPatchCount = finalPatches.size();

var edgeReadyCount = finalPatches
  .filter(ee.Filter.eq('edge_analysis_ready', 1))
  .size();

var noCoreCount = finalPatches
  .filter(ee.Filter.eq('has_core150', 0))
  .size();

// NOTE:
// We intentionally do NOT hard-filter has_core150 or edge_analysis_ready here.
// Doing so would preferentially remove small, narrow, and irregular patches and
// would bias the later patch-size interaction analysis.


     
// 15. CONSOLE AUDIT
     

print('============================================================');
print('P2 STEP 1 V4 - CONFIG');
print('============================================================');
print('YEAR', YEAR);
print('TEST_MODE', TEST_MODE);
print('Study area', studyArea);
print('dNBR threshold', DNBR_THRESHOLD);
print('Post-fire gap days', POST_GAP_DAYS);
print('Post-fire window days', POST_WINDOW_DAYS);
print('MCD context buffer m', MCD_CONTEXT_BUFFER_M);
print('MCD confirmation buffer m', MCD_CONFIRM_BUFFER_M);
print('Max event DOY p90-p10 span', MAX_EVENT_DOY_SPAN_DAYS);
print('Hard anchor-month filter', HARD_FILTER_ANCHOR_MONTH);
print('Hard temporal-coherence filter', HARD_FILTER_TEMPORAL_COHERENCE);

print('============================================================');
print('MONTHLY AUDIT');
print('============================================================');
if (PRINT_MONTHLY_AUDIT) {
  print(monthlyAudit);
  // 12 行表的列结构不一致（跳过的月份只有 4 个字段），Code Editor 只显示得出
  // 那几列。这里单独把"有火的月份"打出来，它的列结构是完整的。
  print('仅有效月份（列结构完整）：',
    monthlyAudit.filter(ee.Filter.gt('mcd_seed_pixel_count', 0)));
} else {
  print('月度审计表被跳过（PRINT_MONTHLY_AUDIT=false）。'
    + '原因：print 这张表会强制把整年 12 个月的计算全部跑完，'
    + '是 Computation timed out 的第一大来源。确认管线跑通后再打开。');
}

print('============================================================');
print('FINAL PATCH AUDIT');
print('============================================================');
print('Final event patches', finalPatchCount);
print('Edge-analysis-ready patches', edgeReadyCount);
print('Final patches without a 150 m core', noCoreCount);
print('First 10 final patches', finalPatches.limit(10));


     
// 16. MAP QC
     

Map.centerObject(studyArea, TEST_MODE ? 7 : 4);

Map.addLayer(
  annualMCDSeed.selfMask(),
  {palette: ['0000ff']},
  'Annual MCD64A1 fire support',
  false
);

// Show all monthly candidates together ONLY FOR VISUAL QC.
// This visual union is NOT used to construct the final polygons.
//
// v5：这一层会把 12 个月的 Landsat 合成全部重算一遍，是浏览器端最容易
// 报 "Layer error: Computation timed out" 的地方，所以加了开关。
if (ADD_QC_LAYERS) {
  var qcCandidateUnion = ee.ImageCollection.fromImages(qcCandidateImages)
    .max()
    .selfMask();

  Map.addLayer(
    qcCandidateUnion,
    {palette: ['ff0000']},
    'Monthly Landsat candidates - visual union only',
    true
  );

  if (TEST_MODE) {
    Map.addLayer(
      finalPatches.style({
        color: '00ffff',
        fillColor: '00000000',
        width: 2
      }),
      {},
      'Final anchor-month event patch boundaries',
      true
    );
  }
}


     
// 17. EXPORT PATCH GEOJSON
     

if (CREATE_PATCH_EXPORT) {
  Export.table.toDrive({
    collection: finalPatches,
    description: PATCH_EXPORT_NAME,
    folder: EXPORT_FOLDER,
    fileNamePrefix: PATCH_EXPORT_NAME,
    fileFormat: 'GeoJSON'
  });

  print('Patch GeoJSON export task created:', PATCH_EXPORT_NAME);
} else {
  print('CHECK MODE: patch export task NOT created.');
}


     
// 18. EXPORT MONTHLY AUDIT CSV
     

if (CREATE_AUDIT_EXPORT) {
  Export.table.toDrive({
    collection: monthlyAudit,
    description: AUDIT_EXPORT_NAME,
    folder: EXPORT_FOLDER,
    fileNamePrefix: AUDIT_EXPORT_NAME,
    fileFormat: 'CSV'
  });

  print('Audit CSV export task created:', AUDIT_EXPORT_NAME);
} else {
  print('CHECK MODE: audit export task NOT created.');
}


     
// 19. DATA CONTRACT / WHAT THIS OUTPUT MEANS
     

// A. MCD64A1 role
// ----------------
// MCD64A1 is independent fire-location and approximate timing support.
// It does NOT define the exported 30 m boundary.
//
// B. Landsat role
// ---------------
// Landsat dNBR defines the original 30 m scar geometry inside an MCD-supported
// search neighborhood.
//
// C. Phenology matching
// ---------------------
// Boundary evidence compares an immediate post-fire window with exactly the
// same calendar window one year earlier. This avoids seasonal mismatch without
// waiting until YEAR+1, when recovery could already reshape the apparent scar.
//
// D. No annual spatial union
// --------------------------
// Monthly Landsat candidates are vectorized independently. The final feature
// collection is a merge of retained monthly event patches, not a vectorization
// of one annual OR mask.
//
// E. Anchor-month event assignment
// -------------------------------
// The search domain uses MCD support from month m plus its immediate neighboring
// months, helping multi-month fires form one candidate scar. A polygon generated
// from month m is formally retained only when it has MCD support in month m and
// its annual median MCD BurnDate also belongs to month m. This is an operational
// de-duplication rule for fires spanning adjacent months.
//
// F. Temporal coherence
// ---------------------
// By default, polygons with MCD BurnDate p90-p10 > MAX_EVENT_DOY_SPAN_DAYS are
// removed from the formal registry. They are treated as ambiguous mixtures,
// long-duration complexes, or temporally heterogeneous scars.
//
// G. Original boundary
// --------------------
// The exported polygon is the ORIGINAL Landsat-refined component. This is the
// geometry to use later for patch area, patch shape, and distance-to-edge.
//
// H. 150 m erosion
// ----------------
// Erosion is QC only. It produces core150_* and has_core150. It does NOT replace
// the original boundary and is NOT used as a hard registry filter.
//
// I. Burn severity
// ----------------
// delineation_dnbr_* is only scar-boundary evidence. Final pixel-level burn
// severity must be recomputed in a later locked step using an independent,
// explicitly defined timing protocol.
//
// J. Later recovery analysis
// --------------------------
// This Step 1 does not estimate recovery. A later step should build pixel- or
// distance-band trajectories and explicitly model at minimum:
//
//   recovery ~ time * distance_to_edge * patch_size
//            + pixel_level_burn_severity
//            + climate
//            + prefire_vegetation
//            + topography
//            + patch/fire random effects
//
// K. Boundary sensitivity
// -----------------------
// The final paper should rerun at least DNBR_THRESHOLD = 0.10 / 0.15 / 0.20,
// and preferably test another independent fire-boundary product on a subset.
     
