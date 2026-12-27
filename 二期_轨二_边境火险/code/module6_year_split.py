"""Assign train/validation/test roles by whole calendar year."""

from __future__ import annotations

import argparse
from pathlib import Path
from typing import Iterable

import pandas as pd


DEFAULT_TRAIN_YEARS = tuple(range(2015, 2019))
DEFAULT_VALIDATION_YEARS = tuple(range(2019, 2022))
DEFAULT_TEST_YEARS = tuple(range(2022, 2025))


def parse_year_spec(value: str) -> tuple[int, ...]:
    """Parse comma-separated years and inclusive ranges such as 2015-2021,2023."""
    years: set[int] = set()
    for token in value.split(","):
        token = token.strip()
        if not token:
            continue
        if "-" in token:
            start_text, end_text = token.split("-", 1)
            start, end = int(start_text), int(end_text)
            if start > end:
                raise ValueError(f"Invalid descending year range {token!r}.")
            years.update(range(start, end + 1))
        else:
            years.add(int(token))
    if not years:
        raise ValueError("At least one year is required.")
    return tuple(sorted(years))


def _extract_year(frame: pd.DataFrame) -> pd.Series:
    if "year" in frame.columns:
        years = pd.to_numeric(frame["year"], errors="coerce")
    elif "year_month" in frame.columns:
        years = pd.to_datetime(frame["year_month"], errors="coerce").dt.year
    elif "date" in frame.columns:
        years = pd.to_datetime(frame["date"], errors="coerce").dt.year
    else:
        raise ValueError("Input must contain year, year_month, or date.")
    if years.isna().any():
        raise ValueError("Input contains missing or unparseable year values.")
    return years.astype(int)


def _as_year_set(values: Iterable[int], name: str) -> set[int]:
    result = {int(value) for value in values}
    if not result:
        raise ValueError(f"{name} cannot be empty.")
    return result


def assign_year_splits(
    frame: pd.DataFrame,
    train_years: Iterable[int] = DEFAULT_TRAIN_YEARS,
    validation_years: Iterable[int] = DEFAULT_VALIDATION_YEARS,
    test_years: Iterable[int] = DEFAULT_TEST_YEARS,
    require_all_roles: bool = True,
) -> tuple[pd.DataFrame, dict]:
    """Assign non-overlapping year-based roles and verify complete coverage."""
    train = _as_year_set(train_years, "train_years")
    validation = _as_year_set(validation_years, "validation_years")
    test = _as_year_set(test_years, "test_years")
    if train & validation or train & test or validation & test:
        raise ValueError("train, validation, and test year sets must not overlap.")

    result = frame.copy()
    years = _extract_year(result)
    role = pd.Series(pd.NA, index=result.index, dtype="string")
    role.loc[years.isin(train)] = "train"
    role.loc[years.isin(validation)] = "validation"
    role.loc[years.isin(test)] = "test"
    uncovered = sorted(years.loc[role.isna()].unique().tolist())
    if uncovered:
        raise ValueError(f"Years are not covered by the split specification: {uncovered}.")
    result["split_role"] = role

    counts = result["split_role"].value_counts().to_dict()
    if require_all_roles:
        missing_roles = [r for r in ("train", "validation", "test") if counts.get(r, 0) == 0]
        if missing_roles:
            raise ValueError(f"Split roles contain no rows: {missing_roles}.")
    audit = {
        "input_rows": int(len(frame)),
        "output_rows": int(len(result)),
        "row_count_preserved": len(frame) == len(result),
        "train_years": sorted(train),
        "validation_years": sorted(validation),
        "test_years": sorted(test),
        "role_counts": {key: int(value) for key, value in counts.items()},
    }
    return result, audit


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--train-years", default="2015-2018")
    parser.add_argument("--validation-years", default="2019-2021")
    parser.add_argument("--test-years", default="2022-2024")
    args = parser.parse_args()

    frame = pd.read_csv(args.input)
    result, audit = assign_year_splits(
        frame,
        parse_year_spec(args.train_years),
        parse_year_spec(args.validation_years),
        parse_year_spec(args.test_years),
    )
    output = Path(args.output)
    output.parent.mkdir(parents=True, exist_ok=True)
    result.to_csv(output, index=False)
    print(audit)


if __name__ == "__main__":
    main()
