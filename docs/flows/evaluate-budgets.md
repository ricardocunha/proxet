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
2. `engine.py:_rolled_up`: add each category's sum to every ancestor by following `parent_id`. The walk stops at null, at an id not in the request, or at an id already visited, so loops and a 2,000-deep chain terminate without recursion. A dangling parent acts as a root.
3. `engine.py:evaluate`: one `BudgetResult` per budget, in request order. `spent_minor` is the rolled-up total of the budget's category (0 if none). `remaining_minor = limit_minor - spent_minor`. `status` is `over` only when spent is greater than the limit (equal is `within`). `notify` is true when over and the budget id is not in `notified_budget_ids`.

Cost is O(transactions + categories with spending x depth). No timing was measured; see `docs/performance` is not present yet, "not measured yet".
