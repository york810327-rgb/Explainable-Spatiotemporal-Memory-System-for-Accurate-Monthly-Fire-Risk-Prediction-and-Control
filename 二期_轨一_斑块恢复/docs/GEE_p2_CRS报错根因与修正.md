# GEE 报错根因定位：`Projection: The CRS of a map projection could not be parsed.`

> 定位时间：本次会话　｜　证据来源：任艺杰在 Code Editor 的 Console 输出 + CRS 自检实测
> 状态：**已定位，已修正，并已实测验证替代写法可用**

---

## 1. 报错原文与出现位置

```
STAGE_5_OK  候选像元数 = Number (Error)
Projection: The CRS of a map projection could not be parsed.
，对应面积(ha) = String (Error)
Projection: The CRS of a map projection could not be parsed.
S5 candidate 30m: Layer error: Projection: The CRS of a map projection could not be parsed.
S5 core150 (内缩150m): Layer error: Projection: The CRS of a map projection could not be parsed.
```

四个报错点（`reduceRegion` 计数、两个图层、面积字符串）**唯一的共同输入**是
`ANALYSIS_CRS = 'EPSG:6933'`。STAGE 1–4 全部通过，说明与 MCD64A1、QA 位、
Landsat 合成、dNBR 都无关。

## 2. 根因

**GEE 解析不了 `'EPSG:6933'` 这个权威码。**

Earth Engine 底层用 Java **GeoTools** 做坐标系转换。它的 `crs` 参数只认可两类输入：

- **一组基础投影**的权威码（如 `'EPSG:4326'`、`'EPSG:3857'`、UTM 的 `'EPSG:326xx'` / `'327xx'`、`'SR-ORG:6974'` 等）；
- **WKT 文本**（well-known text），通常要先用 `ee.Projection(wkt)` 包成投影对象再传。

`EPSG:6933`（WGS 84 / NSIDC EASE-Grid 2.0 Global）不在 GeoTools 能直接认的那一组里，
于是抛 `The CRS of a map projection could not be parsed`。同类错误的成因与 WKT 解法见
[此星光明的解析（GEE 错误集）](https://cloud.tencent.cn/developer/article/2386362)。

### 2.1 实测验证（`gee_p2_crs_test.js`，2003 年川西一景 Landsat）

| # | CRS 写法 | 结果 |
|---|---|---|
| ① | 字符串 `'EPSG:6933'` | ❌ `The CRS of a map projection could not be parsed` |
| ② | 字符串 `'EPSG:32647'`（UTM 47N） | ✅ 正常出数 |
| ③ | 影像自身的投影对象 | ✅ 正常出数 |
| ④ | WKT 等积投影 `ee.Projection(WKT)` | ✅ 正常出数 |
| ⑤ | `reproject({crs: WKT等积, scale:30})` + `reduceRegion` | ✅ 正常出数 |

结论：**错因就是"用字符串传 EPSG:6933"这一件事**，②③④⑤ 四条路都可用。
其中 ④ 既保留原设计"等积"的科学意图，又不受单条 UTM 带的限制
（全中国跨 43–53 带可用同一个 CRS），因此 **v5 / 诊断脚本 v3 的默认
`PROJECTION_MODE` 已改为 `'wkt_equal_area'`**，`'native_utm'` 保留为备选。

## 3. 为什么"每一处都会炸"

原脚本（v4）里 `ANALYSIS_CRS` 被用在 **9 处**，任何一处被求值都会带出同一个错：

| 位置 | 用法 |
|---|---|
| L579 | `candidate30 = ... .reproject({crs: ANALYSIS_CRS, scale: 30})` |
| L597 | `candidateBinary30 = ... .reproject({crs: ANALYSIS_CRS, scale: 30})` |
| L618 | `reduceToVectors({... crs: ANALYSIS_CRS ...})` |
| L760 / L779 / L789 / L808 | 逐斑块 `reduceRegion({... crs: ANALYSIS_CRS ...})` |
| L877 | 属性 `analysis_crs: ANALYSIS_CRS`（属性必须是字符串） |

所以它不是在某个分支里偶发，而是**每次 Run 都会在 STAGE 5 这一带炸**。

## 4. 修正方案（v5 / v3 已采用）

拆成两个变量，并改用**投影对象**（而不是 CRS 字符串）：

```js
var ANALYSIS_CRS = null;          // 投影对象，传给 crs= 参数
var ANALYSIS_CRS_NAME = '';       // 字符串，只写进要素属性
var PROJECTION_MODE = 'wkt_equal_area';   // 默认
```

- **`'wkt_equal_area'`（默认，已实测可用）**：
  ```
  ANALYSIS_CRS = ee.Projection(EASE_GRID2_WKT);
  ```
  WKT 用与 EPSG:6933 等价的 EASE-Grid 2.0 Global 定义（GeoTools 认 WKT），
  跨 UTM 带一致，适合正式跑全中国。
- **`'native_utm'`（备选）**：取研究区内一景 Landsat 自身的 `projection()`，
  UTM、米制，完全不经过 CRS 字符串解析；但只适用于单条 UTM 带的区块。

> 提醒：`crs=` 参数接收**投影对象**，而要素属性必须是**字符串**，
> 所以 `analysis_crs` 属性写的是 `ANALYSIS_CRS_NAME`，不能塞投影对象。

## 5. 后续待验证（CRS 修好之后才会暴露）

CRS 修好后脚本会继续往下走，届时**下一个**可能的失败点是算力问题（见
`GEE_p2_报错排查与v5说明.md` 第 1 节）：

1. `reduceToVectors` 在**整个 studyArea 矩形**上按 30 m 逐像元扫描
   （3° × 3° ≈ 1.1 × 10⁸ 像元/月；全中国 ≈ 1 × 10¹⁰）；
2. `print(monthlyAudit)` / `finalPatches.size()` / 12 个月候选并集图层
   三处强制整年重算。

诊断脚本 `STAGE 6`（小区域矢量化）与 `STAGE 8`（3° 区块矢量化）就是用来确认这一点的。

## 6. 本轮改动清单

| 文件 | 改动 |
|---|---|
| `gee_p2_burn_scar_v5.js` | 新增 3 处 CRS 补丁：投影对象替换字符串、studyArea 之后解析投影、属性改写字符串名；默认 `PROJECTION_MODE = 'wkt_equal_area'` |
| `gee_p2_debug_stages_v3.js` | 同步 CRS 修正，新增"打印投影"作为自检，默认等积投影 |
| `gee_p2_crs_test.js` | 新增：5 条 CRS 写法逐一自检（结果见 2.1） |
| `gee_p2_burn_scar_v5.diff` | 逐行改动清单 |
