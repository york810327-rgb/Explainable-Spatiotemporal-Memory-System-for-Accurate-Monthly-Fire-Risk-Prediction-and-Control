"""End-to-end synthetic rehearsal: merge, leakage screening, year split,
LightGBM fit, prior correction, and Brier score. Never use its scores as results.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import lightgbm as lgb
import numpy as np
import pandas as pd
from sklearn.metrics import brier_score_loss

from module6_data_pipeline import merge_sample_features
from module6_prior_calibration import correct_prior_probability
from module6_year_split import assign_year_splits


def make_synthetic_tables(seed: int = 20261217, rows_per_year: int = 80):
    """Create isolated fake tables with deliberately separated temporal years."""
    rng = np.random.default_rng(seed)
    sample_records = []
    feature_records = []
    for year in range(2015, 2025):
        for i in range(rows_per_year):
            month = 1 + (i % 12)
            cell_id = f"fake_{year}_{i:04d}"
            year_month = f"{year}-{month:02d}"
            x_weather = float(rng.normal())
            x_vegetation = float(rng.normal())
            x_terrain = float(rng.normal())
            x_fire_history = float(rng.normal())
            latent = 0.9 * x_weather + 0.65 * x_fire_history - 0.35 * x_vegetation
            probability = 1 / (1 + np.exp(-latent))
            label = int(rng.random() < probability)
            sample_records.append(
                {
                    "sample_id": f"{cell_id}_{year_month}",
                    "cell_id": cell_id,
                    "year_month": year_month,
                    "y": label,
                    # Mimic a forbidden current-month label proxy to verify rejection.
                    "burned_area_m2": float(label * rng.uniform(1, 1000)),
                }
            )
            feature_records.append(
                {
                    "cell_id": cell_id,
                    "year_month": year_month,
                    "weather_index": x_weather,
                    "vegetation_index": x_vegetation,
                    "terrain_index": x_terrain,
                    "fire_history_index": x_fire_history,
                }
            )
    return pd.DataFrame(sample_records), pd.DataFrame(feature_records)


def run_rehearsal(output_dir: Path, seed: int, rows_per_year: int, synthetic_real_prevalence: float):
    samples, features = make_synthetic_tables(seed, rows_per_year)
    # Drop label-derived metadata before the join; the joiner also blocks it if
    # supplied among predictors. Keep y only as the target.
    samples = samples.drop(columns=["burned_area_m2"])
    merged, merge_audit = merge_sample_features(samples, features)
    split, split_audit = assign_year_splits(merged)

    predictors = merge_audit["predictor_columns"]
    train = split.loc[split["split_role"] == "train"]
    validation = split.loc[split["split_role"] == "validation"]
    test = split.loc[split["split_role"] == "test"]
    for name, frame in (("train", train), ("validation", validation), ("test", test)):
        if frame.empty or frame["y"].nunique() < 2:
            raise RuntimeError(f"Synthetic {name} split needs both classes and at least one row.")

    model = lgb.LGBMClassifier(
        n_estimators=40,
        learning_rate=0.08,
        max_depth=3,
        num_leaves=7,
        min_child_samples=5,
        random_state=seed,
        n_jobs=1,
        verbosity=-1,
    )
    model.fit(
        train[predictors],
        train["y"],
        eval_set=[(validation[predictors], validation["y"])],
        callbacks=[lgb.early_stopping(stopping_rounds=8, verbose=False)],
    )
    probability_raw = model.predict_proba(test[predictors])[:, 1]
    # The synthetic prior is explicit and only used to exercise the transformation.
    sample_prevalence = float(train["y"].mean())
    probability_corrected = correct_prior_probability(
        probability_raw, sample_prevalence, synthetic_real_prevalence
    )
    result = {
        "status": "SYNTHETIC_REHEARSAL_ONLY_NOT_EXPERIMENT_RESULTS",
        "seed": seed,
        "synthetic_rows_per_year": rows_per_year,
        "merge_audit": merge_audit,
        "split_audit": split_audit,
        "model": "LightGBM; synthetic data only",
        "synthetic_train_prevalence": sample_prevalence,
        "synthetic_real_prevalence_parameter": synthetic_real_prevalence,
        "test_rows": int(len(test)),
        "test_brier_raw_synthetic": float(brier_score_loss(test["y"], probability_raw)),
        "test_brier_prior_corrected_synthetic": float(
            brier_score_loss(test["y"], probability_corrected)
        ),
        "warning": "All data and scores are synthetic; do not cite as formal project results.",
    }
    output_dir.mkdir(parents=True, exist_ok=True)
    (output_dir / "SYNTHETIC_REHEARSAL_ONLY.json").write_text(
        json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output-dir", default="./rehearsal_output")
    parser.add_argument("--seed", type=int, default=20261217)
    parser.add_argument("--rows-per-year", type=int, default=80)
    parser.add_argument(
        "--synthetic-real-prevalence",
        type=float,
        default=0.1,
        help="Demo-only prevalence parameter; not a project assumption.",
    )
    args = parser.parse_args()
    if args.rows_per_year < 30:
        parser.error("--rows-per-year must be at least 30 for the temporal split rehearsal")
    run_rehearsal(
        Path(args.output_dir), args.seed, args.rows_per_year, args.synthetic_real_prevalence
    )


if __name__ == "__main__":
    main()
