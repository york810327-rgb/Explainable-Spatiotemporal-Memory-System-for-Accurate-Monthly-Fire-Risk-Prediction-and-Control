     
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

// Equal-area projection used for rasterization/vectorization and area QC.
// Final distance-to-edge should later be computed in a local metric CRS
// (e.g. local UTM / local azimuthal-equidistant), not assumed from EPSG:6933.
var ANALYSIS_CRS = 'EPSG:6933';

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

// Small Sichuan / western-China QC block.
// Replace with another block if desired.
var testRegion = ee.Geometry.Rectangle([101, 29, 104, 32]);

var studyArea = TEST_MODE ? testRegion : chinaGeometry;


     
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

  var lonKey = lon.multiply(100000).round().format('%d');
  var latKey = lat.multiply(100000).round().format('%d');
  var areaKey = area.round().format('%d');
  var monthKey = ee.Number(anchorMonth).format('%02d');

  var patchId = ee.String('P')
    .cat(ee.Number(YEAR).format('%04d'))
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
  var searchZone = eventSupportSeed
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

  qcCandidateImages.push(
    candidate30.rename('candidate_m' + (month < 10 ? '0' + month : month))
  );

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

  var rawMonthlyPatches = candidate30
    .rename('patch_label')
    .toInt32()
    .reduceToVectors({
      geometry: studyArea,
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

  // ------------------------------------------------------------------------
  // 13.5 Enrich monthly polygons
  // ------------------------------------------------------------------------

  var enrichedMonthly = rawMonthlyPatches.map(function(feature) {
    var geom = feature.geometry();

    // Geometry.
    var area = geom.area(1);
    var perimeter = geom.perimeter(1);

    var compactness = ee.Number(4 * Math.PI)
      .multiply(area)
      .divide(ee.Number(perimeter).pow(2));

    var shapeIndex = ee.Number(perimeter)
      .pow(2)
      .divide(ee.Number(area).multiply(4 * Math.PI));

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

      patch_area_m2: area,
      patch_area_ha: ee.Number(area).divide(10000),
      patch_perimeter_m: perimeter,
      compactness_4piA_P2: compactness,
      shape_index_P2_4piA: shapeIndex,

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
      analysis_crs: ANALYSIS_CRS,
      analysis_scale_m: LANDSAT_SCALE_M
    });

    return addPatchId(out, month);
  });

  // ------------------------------------------------------------------------
  // 13.6 Formal filters
  // ------------------------------------------------------------------------

  var afterArea = enrichedMonthly.filter(
    ee.Filter.gte('patch_area_m2', MIN_REGISTRY_PATCH_AREA_M2)
  );

  var afterMcd = afterArea
    .filter(ee.Filter.gt('mcd_seed_count', 0))
    .filter(ee.Filter.gt('anchor_mcd_seed_count', 0));

  var afterAnchor = HARD_FILTER_ANCHOR_MONTH
    ? afterMcd.filter(ee.Filter.eq('anchor_month_match', true))
    : afterMcd;

  var finalMonthly = HARD_FILTER_TEMPORAL_COHERENCE
    ? afterAnchor.filter(ee.Filter.eq('temporal_coherent', true))
    : afterAnchor;

  allFinalPatches = allFinalPatches.merge(finalMonthly);

  // ------------------------------------------------------------------------
  // 13.7 Monthly audit row
  // ------------------------------------------------------------------------

  var seedCountDictMonth = mcdSeed
    .selfMask()
    .reduceRegion({
      reducer: ee.Reducer.count(),
      geometry: studyArea,
      scale: 500,
      maxPixels: 1e9,
      tileScale: 4
    });

  var seedCountMonth = ee.Number(
    ee.Dictionary(seedCountDictMonth).get('mcd_seed', 0)
  );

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

      baseline_landsat_scene_count: baseline.sceneSize,
      baseline_l5_scene_count: baseline.l5Size,
      baseline_l7_scene_count: baseline.l7Size,
      baseline_l8_scene_count: baseline.l8Size,

      post_landsat_scene_count: post.sceneSize,
      post_l5_scene_count: post.l5Size,
      post_l7_scene_count: post.l7Size,
      post_l8_scene_count: post.l8Size,

      raw_monthly_components: rawMonthlyPatches.size(),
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
}


     
// 14. FINAL YEARLY COLLECTION + YEAR-LEVEL FLAGS
     

var finalPatches = allFinalPatches;
var monthlyAudit = ee.FeatureCollection(allAuditRows);

var finalPatchCount = finalPatches.size();

var edgeReadyCount = finalPatches
  .filter(ee.Filter.eq('edge_analysis_ready', true))
  .size();

var noCoreCount = finalPatches
  .filter(ee.Filter.eq('has_core150', false))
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
print(monthlyAudit);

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
     
