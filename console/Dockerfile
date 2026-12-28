# syntax=docker/dockerfile:1

ARG NODE_VERSION=24.24.0
ARG ALPINE_VERSION=3.25

FROM node:${NODE_VERSION}-alpine${ALPINE_VERSION} AS base
RUN corepack enable && corepack prepare pnpm@10.34.10 --activate
WORKDIR /app

FROM base AS deps
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile

FROM base AS build
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN pnpm build

FROM base AS production-deps
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --prod

# Copy only Node from the matching Alpine build. npm, Corepack and pnpm
# (including their bundled dependencies) are only needed at build time.
FROM alpine:${ALPINE_VERSION}
RUN apk upgrade --no-cache \
    && apk add --no-cache libstdc++ openssl \
    && addgroup -g 1000 node \
    && adduser -D -u 1000 -G node node
COPY --from=base /usr/local/bin/node /usr/local/bin/node
ENV NODE_ENV=production
ENV PORT=3000
WORKDIR /app

COPY package.json ./
COPY --from=production-deps /app/node_modules ./node_modules
COPY --from=build /app/build ./build
# Custom server + serial console proxy (tsx resolves ~/ via tsconfig paths)
COPY server.ts tsconfig.json ./
COPY app ./app
COPY scripts ./scripts
COPY public ./public

EXPOSE 3000
USER node
# CronJobs override command to: tsx ./scripts/snapshot-run.ts
CMD ["./node_modules/.bin/tsx", "./server.ts"]
