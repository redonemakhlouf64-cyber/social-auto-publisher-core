FROM node:22-bookworm-slim

WORKDIR /app

COPY package.json ./
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
RUN npm install --omit=dev --no-audit --no-fund \
    && npx playwright install --with-deps chromium \
    && chmod -R a+rX /ms-playwright

COPY src ./src

RUN mkdir -p /data && chown -R node:node /app /data
USER node

ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    BRIDGE_ENABLED=false \
    BRIDGE_HOST=0.0.0.0 \
    BRIDGE_PORT=8788 \
    BRIDGE_DATA_DIR=/data \
    BRIDGE_HEADLESS=true

EXPOSE 8788
VOLUME ["/data"]
CMD ["node", "src/server.mjs"]
