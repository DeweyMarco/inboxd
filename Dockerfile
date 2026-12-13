FROM node:24-slim AS build
WORKDIR /app
COPY package*.json tsconfig.json ./
COPY src ./src
RUN npm ci && npm prune --omit=dev --ignore-scripts

FROM node:24-slim
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json .
COPY public ./public
RUN mkdir /data && chown node:node /data
USER node
EXPOSE 8787
ENTRYPOINT ["node","dist/cli.js","relay","--db","/data/relay.db","--host","0.0.0.0"]
