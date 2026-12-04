"""The section 3 request and response, read from docs/design/budgets.md itself."""

import json
import re
from typing import Any

from tests.paths import REPO_ROOT


def design_example() -> tuple[dict[str, Any], dict[str, Any]]:
    text = (REPO_ROOT / "docs" / "design" / "budgets.md").read_text()
    section = text.split("## 3. HTTP contract", 1)[1].split("\n## 4.", 1)[0]
    request, response = re.findall(r"```json\n(.*?)\n```", section, flags=re.DOTALL)[:2]
    return json.loads(request), json.loads(response)
