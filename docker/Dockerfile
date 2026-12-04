FROM node:22-bookworm-slim

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates ffmpeg g++ make python3 \
    && rm -rf /var/lib/apt/lists/*

COPY . .
RUN npm install --omit=dev --ignore-scripts --no-audit --no-fund \
    && npm rebuild better-sqlite3 --build-from-source

ENV DATA_PATH=/data
ENV PORT=3000

EXPOSE 3000
CMD ["npm", "run", "web:start"]