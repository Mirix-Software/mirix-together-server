FROM oven/bun:1.5.0-alpine

WORKDIR /app
COPY src ./src

ENV HOST=0.0.0.0 PORT=8080
EXPOSE 8080
USER bun
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
  CMD bun -e 'const r = await fetch(`http://127.0.0.1:${process.env.PORT}/health`); if (!r.ok) process.exit(1)'
CMD ["bun", "run", "src/server/main.ts"]
