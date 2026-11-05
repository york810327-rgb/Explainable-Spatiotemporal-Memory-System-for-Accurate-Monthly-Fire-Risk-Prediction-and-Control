"""Module 6 sample/feature merge and audit pipeline.

This module intentionally performs data-contract checks only. It does not train a
model or produce formal experiment scores.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Iterable, Sequence

import pandas as pd


KEY_COLUMNS = ("cell_id", "year_month")
FORBIDDEN_EXACT_COLUMNS = {
    "y",
    "label",
    "target",
    "sample_class",
    "burned_area_m2",
    "burned_fraction",
    "burned_fraction_of_valid",
    "fire_count_current_month",
    "current_month_fire_count",
    "random_value",
    "negative_ratio",
    "distance_audit_m",
    "distance_censored",
    "negative_reliable_fraction",
    "sufficient_observation",
}
FORBIDDEN_NAME_FRAGMENTS = (
    "current_month_burn",
    "same_month_burn",
    "当月过火",
    "当月火灾",
)


class DataContractError(ValueError):
    """Raised when a table violates the merge contract."""


def _canonical_year_month(frame: pd.DataFrame, table_name: str) -> pd.Series:
    if "year_month" in frame.columns:
        raw = frame["year_month"].astype("string")
        parsed = pd.to_datetime(raw, errors="coerce")
    elif "date" in frame.columns:
        parsed = pd.to_datetime(frame["date"], errors="coerce")
    elif {"year", "month"}.issubset(frame.columns):
        parsed = pd.to_datetime(
            {
                "year": pd.to_numeric(frame["year"], errors="coerce"),
                "month": pd.to_numeric(frame["month"], errors="coerce"),
                "day": 1,
            },
            errors="coerce",
        )
    else:
        raise DataContractError(
            f"{table_name} must contain year_month, date, or both year and month."
        )
    if parsed.isna().any():
        examples = frame.index[parsed.isna()].tolist()[:5]
        raise DataContractError(
            f"{table_name} contains unparseable month values at rows {examples}."
        )
    return parsed.dt.strftime("%Y-%m")


def _normalize_keys(frame: pd.DataFrame, table_name: str) -> pd.DataFrame:
    if "cell_id" not in frame.columns:
        raise DataContractError(f"{table_name} is missing required column cell_id.")
    result = frame.copy()
    result["cell_id"] = result["cell_id"].astype("string").str.strip()
    result["year_month"] = _canonical_year_month(result, table_name)
    if result["cell_id"].isna().any() or result["cell_id"].eq("").any():
        raise DataContractError(f"{table_name} contains blank cell_id values.")
    return result


def _assert_unique(frame: pd.DataFrame, columns: Sequence[str], table_name: str) -> None:
    duplicated = frame.duplicated(list(columns), keep=False)
    if duplicated.any():
        examples = frame.loc[duplicated, list(columns)].head(5).to_dict("records")
        raise DataContractError(
            f"{table_name} has duplicate keys {list(columns)}; examples: {examples}."
        )


def validate_sample_table(samples: pd.DataFrame) -> tuple[pd.DataFrame, dict]:
    """Validate the sample master table and return normalized data plus an audit."""
    required = {"sample_id", "cell_id", "y"}
    missing = sorted(required - set(samples.columns))
    if missing:
        raise DataContractError(f"samples is missing required columns: {missing}.")
    normalized = _normalize_keys(samples, "samples")
    normalized["sample_id"] = normalized["sample_id"].astype("string").str.strip()
    normalized["y"] = pd.to_numeric(normalized["y"], errors="coerce")
    if normalized["sample_id"].isna().any() or normalized["sample_id"].eq("").any():
        raise DataContractError("samples contains blank sample_id values.")
    if normalized["y"].isna().any() or not normalized["y"].isin([0, 1]).all():
        raise DataContractError("samples.y must contain only 0 and 1.")
    expected_id = normalized["cell_id"] + "_" + normalized["year_month"]
    mismatch = normalized["sample_id"] != expected_id
    if mismatch.any():
        examples = normalized.loc[
            mismatch, ["sample_id", "cell_id", "year_month"]
        ].head(5).to_dict("records")
        raise DataContractError(
            "sample_id must equal cell_id + '_' + year_month; "
            f"examples: {examples}."
        )
    _assert_unique(normalized, ["sample_id"], "samples")
    _assert_unique(normalized, KEY_COLUMNS, "samples")
    audit = {
        "sample_rows": int(len(normalized)),
        "positive_rows": int((normalized["y"] == 1).sum()),
        "negative_rows": int((normalized["y"] == 0).sum()),
        "first_month": str(normalized["year_month"].min()),
        "last_month": str(normalized["year_month"].max()),
        "duplicate_sample_id_rows": 0,
        "duplicate_cell_month_rows": 0,
        "sample_id_mismatch_rows": 0,
    }
    return normalized, audit


def _detect_forbidden(columns: Iterable[str]) -> list[str]:
    bad: list[str] = []
    for column in columns:
        lowered = str(column).strip().lower()
        if lowered in FORBIDDEN_EXACT_COLUMNS or any(
            fragment in lowered for fragment in FORBIDDEN_NAME_FRAGMENTS
        ):
            bad.append(str(column))
    return sorted(set(bad))


def validate_feature_table(
    features: pd.DataFrame,
    feature_columns: Sequence[str] | None = None,
) -> tuple[pd.DataFrame, list[str]]:
    """Normalize a feature table and select predictor columns safely."""
    normalized = _normalize_keys(features, "features")
    _assert_unique(normalized, KEY_COLUMNS, "features")

    excluded_identifiers = {
        "sample_id",
        "cell_id",
        "year_month",
        "date",
        "year",
        "month",
    }
    if feature_columns is None:
        selected = [c for c in normalized.columns if c not in excluded_identifiers]
    else:
        selected = list(feature_columns)
        missing = sorted(set(selected) - set(normalized.columns))
        if missing:
            raise DataContractError(f"features is missing requested columns: {missing}.")

    forbidden = _detect_forbidden(selected)
    if forbidden:
        raise DataContractError(
            "Feature table includes label/leakage or sampling-audit fields: "
            f"{forbidden}. Remove them before merging."
        )
    if not selected:
        raise DataContractError("No predictor columns were selected from features.")

    if "sample_id" in normalized.columns:
        expected_id = normalized["cell_id"] + "_" + normalized["year_month"]
        actual_id = normalized["sample_id"].astype("string").str.strip()
        mismatch = actual_id != expected_id
        if mismatch.any():
            raise DataContractError(
                "features.sample_id does not match cell_id + '_' + year_month."
            )
    return normalized, selected


def merge_sample_features(
    samples: pd.DataFrame,
    features: pd.DataFrame,
    feature_columns: Sequence[str] | None = None,
) -> tuple[pd.DataFrame, dict]:
    """Perform an exact one-to-one sample/feature merge and return an audit."""
    sample_norm, audit = validate_sample_table(samples)
    feature_norm, selected = validate_feature_table(features, feature_columns)

    key_audit = sample_norm[list(KEY_COLUMNS)].merge(
        feature_norm[list(KEY_COLUMNS)],
        on=list(KEY_COLUMNS),
        how="outer",
        indicator=True,
        validate="one_to_one",
    )
    sample_without_features = int((key_audit["_merge"] == "left_only").sum())
    features_without_samples = int((key_audit["_merge"] == "right_only").sum())
    audit.update(
        {
            "feature_rows": int(len(feature_norm)),
            "sample_rows_without_features": sample_without_features,
            "feature_rows_without_samples": features_without_samples,
            "predictor_columns": selected,
            "forbidden_predictor_columns": [],
        }
    )
    if sample_without_features or features_without_samples:
        raise DataContractError(
            "Sample/feature keys are not an exact match: "
            f"sample-only={sample_without_features}, feature-only={features_without_samples}."
        )

    base = sample_norm[["sample_id", "cell_id", "year_month", "y"]]
    merged = base.merge(
        feature_norm[["cell_id", "year_month", *selected]],
        on=list(KEY_COLUMNS),
        how="inner",
        validate="one_to_one",
    )
    if len(merged) != len(sample_norm):
        raise DataContractError(
            f"Merged row count {len(merged)} differs from sample row count {len(sample_norm)}."
        )
    audit["merged_rows"] = int(len(merged))
    audit["row_count_preserved"] = True
    return merged, audit


def _read_columns(value: str | None) -> list[str] | None:
    if not value:
        return None
    return [item.strip() for item in value.split(",") if item.strip()]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--samples", required=True, help="Sample master CSV path")
    parser.add_argument("--features", help="Feature CSV path")
    parser.add_argument("--output", help="Merged output CSV path")
    parser.add_argument("--audit-json", help="Audit JSON output path")
    parser.add_argument(
        "--feature-columns",
        help="Comma-separated predictor columns; default selects safe non-key columns",
    )
    parser.add_argument(
        "--validate-samples-only",
        action="store_true",
        help="Validate the sample table without a feature table",
    )
    args = parser.parse_args()

    samples = pd.read_csv(args.samples)
    if args.validate_samples_only:
        _, audit = validate_sample_table(samples)
    else:
        if not args.features or not args.output:
            parser.error("--features and --output are required unless validating only")
        features = pd.read_csv(args.features)
        merged, audit = merge_sample_features(
            samples, features, _read_columns(args.feature_columns)
        )
        output = Path(args.output)
        output.parent.mkdir(parents=True, exist_ok=True)
        merged.to_csv(output, index=False)

    payload = json.dumps(audit, ensure_ascii=False, indent=2)
    if args.audit_json:
        audit_path = Path(args.audit_json)
        audit_path.parent.mkdir(parents=True, exist_ok=True)
        audit_path.write_text(payload + "\n", encoding="utf-8")
    print(payload)


if __name__ == "__main__":
    main()
