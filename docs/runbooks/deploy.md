# Deploy runbook

A deployment runs two containers from the images CI pushes on every merge to `main` (`.github/workflows/ci.yml`, job `docker`):

| Image | Built from | Tags |
| --- | --- | --- |
| `ghcr.io/<owner>/<repo>` (the app) | root `Dockerfile` | `<short-sha>`, `latest` |
| `ghcr.io/<owner>/<repo>/budget-engine` (the budget engine) | `services/budget-engine/Dockerfile` | `<short-sha>`, `latest` |

Always deploy both images at the **same SHA tag** (the 7-character commit SHA that `docker/metadata-action` writes as `type=sha,prefix=`). Do not deploy `latest`: it moves on every merge, and you cannot roll back to it.

The deploy job itself is not wired yet (`ci.yml`, features/104). Until it is, follow these steps by hand on the host or orchestrator.

## The isolation rule (read this first)

The budget engine has **no authentication** (`docs/design/budgets.md`, sections 8 and 12). Anything that can reach it can call it. It is safe only because nothing except the app can reach it.

- Inside its container the engine binds `0.0.0.0:8001` (the image's command is `python -m budget_engine --host 0.0.0.0 --port 8001`), so the app container can reach it over the container network. Local dev is different: there `pnpm run engine` binds `127.0.0.1`.
- So the network is the only protection. **Never publish the engine on a host port**: no `-p`, no `-P`, no `ports:` in compose, no load balancer, ingress or public service in front of it. This applies to debugging too. To debug, attach a one-off container to the private network (see "Check the engine" below).
- Put the engine on a **private network shared only with the app**. With Docker, that is a network created with `--internal`, so the engine also has no route out.
- The engine image has no `EXPOSE`, so `docker run -P` publishes nothing by accident.

## Configure the app

Set `BUDGET_ENGINE_URL` on the app to the engine's address **on the private network**, for example `http://budget-engine:8001`, where `budget-engine` is the engine container's name or network alias. If it is unset, the app uses `http://127.0.0.1:8001`. Inside the app container that address is the app container itself, so budgets show "figures unavailable" and no over-budget email is sent.

The engine image needs no configuration.

The app still needs its usual production variables (`SESSION_SECRET`, `DATABASE_URL`, `EMAIL_PROVIDER`, `EMAIL_FROM`, `APP_BASE_URL`, and the others in `.env.example`). The app refuses to boot when the required ones are missing.

## Example: `docker run`

```sh
SHA=abc1234                                  # the commit you are deploying
IMAGE=ghcr.io/<owner>/<repo>

docker network create --internal budget-net  # private: no host access, no egress

# Engine: on budget-net only, with no -p.
docker run -d --name budget-engine --network budget-net --restart unless-stopped \
  "$IMAGE/budget-engine:$SHA"

# App: on the default network (for its public port) plus budget-net.
docker create --name app -p 3000:3000 --restart unless-stopped \
  --env-file /etc/finance/app.env \
  -e BUDGET_ENGINE_URL=http://budget-engine:8001 \
  "$IMAGE:$SHA"
docker network connect budget-net app
docker start app
```

## Example: compose

```yaml
services:
  app:
    image: ghcr.io/<owner>/<repo>:${SHA}
    env_file: /etc/finance/app.env
    environment:
      BUDGET_ENGINE_URL: http://budget-engine:8001
    ports:
      - "3000:3000"          # the app only
    networks: [default, budget-net]

  budget-engine:
    image: ghcr.io/<owner>/<repo>/budget-engine:${SHA}
    # No ports: here, ever. The engine has no authentication.
    networks: [budget-net]

networks:
  budget-net:
    internal: true
```

## Check the engine

From the host, the engine must **not** answer:

```sh
docker port budget-engine                                   # prints nothing
docker inspect -f '{{json .HostConfig.PortBindings}}' budget-engine   # {} or null
curl -s --max-time 2 http://127.0.0.1:8001/health || echo "not reachable (correct)"
```

From the private network, it must answer:

```sh
docker run --rm --network budget-net --entrypoint python "$IMAGE/budget-engine:$SHA" \
  -c "import urllib.request; print(urllib.request.urlopen('http://budget-engine:8001/health').status)"
# 200
```

Each image also has a `HEALTHCHECK`, so `docker ps` shows `healthy` when the container is up.

In the app, the budgets page shows no "Spending figures are unavailable" banner when the engine is reachable. The app logs `budget engine unavailable` when a call fails.

## Roll back

Redeploy both containers at the previous SHA tag. The engine is stateless, and the contract version (`/v1/evaluate`) is pinned on both sides, so rolling back the app and the engine together is always safe.

## Pre-release smoke test

`scripts/smoke-images.sh` builds both images from a checkout, runs them in this exact network shape (the app in `TEST_MODE`), and checks the budgets overview, the over-budget email and the no-host-port rule. `scripts/smoke-images.sh --no-engine` is the negative control. It needs Docker, and it removes everything it creates.
