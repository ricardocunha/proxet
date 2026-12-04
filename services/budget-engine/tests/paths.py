"""Repo paths resolved from this file, so tests do not depend on the working directory."""

from pathlib import Path

SERVICE_DIR = Path(__file__).resolve().parents[1]
REPO_ROOT = SERVICE_DIR.parents[1]
CASES_DIR = REPO_ROOT / "contracts" / "budget-engine" / "v1" / "cases"
