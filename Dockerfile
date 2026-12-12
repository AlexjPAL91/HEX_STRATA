# Hex: one image that serves the API and the web app.
# Build args (default OFFICE=0, OCR=1): OFFICE=1 adds LibreOffice (.xls, .ods, .numbers, .doc, .odt, .rtf, .ppt); OCR=1 adds Tesseract and Poppler (scans, images).
FROM node:20.18.1-bookworm-slim AS web
WORKDIR /app
COPY package.json package-lock.json ./
COPY web/package.json web/
COPY server/package.json server/
COPY agent/package.json agent/
RUN npm ci --no-audit --no-fund
COPY web web
RUN npm run build --workspace web

FROM node:20.18.1-bookworm-slim AS server
ARG OFFICE=0
ARG OCR=1
RUN apt-get update \
 && if [ "$OFFICE" = "1" ]; then apt-get install -y --no-install-recommends libreoffice-calc-nogui libreoffice-writer-nogui libreoffice-impress-nogui; fi \
 && if [ "$OCR" = "1" ]; then apt-get install -y --no-install-recommends tesseract-ocr tesseract-ocr-eng poppler-utils; fi \
 && apt-get install -y --no-install-recommends tini ca-certificates \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY web/package.json web/
COPY agent/package.json agent/
RUN npm ci --omit=dev --no-audit --no-fund
COPY server server
# the Hex agent, offered as a download from Monitoring › Agents
COPY agent agent
COPY --from=web /app/web/dist web/dist
ENV NODE_ENV=production PORT=8080 WEB_DIST=/app/web/dist STORAGE_DIR=/data/storage HOME=/tmp
RUN mkdir -p /data/storage && chown -R node:node /data
USER node
WORKDIR /app/server
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s CMD node -e "fetch('http://localhost:8080/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "src/index.js"]
