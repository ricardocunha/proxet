"""Local start: ``python -m budget_engine [--host HOST] [--port PORT]``.

Binds to loopback by default. uvicorn's own access log is off because it adds the
client address; the app logs its own access record instead.
"""

import argparse
import logging

import uvicorn


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(prog="python -m budget_engine")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8001)
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    uvicorn.run("budget_engine.app:app", host=args.host, port=args.port, access_log=False)


if __name__ == "__main__":
    main()
