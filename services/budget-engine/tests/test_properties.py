"""AC17: Hypothesis properties of evaluate() over generated forests, budgets and rows."""

import datetime as dt
from typing import Any

from hypothesis import given, settings
from hypothesis import strategies as st

from tests.builders import run

MONTHS = ["2026-12", "2028-02", "2027-01"]

settings.register_profile("budget-engine", deadline=None, max_examples=150)
settings.load_profile("budget-engine")


@st.composite
def categories(draw) -> list[dict[str, Any]]:
    """A forest: each category's parent is null, an earlier category, or an id not in the list."""
    count = draw(st.integers(min_value=1, max_value=12))
    result = []
    for index in range(count):
        choices = [st.none(), st.sampled_from(["ghost-1", "ghost-2"])]
        if index:
            choices.append(st.sampled_from([f"c{j}" for j in range(index)]))
        result.append({"id": f"c{index}", "parent_id": draw(st.one_of(*choices))})
    return result


def _month_dates(month: str) -> st.SearchStrategy[str]:
    """Mostly dates inside the month, plus dates up to 40 days either side of it."""
    year, number = (int(part) for part in month.split("-"))
    first = dt.date(year, number, 1)
    last = (first + dt.timedelta(days=31)).replace(day=1) - dt.timedelta(days=1)
    inside = st.dates(min_value=first, max_value=last)
    around = st.dates(
        min_value=first - dt.timedelta(days=40), max_value=last + dt.timedelta(days=40)
    )
    return st.one_of(inside, inside, around).map(dt.date.isoformat)


def _amounts() -> st.SearchStrategy[int]:
    """Mixed signs, weighted toward expenses so budgets actually accumulate spending."""
    expenses = st.integers(min_value=-1_000_000, max_value=-1)
    return st.one_of(expenses, expenses, st.integers(min_value=-1_000_000, max_value=1_000_000))


def rows(category_ids: list[str], month: str, amounts=None) -> st.SearchStrategy[dict[str, Any]]:
    known = st.sampled_from(category_ids)
    return st.fixed_dictionaries(
        {
            "category_id": st.one_of(known, known, known, st.none(), st.just("unknown")),
            "amount_minor": amounts if amounts is not None else _amounts(),
            "date": _month_dates(month),
        }
    )


@st.composite
def requests(draw) -> dict[str, Any]:
    month = draw(st.sampled_from(MONTHS))
    cats = draw(categories())
    ids = [c["id"] for c in cats]
    budget_count = draw(st.integers(min_value=0, max_value=8))
    budgets = [
        {
            "id": f"b{index}",
            "category_id": draw(st.sampled_from(ids)),
            "limit_minor": draw(st.integers(min_value=1, max_value=3_000_000)),
        }
        for index in range(budget_count)
    ]
    transactions = draw(st.lists(rows(ids, month), max_size=30))
    notified = draw(
        st.lists(st.sampled_from([b["id"] for b in budgets] + ["not-a-budget"]), unique=True)
    )
    return {
        "contract_version": 1,
        "month": month,
        "categories": cats,
        "budgets": budgets,
        "transactions": transactions,
        "notified_budget_ids": notified,
    }


def reference_spent(body: dict[str, Any], category_id: str) -> int:
    """Brute force: grow the subtree to a fixpoint, then sum expenses dated inside the month."""
    subtree = {category_id}
    grew = True
    while grew:
        grew = False
        for cat in body["categories"]:
            if cat["parent_id"] in subtree and cat["id"] not in subtree:
                subtree.add(cat["id"])
                grew = True
    known = {cat["id"] for cat in body["categories"]}
    return sum(
        -r["amount_minor"]
        for r in body["transactions"]
        if r["amount_minor"] < 0
        and r["date"][:7] == body["month"]
        and r["category_id"] in known
        and r["category_id"] in subtree
    )


def _ancestors(body: dict[str, Any], category_id: str) -> list[str]:
    parents = {cat["id"]: cat["parent_id"] for cat in body["categories"]}
    found = []
    current = parents[category_id]
    while current in parents:
        found.append(current)
        current = parents[current]
    return found


@given(requests())
def test_ac17_spent_is_never_negative(body):
    assert all(r["spent_minor"] >= 0 for r in run(body)["results"])


@given(st.data())
def test_ac17_adding_a_non_negative_row_changes_nothing(data):
    body = data.draw(requests())
    ids = [c["id"] for c in body["categories"]]
    extra = data.draw(rows(ids, body["month"], amounts=st.integers(min_value=0, max_value=10**6)))
    position = data.draw(st.integers(min_value=0, max_value=len(body["transactions"])))
    widened = {**body, "transactions": list(body["transactions"])}
    widened["transactions"].insert(position, extra)
    assert run(widened) == run(body)


@given(requests())
def test_ac17_ancestor_budget_spends_at_least_its_descendants(body):
    results = run(body)["results"]
    category_of = {b["id"]: b["category_id"] for b in body["budgets"]}
    for lower in results:
        ancestors = set(_ancestors(body, category_of[lower["budget_id"]]))
        for upper in results:
            if category_of[upper["budget_id"]] in ancestors:
                assert upper["spent_minor"] >= lower["spent_minor"]


@given(requests())
def test_ac17_spent_matches_brute_force_reference(body):
    category_of = {b["id"]: b["category_id"] for b in body["budgets"]}
    for result in run(body)["results"]:
        assert result["spent_minor"] == reference_spent(body, category_of[result["budget_id"]])


@given(requests())
def test_ac17_remaining_is_limit_minus_spent(body):
    for result in run(body)["results"]:
        assert result["remaining_minor"] == result["limit_minor"] - result["spent_minor"]


@given(requests())
def test_ac17_notify_implies_over_and_not_notified(body):
    for result in run(body)["results"]:
        if result["notify"]:
            assert result["status"] == "over"
            assert result["budget_id"] not in body["notified_budget_ids"]


@given(st.data())
def test_ac17_shuffling_categories_or_rows_changes_nothing(data):
    body = data.draw(requests())
    shuffled = {
        **body,
        "categories": data.draw(st.permutations(body["categories"])),
        "transactions": data.draw(st.permutations(body["transactions"])),
    }
    assert run(shuffled) == run(body)
