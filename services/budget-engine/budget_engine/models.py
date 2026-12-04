"""Contract v1 request and response models (docs/design/budgets.md, section 3)."""

import datetime as dt
from typing import Literal

from pydantic import BaseModel


class CategoryInput(BaseModel):
    id: str
    parent_id: str | None


class BudgetInput(BaseModel):
    id: str
    category_id: str
    limit_minor: int


class TransactionInput(BaseModel):
    category_id: str | None
    amount_minor: int
    date: dt.date


class EvaluateRequest(BaseModel):
    contract_version: int
    month: str
    categories: list[CategoryInput]
    budgets: list[BudgetInput]
    transactions: list[TransactionInput]
    notified_budget_ids: list[str]


class BudgetResult(BaseModel):
    budget_id: str
    limit_minor: int
    spent_minor: int
    remaining_minor: int
    status: Literal["over", "within"]
    notify: bool


class EvaluateResponse(BaseModel):
    contract_version: Literal[1] = 1
    month: str
    results: list[BudgetResult]
