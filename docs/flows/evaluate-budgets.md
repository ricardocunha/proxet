# Flow: evaluate budgets

```mermaid
sequenceDiagram
    participant C as Caller
    participant A as app.py
    participant M as models.py
    participant E as engine.py
    C->>A: POST /v1/evaluate (raw body)
    A->>M: EvaluateRequest.model_validate_json
    alt invalid
        A-->>C: 422 invalid_request
    else valid
        A->>E: evaluate(request)
        E-->>A: EvaluateResponse
        A-->>C: 200 (500 internal_error if evaluate raises)
    end
    Note over A: access record logged after each response
```

## Steps in `evaluate`

1. `engine.py:_spent_by_category`: for each transaction with `amount_minor < 0`, a known `category_id` and a date in the request's `month` (year and month compared, so the first and last day count and the same month of another year does not), add the absolute amount to that category. Refunds (positive), zero rows, null or unknown categories add nothing.
2. `engine.py:_rolled_up`: seed each category's sum, then peel leaves in Kahn order (by count of children not yet processed); each leaf adds its subtree total to its parent. A parent id not in the request counts as a root. What remains when no leaf is left is exactly the loops (a self-parented category is a loop of one). The members of a loop get one shared total: the sum of the members' totals, each already holding the subtrees hanging off it. Iterative, no recursion, so a 30,000-deep chain terminates.
3. `engine.py:evaluate`: one `BudgetResult` per budget, in request order. `spent_minor` is the rolled-up total of the budget's category (0 if none). `remaining_minor = limit_minor - spent_minor`. `status` is `over` only when spent is greater than the limit (equal is `within`). `notify` is true when over and the budget id is not in `notified_budget_ids`.

Cost is O(transactions + categories), with no cap on size or depth. Measured on an Apple M4 Pro, CPython 3.12.12, one -1 expense per category in a single chain, POST to a local engine, median of 4 runs after one dropped. The machine was heavily loaded (load average 13 to 26), and base and branch ran in the same session, so read the ratios, not the absolute times.

| Chain | Before (quadratic ancestor walk) | After |
|---|---|---|
| 1,000 | 0.036 s | 0.003 s |
| 10,000 | 4.548 s | 0.018 to 0.019 s |
| 30,000 | 86.240 s | 0.087 s |

The 30,000 / 10,000 time ratio is 4.64 to 4.73 end to end, above the roughly 3x that linear work gives. `evaluate()` alone (minimum of 7 in-process runs) takes 4.4 ms and 15.3 ms, a 3.49x ratio. `EvaluateRequest.model_validate_json` takes 11.2 ms and 67.5 ms, a 6.04x ratio, so the extra growth is request parsing in `models.py`, not the rollup. At 30,000 categories parsing costs more than evaluation. Not measured at idle: `uv run python -m budget_engine --port 5110` plus a POST of the chain shape would do it.

`tests/test_scaling.py` pins linearity with a count of id hashes (about 12 per category or transaction, bound 20), not with wall time.
