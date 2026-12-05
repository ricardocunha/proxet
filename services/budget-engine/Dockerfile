#
# Budget engine image. Built by CI from this directory and pushed as
# ghcr.io/<repo>/budget-engine next to the app image.
#
# The engine has no authentication (docs/design/budgets.md section 12). It
# binds 0.0.0.0 inside the container so the app container can reach it, so
# it must only ever run on a private network shared with the app, with no
# host port published. See docs/runbooks/deploy.md. There is deliberately no
# EXPOSE, so `docker run -P` publishes nothing.

FROM python:3.12-slim AS build
COPY --from=ghcr.io/astral-sh/uv:0.9.18 /uv /usr/local/bin/uv
WORKDIR /app
ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never
COPY pyproject.toml uv.lock .python-version ./
# Runtime dependencies only (fastapi, pydantic, uvicorn), exactly as locked.
# package = false in pyproject.toml, so there is no project to install.
RUN uv sync --locked --no-dev --no-install-project

FROM python:3.12-slim
RUN useradd --system --uid 10001 --user-group --no-create-home --shell /usr/sbin/nologin engine
WORKDIR /app
COPY --from=build /app/.venv /app/.venv
COPY budget_engine ./budget_engine
ENV PATH=/app/.venv/bin:$PATH \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1
# Numeric, so orchestrators can verify runAsNonRoot.
USER 10001:10001
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD ["python", "-c", "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8001/health', timeout=2).status == 200 else 1)"]
CMD ["python", "-m", "budget_engine", "--host", "0.0.0.0", "--port", "8001"]
