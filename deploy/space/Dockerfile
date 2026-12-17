# The 3D city app as a Hugging Face Space (Docker SDK). Built and tested by
# .github/workflows/deploy.yml; the root Dockerfile is docker-compose's, not this one.
FROM python:3.12-slim
COPY --from=ghcr.io/astral-sh/uv:0.5.11 /uv /usr/local/bin/uv

# Spaces run the container as uid 1000
RUN useradd -m -u 1000 user
USER user
ENV HOME=/home/user \
    HF_HOME=/home/user/.cache/huggingface \
    PATH=/home/user/app/.venv/bin:$PATH \
    PYTHONUNBUFFERED=1 \
    UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy
WORKDIR /home/user/app

COPY --chown=user pyproject.toml uv.lock README.md ./
RUN uv sync --frozen --no-dev --extra web --no-install-project
COPY --chown=user src ./src
RUN uv sync --frozen --no-dev --extra web

EXPOSE 7860
CMD ["web-app"]
