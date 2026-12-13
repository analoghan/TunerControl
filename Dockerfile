# TunerControl server — web app + SQLite-backed tune history API.
# Build:  docker build -t tunercontrol .
# Run:    docker run -d --name tunercontrol -p 8080:8080 -v tunercontrol-data:/data \
#           -e TUNERCONTROL_TOKEN=change-me tunercontrol
# HTTPS:  add -v /path/to/certs:/certs:ro -e TUNERCONTROL_TLS_CERT=/certs/cert.pem -e TUNERCONTROL_TLS_KEY=/certs/key.pem
FROM node:24-bookworm-slim

WORKDIR /app
COPY . .

ENV HOST=0.0.0.0 \
    PORT=8080 \
    TUNERCONTROL_DB=/data/tunercontrol.db

RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s \
  CMD node -e "const s = process.env.TUNERCONTROL_TLS_CERT; require(s ? 'https' : 'http').get({ host: '127.0.0.1', port: process.env.PORT, path: '/api/health', rejectUnauthorized: false }, r => process.exit(r.statusCode === 200 ? 0 : 1)).on('error', () => process.exit(1))"

CMD ["node", "--disable-warning=ExperimentalWarning", "server/server.js"]
