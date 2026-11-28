FROM node:24-slim AS build
# better-sqlite3 has no prebuilt binary for this Node, so npm ci compiles it with node-gyp.
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

FROM node:24-slim
WORKDIR /app
COPY --from=build /app ./
ENV NODE_ENV=production PORT=3000
USER node
EXPOSE 3000
CMD ["node_modules/.bin/tsx", "server/main.ts"]
