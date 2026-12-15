# GEE 报错排查与 v5 修正说明

> 对象：轨一（30 m 火烧迹地斑块）数据提取脚本 `gee_p2_burn_scar_v2(2).js`
> 负责人：任艺杰　｜　排查人：DeepSeek　｜　配套文件见文末

---

## 0. 一句话先讲清楚边界

**我无法直接连你的 GEE Code Editor**（那是你浏览器里的会话），所以"帮我调试"我只能这么做：

1. 用 `gee_p2_debug_stages.js` 把管线切成 8 段，你逐段跑，**几十秒就能夹出死在哪个环节**；
2. 把已经能**从代码上确证**的问题全部修好，生成 `gee_p2_burn_scar_v5.js`，你整份贴回去。

**还差一样东西：Console 里的红色报错原文（最后一行就够）。** 有它我能直接定位到行；没有它，下面是按概率排序的排查。

---

## 1. 三个必然问题（不管报什么错都要改）

### 1.1 在全研究区矩形上做 30 m 矢量化 —— 这是最可能的报错源

原脚本 L612–626：

```js
.reduceToVectors({
  geometry: studyArea,      // ← 整个矩形
  scale: LANDSAT_SCALE_M,   // ← 30 m
  bestEffort: false,        // ← 不许降分辨率
  maxPixels: 1e13,          // ← 等于关掉保护
  ...
})
```

像元量级：

| 范围 | 30 m 像元数/月 | 可行性 |
|---|---|---|
| 0.3° × 0.3°（易做交互 QC） | ~1.2 × 10⁶ | 秒级 |
| 3° × 3°（原 TEST_MODE） | ~1.1 × 10⁸ | 交互基本必挂 |
| 全中国（TEST_MODE=false） | ~1 × 10¹⁰ | 任何情况下都跑不动 |

而 `maxPixels: 1e13` 把 GEE 的"太多了就报错"的保护关掉了，于是你得到的不是清晰的报错，
而是 `Computation timed out` / `User memory limit exceeded` / 图层渲染失败这种模糊结果。

**v5 处理**：测试区缩到 0.3°，新增 `MAX_PIXELS_VECTOR = 1e9`（宁可明确报错），
并新增 `VECTOR_ZONE` 开关（`'study_area'` / `'mcd_support'`）——正式跑全中国必须走
`'mcd_support'`（只在 MCD 支撑区 footprint 内矢量化）或按空间分块跑。

> 保留 `bestEffort: false` 是**故意的**：`bestEffort: true` 会悄悄把 30 m 降成更粗的分辨率，
> 对一篇要报"30 m 斑块边界"的论文来说，这种静默降精度比报错危险得多。

### 1.2 每 print 一次，整年 12 个月就重算一遍

GEE 是惰性求值：你**打印什么，它就现算一遍什么**。原脚本里有三处对整年结果的全量求值：

| 位置 | 代码 | 代价 |
|---|---|---|
| L1011 | `print(monthlyAudit)` | 强制 12 个月全部算完（含每月 2 次 Landsat 合成 + 矢量化 + 逐斑块 reduceRegion） |
| L973 / L1016–1019 | `finalPatches.size()`、`finalPatches.limit(10)` | 又一次 |
| L1037–1046 | `qcCandidateUnion`（12 个月候选取 max 的图层） | 再一遍 |

**v5 处理**：`PRINT_MONTHLY_AUDIT`、`ADD_QC_LAYERS` 两个开关；
`monthlyAudit` 默认不打印，图层默认不挂（阶段 QC 通过后再打开）。

### 1.3 `focalMax` 是在**全球**影像上做的

原脚本 L540–543：

```js
var searchZone = eventSupportSeed
  .focalMax(MCD_CONTEXT_BUFFER_M, 'circle', 'meters', 1)  // 全球 500 m 影像上做 1500 m 膨胀
  .gt(0)
  .clip(studyArea);                                       // clip 在最后
```

GEE **不会**把 `clip` 下推到 focal 之前。MCD64A1 是全球影像，于是每个月都在整幅全球
影像上做一次半径 1500 m 的形态学膨胀 —— 这是纯粹的浪费。

**v5 处理**：先 `.clip(studyArea.buffer(MCD_CONTEXT_BUFFER_M))`，再 `focalMax`，最后再 `clip`。

---

## 2. 两个**静默出错**（不报错，但结果是错的）

### 2.1 0/1 标记用 `true/false` 过滤 —— 可能一个斑块都留不下

我核对了官方 API 文档：`ee.Number.gt / and / eq` 的返回类型是 **Number（0/1），不是 boolean**。

原脚本 L896–902、L975–981：

```js
.filter(ee.Filter.eq('anchor_month_match', true))   // 属性其实是数字 1
.filter(ee.Filter.eq('temporal_coherent', true))
.filter(ee.Filter.eq('edge_analysis_ready', true))
.filter(ee.Filter.eq('has_core150', false))         // 属性其实是数字 0
```

拿 boolean 去比数字，最坏情况是**全部过滤掉、注册表为空**，而且不报错。

**v5 处理**：统一改成 `eq('anchor_month_match', 1)` / `eq(..., 0)`。

### 2.2 面积门槛放在了最贵的计算**之后**

原脚本 L632–882 对**每一个**矢量组分都做约 8 次 `reduceRegion`
（MCD 计数 ×2、BurnDate 分位 ×1、不确定度、缩短比、dNBR ×2、观测数 ×2、核心像元 ×1），
然后才在 L888–890 按 1 ha 过滤。等于给大量"1 ha 以下的碎斑块"也逐个做了全套提取。

**v5 处理**：改成两段式 `map` —— 第一段只算 `area/perimeter/形状指标`（几乎免费）
并立刻按面积过滤，第二段才对留下的斑块做昂贵提取。预期能砍掉一半以上的无效算力。

---

## 3. 两个可能触发异常的具体写法

### 3.1 `Number.format('%d')` / `'%02d'` / `'%04d'` 用在 double 上

官方文档明确：`ee.Number.format` 是 printf 风格，**遵循 Java Formatter 语义**，
转换字符集合为 `[sdoxXeEfgGaA]`，其中 `%d` 只接受整数类型。
原脚本 L469–472 把 `area`（double）、`lon/lat×100000`（double）喂给 `%d`。

**v5 处理**：服务端数字统一用 `%.0f`（对 double 一定安全）；
`YEAR` / `month` 本来就是本地 JS 数字，直接拼字符串。

> 这一条我不确定是不是你遇到的错，但它在 GEE 上是经典坑，改掉零风险。

### 3.2 `reduceRegion` 结果可能是 null

原脚本多处用 `ee.Number(ee.Dictionary(d).get('band', 0))`。当区域内完全没有有效像元时，
`reduceRegion` 可能返回 null。`.get(key, default)` 在"键存在但值为 null"时的行为
值得实测一次（用一个当月无火的月份试）。

**v5 处理**：循环开头新增了一次月度火像元计数（`monthSeedCount`），它同时承担两件事：
① 区内无火的月份**整月跳过**（省掉 2 次 Landsat 合成 + 1 次矢量化，通常这是最大的加速来源）；
② 审计表复用它，不再重复一次 `reduceRegion`。若这里返回 null，最坏结果只是"不跳过"，不会崩。

---

## 4. v5 到底改了什么

`gee_p2_burn_scar_v5.js` = 你的原脚本 + **17 处补丁**，共 22 个 hunk、+182 / −62 行。
补丁脚本是带断言的（每处必须精确命中 1 次，否则整体中止不写文件），清单如下：

| # | 补丁 | 对应问题 |
|---|---|---|
| P1 | 新增 `SKIP_EMPTY_MONTHS` / `ADD_QC_LAYERS` / `PRINT_MONTHLY_AUDIT` / `EARLY_AREA_FILTER` / `MAX_PIXELS_VECTOR` / `VECTOR_ZONE` 开关 | 1.1–1.3 |
| P2 | 交互测试区缩到 0.3°（原 3° 行保留为注释） | 1.1 |
| P3 | `clip` → `focalMax` → `clip` | 1.3 |
| P4 | 区内无火像元的月份整月跳过（并写审计行） | 1.2 / 3.2 |
| P5 | 审计复用 `monthSeedCount`，去掉重复 `reduceRegion` | 1.2 |
| P6 | 新增 `candidate_pixel_count` 审计字段（对账用） | 1.1 |
| P7 | `vectorZone` + `maxPixels: MAX_PIXELS_VECTOR` | 1.1 |
| P8a-c | 两段式 `map`，面积门槛前移 | 2.2 |
| P9 | 0/1 标记用数字过滤 | 2.1 |
| P10 | 审计表补 `candidate_pixel_count` | 1.1 |
| P11 | 每月一行进度打印（可看出卡在哪个月） | 调试 |
| P12 | 年层面 `edge_analysis_ready` / `has_core150` 过滤器改数字 | 2.1 |
| P13 | `PRINT_MONTHLY_AUDIT` 开关 | 1.2 |
| P14 | `ADD_QC_LAYERS` 开关 | 1.2 |
| P15 | `patch_id` 格式化改 `%.0f` + 客户端拼串 | 3.1 |

**没动的东西**（避免影响你的科学设计）：dNBR 阈值与窗口定义、
MCD 锚定月规则、DOY 跨度硬过滤、150 m 内缩只作 QC 不替换边界、导出格式。

---

## 5. 怎么用（三步，约 10 分钟）

### 第一步：分段定位（`gee_p2_debug_stages.js`）

1. 整份贴进 Code Editor，`STAGE = 1`，Run。
2. 看 Console 有没有 `STAGE_1_OK ...`：
   - 有 → `STAGE = 2` 再 Run，依此类推；
   - 没有 → **故障就在这一段**，把红色报错原文发我。
3. 打开 Run 旁边的 **Profiler**，它会按行给出 EECU 耗时 —— GEE 调性能就看这个。

各段含义：

| STAGE | 内容 | 挂了说明 |
|---|---|---|
| 1 | MCD64A1 月度影像 + QA 位 + 火像元计数 | 数据 ID / QA 位 / reduceRegion 参数 |
| 2 | **原写法**：focalMax → clip | 算力爆炸（对比 STAGE 3 的 EECU） |
| 3 | **v5 写法**：clip → focalMax | —— |
| 4 | 单月 Landsat 合成（基线窗口 + 火后窗口）+ 观测数 | QA 位 / SR 缩放 / 窗口日期 / 影像集 ID |
| 5 | dNBR → 候选 → 150 m 核心 | 阈值 / 重投影 / focalMin |
| 6 | `reduceToVectors`（**原参数原封不动**） | 就是 1.1 那个瓶颈 |
| 7 | 逐斑块 `reduceRegion` 富集（前 3 个斑块） | 富集写法 |
| 8 | 改用 3°×3° 再跑一次矢量化（**故意让它挂**） | 若 6 通过、8 超时 → 1.1 被证实 |

### 第二步：贴 v5

`STAGE` 全通后，整份贴 `gee_p2_burn_scar_v5.js`。默认配置（0.3° 测试区、
不打印审计表、不挂重图层）应该几十秒内出结果。

### 第三步：把报错发我

哪怕 v5 还报错，把 Console 原文贴过来，我按行改。

---

## 6. 两个待你确认的问题

### 6.1 报错原文

### 6.2 导出契约（这个会决定 v6 的写法）

组会 PPT 的红线写的是"只导出轻量 CSV，**剥离 .geo 属性**"，但陶然那边要做
**8-邻域 BFS 聚类 + cKDTree 边缘距离**。这两件事放在一起有个矛盾：
`Export.table.toDrive` 导 CSV 时，GEE 会自动追加一列 `.geo`（几何的 WKT）；
真剥掉它，就没有几何/坐标给 BFS 和 cKDTree 用了。

三种可能的口径，请和陶然确认到底要哪种：

| 方案 | 导出内容 | 下游怎么用 | 代价 |
|---|---|---|---|
| (a) 现状（v5 保留） | 斑块多边形（GeoJSON） | 本地读多边形 | 全中国一年多边形很大 |
| (b) CSV + WKT 列 | 每行一个斑块，几何放自己命名的列 | 本地解析 WKT | 中等 |
| **(c) 像元级 CSV（我建议）** | **每个 30 m 过火像元一行：`lon, lat, fire_year, fire_month, patch_label, dNBR, obs...`，`setGeometry(null)` 后导 CSV，天然没有 `.geo` 列** | 本地直接 8-邻域 BFS 聚类、cKDTree 算到边缘的有符号距离 | 最省算力；一年全国火像元约 10⁴–10⁵ 行，CSV 只有几 MB |

方案 (c) 还有一个额外好处：**它根本不需要 `reduceToVectors` 和逐斑块 `reduceRegion`**
（那是本脚本最贵的两块）。用 `image.sample({region, scale: 30, geometries: true})`
直接把候选像元导成点，比矢量化便宜一个量级，而且像元级的 dNBR / 观测数
正好是 Cox / GAM 要用的。

如果确认走 (c)，我可以出 v6：把"矢量化 + 逐斑块提取"整段换成"像元级导出"，
结构会简单很多，也更容易做到一年一任务不超时。

---

## 附：本次交付的文件

| 文件 | 说明 |
|---|---|
| `gee_p2_burn_scar_v5.js` | 修正版（可直接整份贴进 Code Editor） |
| `gee_p2_burn_scar_v4_original.js` | 你的原脚本（未改动的基线，用于对账） |
| `gee_p2_burn_scar_v5.diff` | 逐行改动清单（22 个 hunk） |
| `gee_p2_debug_stages.js` | 分段定位脚本（STAGE 1–8） |
| `_dsh_tmp/apply_v5_patches.py` | 生成 v5 的补丁脚本（带断言，可复现/可审计） |

> 备注：因为本机沙箱只允许工作区**根目录**写入（子目录写入被拒绝），
> 这几个文件暂时放在仓库根目录，确认后可自行移入 `code/gee/`。
