FROM node:20-alpine AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable

FROM base AS deps
WORKDIR /app
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile

FROM base AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
# Версия сборки (next.config.ts → /api/version): Coolify передаёт sha коммита
# build-аргументом, если включено «Include Source Commit in Build»; без него
# next.config читает .git из контекста сборки.
ARG SOURCE_COMMIT
ENV SOURCE_COMMIT=${SOURCE_COMMIT}
RUN pnpm build

FROM node:20-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV HOSTNAME="0.0.0.0"

COPY --from=builder /app/public ./public
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static

EXPOSE 3000

# Остановка при выкатке: Next на SIGTERM перестаёт принимать соединения и
# дожидается запросов в работе (server.close), потом выходит. Docker ждёт
# этого 10 с по умолчанию, дальше SIGKILL — запас задаётся в Coolify
# (Custom Docker Options «--stop-timeout 30», см. CLAUDE.md «Выкатка не должна терять…»). STOPSIGNAL — явно.
STOPSIGNAL SIGTERM
CMD ["node", "server.js"]
