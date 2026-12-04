"""HTTP behaviour of the budget engine through FastAPI's TestClient."""

from fastapi.testclient import TestClient

from budget_engine.app import app

client = TestClient(app)


def test_ac2_health_returns_ok():
    response = client.get("/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}
