"""Contract v1 request and response models (docs/design/budgets.md, section 3).

Every model forbids unknown fields, so names, user ids and descriptions cannot ride
along in the payload. Money fields are strict JSON integers.
"""

import datetime as dt
import re
from typing import Annotated, Literal

from pydantic import BaseModel, BeforeValidator, ConfigDict, Field, StrictInt, model_validator

_DATE = re.compile(r"\d{4}-\d{2}-\d{2}")


def _iso_date(value: object) -> object:
    """Accept only a ``YYYY-MM-DD`` string naming a real calendar day."""
    if isinstance(value, dt.date):
        return value
    if not isinstance(value, str) or not _DATE.fullmatch(value):
        raise ValueError("date must be YYYY-MM-DD")
    try:
        return dt.date.fromisoformat(value)
    except ValueError:
        raise ValueError("date is not a real calendar day") from None


def _exact_int(value: object) -> object:
    """Reject strings, floats and booleans before the literal check sees them."""
    if type(value) is not int:
        raise ValueError("must be the integer 1")
    return value


IsoDate = Annotated[dt.date, BeforeValidator(_iso_date)]
Month = Annotated[str, Field(pattern=r"^\d{4}-(0[1-9]|1[0-2])$")]


class _Contract(BaseModel):
    model_config = ConfigDict(extra="forbid")


class CategoryInput(_Contract):
    id: str
    parent_id: str | None


class BudgetInput(_Contract):
    id: str
    category_id: str
    limit_minor: StrictInt = Field(gt=0)


class TransactionInput(_Contract):
    category_id: str | None
    amount_minor: StrictInt
    date: IsoDate


class EvaluateRequest(_Contract):
    contract_version: Annotated[Literal[1], BeforeValidator(_exact_int)]
    month: Month
    categories: list[CategoryInput]
    budgets: list[BudgetInput]
    transactions: list[TransactionInput]
    notified_budget_ids: list[str]

    @model_validator(mode="after")
    def _ids_are_consistent(self) -> "EvaluateRequest":
        category_ids = [category.id for category in self.categories]
        if len(set(category_ids)) != len(category_ids):
            raise ValueError("category ids must be unique")
        budget_ids = [budget.id for budget in self.budgets]
        if len(set(budget_ids)) != len(budget_ids):
            raise ValueError("budget ids must be unique")
        known = set(category_ids)
        if any(budget.category_id not in known for budget in self.budgets):
            raise ValueError("every budget must name a category in categories")
        return self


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
