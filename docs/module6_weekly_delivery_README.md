# Module 6 本周交付说明

负责人：刘莹（ly）

分支：`feat-module6-shap`

交付日期：2026-11-05

## 本周范围

本次交付只完成以下四项准备工作，不训练 LightGBM，不运行 P1/P3 正式评估，也不报告任何正式结果数字：

1. 整理负样本比例待确认事项的一页纸；
2. 用周逸凡 2015 年交付数据建立样本表审计与样本—特征合并流程；
3. 编写先验概率校准程序；
4. 编写按年份划分训练、验证、测试集的程序，并用假数据完成测试。

## 文件清单

- `docs/轨二负样本比例确认申请_刘莹.docx`：可编辑一页纸；
- `docs/轨二负样本比例确认申请_刘莹.pdf`：一页纸 PDF；
- `code/module6_data_pipeline.py`：编号校验、一对一合并、行数核对、泄漏字段拦截；
- `code/module6_prior_calibration.py`：先验概率校准；
- `code/module6_year_split.py`：按完整年份划分数据集；
- `tests/test_module6_weekly_pipeline.py`：假数据和代码检查。

## 数据位置与不入库说明

2015 年样本大表未复制到仓库，也未上传 GitHub。本机审计所用文件为：

`D:\SCI\data\周逸凡的交付包\step1_2015_merged_checked\step1_2015_merged\sample_master_2015_FIX12.csv`

其他成员运行时，请把命令中的路径替换为自己的实际位置。后续特征大表同样只通过命令行参数传入；大文件尤其是超过 100 MB 的文件不得直接提交到 GitHub。

## 1. 审计 2015 年样本表

```powershell
python code/module6_data_pipeline.py `
  --samples "D:\SCI\data\周逸凡的交付包\step1_2015_merged_checked\step1_2015_merged\sample_master_2015_FIX12.csv" `
  --validate-samples-only
```

检查内容包括：

- `sample_id` 与 `cell_id + "_" + year_month` 是否一致；
- `sample_id` 是否唯一；
- `cell_id + year_month` 是否唯一；
- 标签是否只包含 0 和 1；
- 月份能否正确解析。

## 2. 合并未来特征表

默认使用 `cell_id + year_month` 精确一对一连接。特征表可以使用 `year_month`、`date`，或 `year` 与 `month` 表达月份。

```powershell
python code/module6_data_pipeline.py `
  --samples "样本表.csv" `
  --features "特征表.csv" `
  --output "本地输出\model_table.csv" `
  --audit-json "本地输出\merge_audit.json"
```

程序会拒绝重复键、未匹配记录、合并后行数变化，以及当月过火面积、当月过火比例、标签、抽样审计字段等可能提前暴露答案的列。若特征表含有其他不应入模的业务字段，应通过 `--feature-columns` 显式列出允许进入模型的列。

## 3. 先验概率校准

程序采用先验概率的 log-odds 修正：

`logit(p_real) = logit(p_model) + logit(pi_real) - logit(pi_sample)`

其中样本阳性率 `pi_sample` 与真实发生率 `pi_real` 均必须显式提供，真实发生率尚未确认时不得写死。

```powershell
python code/module6_prior_calibration.py `
  --input "本地预测.csv" `
  --output "本地输出\predictions_calibrated.csv" `
  --probability-column "probability_raw" `
  --sample-prevalence 0.5 `
  --real-prevalence 0.01
```

上面的 `0.01` 仅演示参数格式，不代表项目正式发生率。

## 4. 年份划分

当前默认配置为训练集 2015—2021、验证集 2022、测试集 2023—2024；参数可根据组内最终决定调整。程序不允许三个年份集合重叠，也不允许输入年份遗漏。

```powershell
python code/module6_year_split.py `
  --input "本地模型表.csv" `
  --output "本地输出\model_table_with_split.csv" `
  --train-years "2015-2021" `
  --validation-years "2022" `
  --test-years "2023-2024"
```

## 5. 运行假数据测试

```powershell
python -m unittest discover -s tests -p "test_module6_weekly_pipeline.py" -v
```

测试仅检查数据契约、概率变换性质和年份划分逻辑，不生成正式模型成绩。
