FROM node:24.24.0-alpine3.24 AS base
WORKDIR /app
COPY package.json package-lock.json ./

FROM base AS build
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
COPY test ./test
RUN npm run build && npm test

FROM base
ENV NODE_ENV=production
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
EXPOSE 3000 9090
# Runs as root: the Tor hidden service directory is only readable by its owner
CMD ["node", "dist/index.js"]
