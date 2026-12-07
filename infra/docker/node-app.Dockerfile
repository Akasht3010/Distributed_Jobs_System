FROM node:22-alpine AS build
WORKDIR /workspace
RUN npm install --global pnpm@11.25.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/worker/package.json apps/worker/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/config/package.json packages/config/package.json
COPY packages/contracts/package.json packages/contracts/package.json
COPY packages/database/package.json packages/database/package.json
RUN pnpm install --frozen-lockfile
COPY . .
ARG APP_NAME
RUN pnpm --filter "@djs/${APP_NAME}..." build \
  && pnpm --filter "@djs/${APP_NAME}" --prod deploy --legacy /out \
  && mkdir -p /out/migrations \
  && cp -R packages/database/migrations/. /out/migrations/

FROM node:22-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /out/ ./
USER node
EXPOSE 3000
CMD ["node", "dist/main.js"]
