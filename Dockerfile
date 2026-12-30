FROM node:22-bookworm-slim AS base

RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
# 可选：如需在容器内启用扫描版 PDF 本地 OCR，取消下行注释：
# RUN apt-get update && apt-get install -y --no-install-recommends tesseract-ocr tesseract-ocr-chi-sim poppler-utils && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm ci || npm install
RUN npm rebuild better-sqlite3 --ignore-scripts=false && node -e "require('better-sqlite3')"

COPY . .
RUN npm run build

ENV NODE_ENV=production
ENV PORT=3000
ENV DATA_DIR=/app/data

RUN mkdir -p /app/data/books /app/data/covers /app/data/fonts

EXPOSE 3000

CMD ["npm", "run", "start"]
