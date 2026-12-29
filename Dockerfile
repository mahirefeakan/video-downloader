FROM node:24-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg python3 python3-venv ca-certificates \
 && rm -rf /var/lib/apt/lists/*
RUN python3 -m venv /opt/yt \
 && /opt/yt/bin/pip install --no-cache-dir "yt-dlp[default,curl-cffi]"
ENV PATH="/opt/yt/bin:$PATH"
WORKDIR /app
COPY server.js index.html ./
USER node
CMD ["node", "server.js"]
