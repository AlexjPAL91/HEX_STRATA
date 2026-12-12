# Hex agent image. Run:  docker run -d --name hex-agent --restart unless-stopped \
#   -v /path/to/hex-agent.json:/config/hex-agent.json:ro -v /var/log/postgresql:/logs:ro hex-agent
FROM node:22-alpine
WORKDIR /agent
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund && npm cache clean --force
COPY src ./src
USER node
CMD ["node", "src/index.js", "/config/hex-agent.json"]
