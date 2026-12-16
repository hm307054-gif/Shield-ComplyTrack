"""Local development server. Load the same environment file as bootstrap and Celery."""

import os

import uvicorn

from .main import app

if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=int(os.getenv("PORT", "5000")))
